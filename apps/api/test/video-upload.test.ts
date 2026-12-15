import { env, exports } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { VIDEO_MAX_BYTES, VIDEO_PART_BYTES } from '@sp/contracts';
import type { VideoAssetDto, VideoUploadDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { cleanUpMedia } from '../src/media/cleanup.js';
import { createR2Storage } from '../src/media/storage.js';
import { createR2VideoStorage } from '../src/media/video-storage.js';
import {
  MAX_OPEN_UPLOADS,
  cleanUpVideoUploads,
  completeVideoUpload,
  startVideoUpload,
} from '../src/media/video-uploads.js';
import {
  Client,
  ORIGIN,
  addWorkspaceMember,
  anonymous,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  fakeJpeg,
  withDb,
} from './helpers.js';
import { buildMp4OfSize } from './mp4-fixtures.js';
import {
  completeUpload,
  partCountOf,
  putPart,
  sha256Hex,
  startUpload,
  uploadWholeVideo,
  videoBase,
} from './video-helpers.js';
import type { SessionVideoTarget } from './video-helpers.js';

/** Chunked video upload, against the real Worker, Durable Object, SQLite and R2. */
const ids = { org: '', ws: '', otherWs: '' };
let alice: SessionVideoTarget;
let viewer: Client;
let outsider: Client;
let imageCounter = 0;

/** About 8.3 MB: two parts, the second one short. Each call makes a different file. */
function video(options: Parameters<typeof buildMp4OfSize>[1] = {}): Uint8Array {
  imageCounter += 1;
  return buildMp4OfSize(VIDEO_PART_BYTES + 300_000 + imageCounter, options);
}

async function uploadImage(workspaceId: string, client: Client): Promise<string> {
  const response = await client.request('POST', `/api/v1/workspaces/${workspaceId}/media`, {
    raw: fakeJpeg(1080, 1920),
    headers: { 'Content-Type': 'image/jpeg' },
  });
  expect(response.status).toBe(201);
  return response.body.media.id as string;
}

const storageKeyOf = (url: string): string => url.replace(/^\/media\//, '');
const videoStorage = () => createR2VideoStorage(env.MEDIA);

beforeAll(async () => {
  ids.org = await createOrganisation('Video org');
  await createUser('vid_alice', { organisationId: ids.org, role: 'owner' });
  const viewerUser = await createUser('vid_viewer', { organisationId: ids.org, role: 'member' });
  await createUser('vid_outsider');
  ids.ws = await createWorkspace(ids.org, 'Video studio');
  ids.otherWs = await createWorkspace(ids.org, 'Other video studio');
  await createBrand(ids.ws, 'Alpha');
  await addWorkspaceMember(ids.ws, viewerUser.id, 'viewer');
  alice = {
    client: await new Client().signIn('vid_alice@example.test'),
    workspaceId: ids.ws,
  };
  viewer = await new Client().signIn('vid_viewer@example.test');
  outsider = await new Client().signIn('vid_outsider@example.test');
});

describe('starting an upload', () => {
  it('returns the part size and an empty list of parts', async () => {
    const bytes = video();
    const response = await startUpload(alice, bytes);
    expect(response.status).toBe(201);
    const upload = response.body.upload as VideoUploadDto;
    expect(upload).toMatchObject({
      state: 'uploading',
      fileSize: bytes.length,
      partSize: VIDEO_PART_BYTES,
      totalParts: 2,
      parts: [],
      mediaAssetId: null,
    });
    await alice.client.delete(`${videoBase(ids.ws)}/${upload.uploadId}`);
  });

  it('refuses anyone who is not signed in, a viewer, and a stranger', async () => {
    const bytes = video();
    const body = { filename: 'a.mp4', fileSize: bytes.length, mimeType: 'video/mp4' };
    expect((await anonymous().post(videoBase(ids.ws), body)).status).toBe(401);
    expect((await viewer.post(videoBase(ids.ws), body)).status).toBe(403);
    expect((await outsider.post(videoBase(ids.ws), body)).status).toBe(404);
  });

  it('refuses a type that is not MP4 or MOV, an empty file and an oversize file', async () => {
    const post = (extra: Record<string, unknown>) =>
      alice.client.post(videoBase(ids.ws), {
        filename: 'a.mp4',
        fileSize: 1000,
        mimeType: 'video/mp4',
        ...extra,
      });
    expect((await post({ mimeType: 'video/webm' })).status).toBe(400);
    expect((await post({ mimeType: 'image/jpeg' })).status).toBe(400);
    expect((await post({ fileSize: 0 })).status).toBe(400);
    expect((await post({ fileSize: VIDEO_MAX_BYTES + 1 })).status).toBe(400);
    expect((await post({ filename: '' })).status).toBe(400);
    expect((await post({ sha256: 'abc' })).status).toBe(400);
    expect((await post({ coverMediaAssetId: 'not-a-uuid' })).status).toBe(400);
  });

  it('limits how many unfinished uploads a workspace holds', async () => {
    const ws = await createWorkspace(ids.org, 'Busy studio');
    const target = { client: alice.client, workspaceId: ws };
    const started: string[] = [];
    for (let i = 0; i < MAX_OPEN_UPLOADS; i += 1) {
      const response = await startUpload(target, video());
      expect(response.status).toBe(201);
      started.push(response.body.upload.uploadId as string);
    }
    const refused = await startUpload(target, video());
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('unfinished video uploads');
    await alice.client.delete(`${videoBase(ws)}/${started[0]}`);
    expect((await startUpload(target, video())).status).toBe(201);
  });
});

describe('sending parts and completing', () => {
  it('stores a video: parts, status, complete, and the stored object', async () => {
    const bytes = video({ durationSec: 30, audio: true });
    const started = await startUpload(alice, bytes);
    const uploadId = started.body.upload.uploadId as string;

    expect((await putPart(alice, uploadId, bytes, 1)).body).toEqual({
      part: { partNumber: 1, size: VIDEO_PART_BYTES },
    });
    // Status, as a client asks after a reload.
    const status = await alice.client.get(`${videoBase(ids.ws)}/${uploadId}`);
    expect(status.status).toBe(200);
    expect(status.body.upload.parts).toEqual([{ partNumber: 1, size: VIDEO_PART_BYTES }]);
    // Complete is refused while a part is missing, and names it.
    const early = await completeUpload(alice, uploadId);
    expect(early.status).toBe(409);
    expect(early.body.error.message).toContain('Parts 2 ');

    await putPart(alice, uploadId, bytes, 2);
    const done = await completeUpload(alice, uploadId);
    expect(done.status).toBe(201);
    const media = done.body.media as VideoAssetDto;
    expect(media).toMatchObject({
      workspaceId: ids.ws,
      filename: 'clip.mp4',
      mimeType: 'video/mp4',
      fileSize: bytes.length,
      width: 1080,
      height: 1920,
      durationMs: 30000,
      videoCodec: 'avc1',
      hasAudio: true,
      fastStart: true,
      cover: null,
      warnings: [],
    });
    expect(media.url).toMatch(new RegExp(`^/media/${ids.ws}/[0-9a-f-]{36}\\.mp4$`));

    const stored = await env.MEDIA.get(storageKeyOf(media.url));
    expect(stored?.size).toBe(bytes.length);
    expect(stored?.httpMetadata?.contentType).toBe('video/mp4');
    const row = await withDb((db) =>
      db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, media.id)).get(),
    );
    expect(row).toMatchObject({ kind: 'video', durationMs: 30000, fastStart: true });

    // Completing again returns the same video, so a lost answer can be asked for again.
    const again = await completeUpload(alice, uploadId);
    expect(again.status).toBe(201);
    expect(again.body.media.id).toBe(media.id);
    // No more parts after the end.
    expect((await putPart(alice, uploadId, bytes, 1)).status).toBe(409);
  });

  it('accepts a part sent again, and the last part short', async () => {
    const bytes = video();
    const uploadId = (await startUpload(alice, bytes)).body.upload.uploadId as string;
    expect((await putPart(alice, uploadId, bytes, 2)).status).toBe(200);
    expect((await putPart(alice, uploadId, bytes, 2)).status).toBe(200);
    expect((await putPart(alice, uploadId, bytes, 1)).status).toBe(200);
    expect((await putPart(alice, uploadId, bytes, 1)).status).toBe(200);
    const status = await alice.client.get(`${videoBase(ids.ws)}/${uploadId}`);
    expect(status.body.upload.parts).toHaveLength(2);
    expect((await completeUpload(alice, uploadId)).status).toBe(201);
  });

  it('refuses a part of the wrong length, a part number outside the file, and a chunked body', async () => {
    const bytes = video();
    const uploadId = (await startUpload(alice, bytes)).body.upload.uploadId as string;
    const path = `${videoBase(ids.ws)}/${uploadId}/parts`;
    const short = await alice.client.request('PUT', `${path}/1`, { raw: new Uint8Array(1000) });
    expect(short.status).toBe(400);
    expect(short.body.error.message).toContain(`exactly ${VIDEO_PART_BYTES} bytes`);
    const lastTooLong = await alice.client.request('PUT', `${path}/2`, {
      raw: new Uint8Array(VIDEO_PART_BYTES),
    });
    expect(lastTooLong.status).toBe(400);
    expect(
      (await alice.client.request('PUT', `${path}/3`, { raw: new Uint8Array(1) })).status,
    ).toBe(400);
    expect(
      (await alice.client.request('PUT', `${path}/0`, { raw: new Uint8Array(1) })).status,
    ).toBe(400);
    expect(
      (await alice.client.request('PUT', `${path}/abc`, { raw: new Uint8Array(1) })).status,
    ).toBe(404);
    // A body with no length cannot be given to R2.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1000));
        controller.close();
      },
    });
    const chunked = await alice.client.request('PUT', `${path}/2`, {
      raw: stream,
    });
    expect([400, 411]).toContain(chunked.status);
    await alice.client.delete(`${videoBase(ids.ws)}/${uploadId}`);
  });

  it('refuses a stranger and a viewer on every route, and another workspace', async () => {
    const bytes = video();
    const uploadId = (await startUpload(alice, bytes)).body.upload.uploadId as string;
    const base = videoBase(ids.ws);
    expect((await outsider.get(`${base}/${uploadId}`)).status).toBe(404);
    expect((await viewer.get(`${base}/${uploadId}`)).status).toBe(403);
    expect(
      (await viewer.request('PUT', `${base}/${uploadId}/parts/1`, { raw: partBody() })).status,
    ).toBe(403);
    expect((await viewer.post(`${base}/${uploadId}/complete`)).status).toBe(403);
    expect((await viewer.delete(`${base}/${uploadId}`)).status).toBe(403);
    // The same upload id under another workspace is not found.
    expect((await alice.client.get(`${videoBase(ids.otherWs)}/${uploadId}`)).status).toBe(404);
    await alice.client.delete(`${base}/${uploadId}`);
  });

  it('rejects a file that is not a video, deletes it and forgets the upload', async () => {
    const junk = new Uint8Array(VIDEO_PART_BYTES + 5000).fill(7);
    const response = await uploadWholeVideo(alice, junk);
    expect(response.status).toBe(415);
    expect(response.body.error.code).toBe('unsupported_media');
    expect(response.body.error.message).toBe('That file is not an MP4 or MOV video.');
    const left = await withDb((db) => db.select().from(schema.mediaUploads).all());
    expect(left.filter((row) => row.fileSize === junk.length)).toHaveLength(0);
    const listed = await env.MEDIA.list({ prefix: `${ids.ws}/` });
    expect(listed.objects.every((object) => object.size !== junk.length)).toBe(true);
  });

  it('rejects a truncated video with a message about it', async () => {
    const whole = video({ moovAtEnd: true });
    const cut = whole.slice(0, whole.length - 200);
    const response = await uploadWholeVideo(alice, cut);
    expect(response.status).toBe(415);
    expect(response.body.error.message).toContain('The video file is incomplete');
  });

  it('rejects an audio-only file', async () => {
    const response = await uploadWholeVideo(alice, video({ noVideoTrack: true }));
    expect(response.status).toBe(415);
    expect(response.body.error.message).toBe('That file has no video track. Upload a video file.');
  });

  it('warns about a file with its index at the end, an unusual codec and a wide picture', async () => {
    const response = await uploadWholeVideo(
      alice,
      video({ moovAtEnd: true, codec: 'vp09', width: 1920, height: 1080, durationSec: 120 }),
    );
    expect(response.status).toBe(201);
    const media = response.body.media as VideoAssetDto;
    expect(media.fastStart).toBe(false);
    expect(media.warnings.join(' ')).toContain('does not use H.264 or H.265');
    expect(media.warnings.join(' ')).toContain('at the end');
    expect(media.warnings.join(' ')).toContain('longer than 90 seconds');
    expect(media.warnings.join(' ')).toContain('wider than it is tall');
  });

  it('reports a rotated video at its shown size', async () => {
    const response = await uploadWholeVideo(
      alice,
      video({ rotation: 90, width: 1920, height: 1080 }),
    );
    expect(response.body.media).toMatchObject({ width: 1080, height: 1920 });
  });

  it('cancels an upload: the parts are thrown away and the id is gone', async () => {
    const bytes = video();
    const uploadId = (await startUpload(alice, bytes)).body.upload.uploadId as string;
    await putPart(alice, uploadId, bytes, 1);
    const cancelled = await alice.client.delete(`${videoBase(ids.ws)}/${uploadId}`);
    expect(cancelled.body).toEqual({ cancelled: true });
    expect((await alice.client.get(`${videoBase(ids.ws)}/${uploadId}`)).status).toBe(404);
    expect((await putPart(alice, uploadId, bytes, 2)).status).toBe(404);
    const parts = await withDb((db) => db.select().from(schema.mediaUploadParts).all());
    expect(parts.some((part) => part.uploadId === uploadId)).toBe(false);
  });

  it('refuses to cancel a finished upload', async () => {
    const bytes = video();
    const started = await startUpload(alice, bytes);
    const uploadId = started.body.upload.uploadId as string;
    await putPart(alice, uploadId, bytes, 1);
    await putPart(alice, uploadId, bytes, 2);
    await completeUpload(alice, uploadId);
    expect((await alice.client.delete(`${videoBase(ids.ws)}/${uploadId}`)).status).toBe(409);
  });
});

describe('checksums', () => {
  it('accepts a matching SHA-256 and reuses the video on the next start', async () => {
    const bytes = video();
    const sha256 = sha256Hex(bytes);
    const first = await uploadWholeVideo(alice, bytes, { sha256 });
    expect(first.status).toBe(201);
    const second = await startUpload(alice, bytes, { sha256: sha256.toUpperCase() });
    expect(second.status).toBe(200);
    expect(second.body.reused).toBe(true);
    expect(second.body.media.id).toBe(first.body.media.id);
  });

  it('rejects a file that does not match its declared SHA-256 and deletes it', async () => {
    const bytes = video();
    const response = await uploadWholeVideo(alice, bytes, { sha256: sha256Hex(new Uint8Array(3)) });
    expect(response.status).toBe(422);
    expect(response.body.error.message).toContain('does not match the SHA-256');
    const left = await withDb((db) => db.select().from(schema.mediaUploads).all());
    expect(left.some((row) => row.fileSize === bytes.length)).toBe(false);
  });

  it('does not reuse a video of another workspace', async () => {
    const bytes = video();
    const sha256 = sha256Hex(bytes);
    await uploadWholeVideo(alice, bytes, { sha256 });
    const other = await startUpload({ client: alice.client, workspaceId: ids.otherWs }, bytes, {
      sha256,
    });
    expect(other.status).toBe(201);
    await alice.client.delete(`${videoBase(ids.otherWs)}/${other.body.upload.uploadId}`);
  });
});

describe('covers', () => {
  it('stores a cover chosen at the start, and changes it afterwards', async () => {
    const cover = await uploadImage(ids.ws, alice.client);
    const response = await uploadWholeVideo(alice, video(), { coverMediaAssetId: cover });
    expect(response.status).toBe(201);
    const media = response.body.media as VideoAssetDto;
    expect(media.cover).toMatchObject({ id: cover, width: 1080, height: 1920 });
    expect(media.cover?.url).toMatch(/^\/media\/.+\.jpg$/);

    const other = await uploadImage(ids.ws, alice.client);
    const changed = await alice.client.put(`/api/v1/workspaces/${ids.ws}/media/${media.id}/cover`, {
      coverMediaAssetId: other,
    });
    expect(changed.body.media.cover.id).toBe(other);
    const cleared = await alice.client.put(`/api/v1/workspaces/${ids.ws}/media/${media.id}/cover`, {
      coverMediaAssetId: null,
    });
    expect(cleared.body.media.cover).toBeNull();
  });

  it('refuses a cover that is a video, in another workspace, or missing', async () => {
    const first = await uploadWholeVideo(alice, video());
    const videoId = first.body.media.id as string;
    const bad = async (id: string) =>
      (
        await alice.client.put(`/api/v1/workspaces/${ids.ws}/media/${first.body.media.id}/cover`, {
          coverMediaAssetId: id,
        })
      ).status;
    expect(await bad(videoId)).toBe(422);
    expect(await bad(crypto.randomUUID())).toBe(422);
    const foreign = await uploadImage(ids.otherWs, alice.client);
    expect(await bad(foreign)).toBe(422);
    expect((await startUpload(alice, video(), { coverMediaAssetId: foreign })).status).toBe(422);
    expect(
      (
        await viewer.put(`/api/v1/workspaces/${ids.ws}/media/${videoId}/cover`, {
          coverMediaAssetId: null,
        })
      ).status,
    ).toBe(403);
  });

  it('will not make a cover of an image that is not a video target', async () => {
    const image = await uploadImage(ids.ws, alice.client);
    const response = await alice.client.put(`/api/v1/workspaces/${ids.ws}/media/${image}/cover`, {
      coverMediaAssetId: null,
    });
    expect(response.status).toBe(404);
  });
});

describe('serving', () => {
  let url = '';
  let bytes: Uint8Array;
  beforeAll(async () => {
    bytes = video();
    const response = await uploadWholeVideo(alice, bytes);
    url = response.body.media.url as string;
  });

  const get = (headers: Record<string, string> = {}, method = 'GET') =>
    exports.default.fetch(new Request(`${ORIGIN}${url}`, { method, headers }));

  it('serves the whole file with its type, length and range support, without signing in', async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('etag')).not.toBeNull();
    expect(sha256Hex(new Uint8Array(await response.arrayBuffer()))).toBe(sha256Hex(bytes));
  });

  it('answers HEAD with the headers and no body', async () => {
    const response = await get({}, 'HEAD');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  it('answers a range with 206 and the right bytes', async () => {
    const response = await get({ Range: 'bytes=100-199' });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(`bytes 100-199/${bytes.length}`);
    expect(response.headers.get('content-length')).toBe('100');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.subarray(100, 200));
  });

  it('answers an open range, a suffix range, and a range past the end of the file', async () => {
    const open = await get({ Range: `bytes=${bytes.length - 10}-` });
    expect(open.status).toBe(206);
    expect(new Uint8Array(await open.arrayBuffer())).toEqual(bytes.subarray(bytes.length - 10));
    const suffix = await get({ Range: 'bytes=-25' });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe(
      `bytes ${bytes.length - 25}-${bytes.length - 1}/${bytes.length}`,
    );
    const clipped = await get({ Range: `bytes=${bytes.length - 5}-${bytes.length + 5000}` });
    expect(clipped.status).toBe(206);
    expect(clipped.headers.get('content-length')).toBe('5');
    await clipped.arrayBuffer();
  });

  it('answers a range for HEAD', async () => {
    const response = await get({ Range: 'bytes=0-9' }, 'HEAD');
    expect(response.status).toBe(206);
    expect(response.headers.get('content-length')).toBe('10');
  });

  it('answers 416 for a range that cannot be met, saying how long the file is', async () => {
    for (const range of [
      `bytes=${bytes.length}-`,
      `bytes=${bytes.length + 10}-${bytes.length + 20}`,
      'bytes=-0',
    ]) {
      const response = await get({ Range: range });
      expect(response.status).toBe(416);
      expect(response.headers.get('content-range')).toBe(`bytes */${bytes.length}`);
      await response.arrayBuffer();
    }
  });

  it('sends the whole file for a range it does not take (several ranges, another unit)', async () => {
    for (const range of ['bytes=0-1,5-6', 'items=0-3', 'bytes=9-3', 'garbage']) {
      const response = await get({ Range: range });
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    }
  });

  it('honours If-None-Match and If-Range', async () => {
    const etag = (await get({}, 'HEAD')).headers.get('etag') ?? '';
    expect((await get({ 'If-None-Match': etag })).status).toBe(304);
    const same = await get({ Range: 'bytes=0-3', 'If-Range': etag });
    expect(same.status).toBe(206);
    await same.arrayBuffer();
    const stale = await get({ Range: 'bytes=0-3', 'If-Range': '"other"' });
    expect(stale.status).toBe(200);
    await stale.arrayBuffer();
  });

  it('does not serve a video key that does not exist, or a malformed one', async () => {
    const missing = await exports.default.fetch(
      new Request(`${ORIGIN}/media/${ids.ws}/${crypto.randomUUID()}.mp4`),
    );
    expect(missing.status).toBe(404);
    await missing.text();
    const bad = await exports.default.fetch(new Request(`${ORIGIN}/media/${ids.ws}/x.mp4.exe`));
    expect(bad.status).toBe(404);
    await bad.text();
  });

  it('leaves images as they were: no range support, same headers', async () => {
    const id = await uploadImage(ids.ws, alice.client);
    const row = await withDb((db) =>
      db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, id)).get(),
    );
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/media/${row?.storageKey ?? ''}`, { headers: { Range: 'bytes=0-3' } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('accept-ranges')).toBeNull();
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    await response.arrayBuffer();
  });
});

describe('housekeeping', () => {
  const NOW_PLUS = (ms: number) => new Date(Date.now() + ms);

  it('aborts an upload that has been quiet for 24 hours and keeps a recent one', async () => {
    const bytes = video();
    const old = (await startUpload(alice, bytes)).body.upload.uploadId as string;
    await putPart(alice, old, bytes, 1);
    const recent = (await startUpload(alice, video())).body.upload.uploadId as string;

    const result = await withDb(async (db) => {
      // Nothing is old enough yet.
      const none = await cleanUpVideoUploads({ db, storage: videoStorage() });
      // Make one upload look 25 hours quiet.
      db.update(schema.mediaUploads)
        .set({ updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(schema.mediaUploads.id, old))
        .run();
      const done = await cleanUpVideoUploads({ db, storage: videoStorage() });
      return { none, done };
    });
    expect(result.none.aborted).toBe(0);
    expect(result.done.aborted).toBe(1);
    expect((await alice.client.get(`${videoBase(ids.ws)}/${old}`)).status).toBe(404);
    expect((await alice.client.get(`${videoBase(ids.ws)}/${recent}`)).status).toBe(200);
    await alice.client.delete(`${videoBase(ids.ws)}/${recent}`);
  });

  it('removes the joined file of an upload that stopped while finishing', async () => {
    const bytes = video();
    const started = await startUpload(alice, bytes);
    const uploadId = started.body.upload.uploadId as string;
    await putPart(alice, uploadId, bytes, 1);
    await putPart(alice, uploadId, bytes, 2);
    const key = await withDb(async (db) => {
      const row = db
        .select()
        .from(schema.mediaUploads)
        .where(eq(schema.mediaUploads.id, uploadId))
        .get();
      if (row === undefined) throw new Error('no upload');
      // As if the process stopped after joining the parts: the object exists, state is completing.
      await videoStorage().complete(
        row.storageKey,
        row.r2UploadId,
        db
          .select()
          .from(schema.mediaUploadParts)
          .where(eq(schema.mediaUploadParts.uploadId, uploadId))
          .all()
          .map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
      );
      db.update(schema.mediaUploads)
        .set({ state: 'completing', updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(schema.mediaUploads.id, uploadId))
        .run();
      return row.storageKey;
    });
    expect(await env.MEDIA.head(key)).not.toBeNull();
    await withDb((db) => cleanUpVideoUploads({ db, storage: videoStorage() }));
    expect(await env.MEDIA.head(key)).toBeNull();
  });

  it('takes over a finish that stopped, and finishes it', async () => {
    const bytes = video();
    const uploadId = (await startUpload(alice, bytes)).body.upload.uploadId as string;
    await putPart(alice, uploadId, bytes, 1);
    await putPart(alice, uploadId, bytes, 2);
    await withDb(async (db) => {
      const row = db
        .select()
        .from(schema.mediaUploads)
        .where(eq(schema.mediaUploads.id, uploadId))
        .get();
      if (row === undefined) throw new Error('no upload');
      // A finish that joined the parts and then stopped, a few minutes ago.
      await videoStorage().complete(
        row.storageKey,
        row.r2UploadId,
        db
          .select()
          .from(schema.mediaUploadParts)
          .where(eq(schema.mediaUploadParts.uploadId, uploadId))
          .all()
          .map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
      );
      db.update(schema.mediaUploads)
        .set({ state: 'completing', updatedAt: new Date(Date.now() - 10 * 60 * 1000) })
        .where(eq(schema.mediaUploads.id, uploadId))
        .run();
    });
    const done = await completeUpload(alice, uploadId);
    expect(done.status).toBe(201);
    // A finish that is still moving is not taken over.
    const busy = (await startUpload(alice, video())).body.upload.uploadId as string;
    await withDb((db) => {
      db.update(schema.mediaUploads)
        .set({ state: 'completing', updatedAt: new Date() })
        .where(eq(schema.mediaUploads.id, busy))
        .run();
    });
    // Parts are missing, so this is refused for that reason before it could be claimed.
    expect((await completeUpload(alice, busy)).status).toBe(409);
  });

  it('forgets finished upload records after a day', async () => {
    const response = await uploadWholeVideo(alice, video());
    expect(response.status).toBe(201);
    const before = await withDb((db) => db.select().from(schema.mediaUploads).all());
    const finished = before.filter((row) => row.state === 'completed').length;
    expect(finished).toBeGreaterThan(0);
    const result = await withDb((db) =>
      cleanUpVideoUploads({ db, storage: videoStorage() }, NOW_PLUS(25 * 60 * 60 * 1000)),
    );
    expect(result.forgotten).toBeGreaterThan(0);
  });

  it('removes a stored video that no post uses after 24 hours, with the same rule as images, and its cover after it', async () => {
    const ws = await createWorkspace(ids.org, 'Cleanup studio');
    const target = { client: alice.client, workspaceId: ws };
    const cover = await uploadImage(ws, alice.client);
    const stored = await uploadWholeVideo(target, video(), { coverMediaAssetId: cover });
    const media = stored.body.media as VideoAssetDto;
    const key = storageKeyOf(media.url);
    const storage = createR2Storage(env.MEDIA);

    // Not yet a day old.
    expect(await withDb((db) => cleanUpMedia(db, storage))).toEqual({ abandoned: 0, published: 0 });
    expect(await env.MEDIA.head(key)).not.toBeNull();

    const later = NOW_PLUS(25 * 60 * 60 * 1000);
    // The video goes first. Its cover stays while the video is there.
    const first = await withDb((db) => cleanUpMedia(db, storage, later));
    expect(first.abandoned).toBeGreaterThanOrEqual(1);
    expect(await env.MEDIA.head(key)).toBeNull();
    const coverRow = () =>
      withDb((db) =>
        db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, cover)).get(),
      );
    expect(await coverRow()).toBeDefined();
    await withDb((db) => cleanUpMedia(db, storage, later));
    expect(await coverRow()).toBeUndefined();
  });

  it('keeps a video that a post uses (by the rule in force today)', async () => {
    const ws = await createWorkspace(ids.org, 'Kept studio');
    const brandId = await createBrand(ws, 'Kept');
    const stored = await uploadWholeVideo({ client: alice.client, workspaceId: ws }, video());
    const mediaId = stored.body.media.id as string;
    await withDb((db) => {
      const post = db.insert(schema.posts).values({ workspaceId: ws, brandId }).returning().get();
      db.insert(schema.postMedia)
        .values({ postId: post.id, mediaAssetId: mediaId, position: 0 })
        .run();
    });
    await withDb((db) =>
      cleanUpMedia(db, createR2Storage(env.MEDIA), NOW_PLUS(25 * 60 * 60 * 1000)),
    );
    const row = await withDb((db) =>
      db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, mediaId)).get(),
    );
    expect(row).toBeDefined();
  });
});

describe('failures in the video store', () => {
  it('leaves the upload resumable when joining the parts fails, and says so', async () => {
    const bytes = video();
    const result = await withDb(async (db) => {
      const real = videoStorage();
      const started = await startVideoUpload(
        { db, storage: real },
        {
          workspaceId: ids.ws,
          uploadedBy: null,
          filename: 'x.mp4',
          fileSize: bytes.length,
          mimeType: 'video/mp4',
        },
      );
      if (started.kind !== 'started') throw new Error('not started');
      const { upload } = started;
      for (let n = 1; n <= partCountOf(bytes); n += 1) {
        const part = bytes.subarray((n - 1) * VIDEO_PART_BYTES, n * VIDEO_PART_BYTES);
        const stored = await real.uploadPart(
          upload.storageKey,
          upload.r2UploadId,
          n,
          new Blob([part]).stream(),
          part.length,
        );
        db.insert(schema.mediaUploadParts)
          .values({ uploadId: upload.id, partNumber: n, etag: stored.etag, size: part.length })
          .run();
      }
      const failing = {
        ...real,
        complete: () => Promise.reject(new Error('R2 is down')),
      };
      let error: unknown;
      try {
        await completeVideoUpload({ db, storage: failing }, upload);
      } catch (caught) {
        error = caught;
      }
      const after = db
        .select()
        .from(schema.mediaUploads)
        .where(eq(schema.mediaUploads.id, upload.id))
        .get();
      // A retry with a working store succeeds.
      const retry = await completeVideoUpload({ db, storage: real }, upload);
      return { error, state: after?.state, retried: retry.asset.kind };
    });
    expect(result.error).toMatchObject({ status: 503, code: 'worker_unavailable' });
    expect(result.state).toBe('uploading');
    expect(result.retried).toBe('video');
  });
});

function partBody(): Uint8Array {
  return new Uint8Array(VIDEO_PART_BYTES);
}
