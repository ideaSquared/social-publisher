import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { VIDEO_PART_BYTES } from '@sp/contracts';
import type { CreatedImportKeyDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import {
  Client,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  fakeJpeg,
  withDb,
} from './helpers.js';
import { importCall } from './import-helpers.js';
import { buildMp4OfSize } from './mp4-fixtures.js';
import { importWholeVideo } from './video-helpers.js';

/** Pushing a post with a video, as the generator does: video upload first, then the post. */
let key = '';
let workspaceId = '';
let counter = 0;

type Body = Record<string, unknown>;

const bytesOf = (options: Parameters<typeof buildMp4OfSize>[1] = {}) => {
  counter += 1;
  return buildMp4OfSize(VIDEO_PART_BYTES + 50_000 + counter, { fps: 30, ...options });
};

async function sendVideo(
  options: Parameters<typeof buildMp4OfSize>[1] = {},
  extra: Record<string, unknown> = {},
): Promise<string> {
  const done = await importWholeVideo(key, bytesOf(options), extra);
  expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
  return done.body.mediaAssetId as string;
}

async function sendCover(): Promise<string> {
  const response = await importCall('POST', '/media?brand=Alpha', {
    key,
    raw: fakeJpeg(1080 + counter++, 1920),
    contentType: 'image/jpeg',
  });
  expect(response.status).toBeLessThan(300);
  return response.body.mediaAssetId as string;
}

const post = (extra: Body = {}): Body => ({
  brand: 'Alpha',
  title: 'A reel',
  format: 'video',
  variants: [
    { platform: 'Instagram', caption: 'Watch this.' },
    { platform: 'TikTok', caption: 'Watch this on TikTok.' },
  ],
  ...extra,
});

const put = (postKey: string, payload: Body) =>
  importCall('PUT', `/posts/${postKey}`, { key, body: payload });

const rowsOf = (postKey: string) =>
  withDb((db) => {
    const found = db.select().from(schema.posts).where(eq(schema.posts.importRef, postKey)).get();
    if (found === undefined) return undefined;
    return db
      .select({ id: schema.postMedia.mediaAssetId, role: schema.postMedia.role })
      .from(schema.postMedia)
      .where(eq(schema.postMedia.postId, found.id))
      .orderBy(schema.postMedia.position)
      .all();
  });

beforeAll(async () => {
  const org = await createOrganisation('Import video post org');
  await createUser('ivp_alice', { organisationId: org, role: 'owner' });
  workspaceId = await createWorkspace(org, 'Import video post studio');
  const brandId = await createBrand(workspaceId, 'Alpha');
  await withDb((db) => {
    db.insert(schema.socialAccounts)
      .values([
        { workspaceId, brandId, platform: 'instagram', handle: 'ivp_ig' },
        { workspaceId, brandId, platform: 'tiktok', handle: 'ivp_tt' },
      ])
      .run();
  });
  const client = await new Client().signIn('ivp_alice@example.test');
  const made = await client.post(`/api/v1/organisations/${org}/import-keys`, {
    name: 'Generator',
    scope: 'full',
  });
  key = (made.body as CreatedImportKeyDto).secret;
});

describe('PUT /posts/:key with a video', () => {
  it('attaches the video and its cover, and answers with warnings for each account', async () => {
    const videoAssetId = await sendVideo();
    const coverMediaAssetId = await sendCover();
    const created = await put('VID-1', post({ videoAssetId, coverMediaAssetId }));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(await rowsOf('VID-1')).toEqual([
      { id: videoAssetId, role: 'video' },
      { id: coverMediaAssetId, role: 'cover' },
    ]);
    const [instagram, tiktok] = created.body.variants as Array<{ warnings: string[] }>;
    // A file written with the index at the front, 30 fps, 9:16: Instagram has nothing to say.
    expect(instagram?.warnings).toEqual([]);
    // The TikTok account is not connected, so it is posted by hand, which the warning says.
    expect(tiktok?.warnings.join(' ')).toContain('This TikTok account is not connected');
    // The video format with a video stored is not described as "by hand" in the general warnings.
    expect(created.body.warnings.join(' ')).not.toMatch(/no video is stored/);
  });

  it('warns an Instagram account about an index at the end of the file, with the fix', async () => {
    const videoAssetId = await sendVideo({ moovAtEnd: true });
    const created = await put('VID-2', post({ videoAssetId }));
    expect(created.status).toBe(201);
    const [instagram] = created.body.variants as Array<{ warnings: string[] }>;
    expect(instagram?.warnings.join(' ')).toContain('-movflags +faststart');
  });

  it('uses the cover the video was started with when none is sent, and none when null is', async () => {
    const own = await sendCover();
    const videoAssetId = await sendVideo({}, { coverMediaAssetId: own });
    expect((await put('VID-3', post({ videoAssetId }))).status).toBe(201);
    expect((await rowsOf('VID-3'))?.map((row) => row.role)).toEqual(['video', 'cover']);
    const bare = await put('VID-4', post({ videoAssetId, coverMediaAssetId: null }));
    expect(bare.status).toBe(201);
    expect((await rowsOf('VID-4'))?.map((row) => row.role)).toEqual(['video']);
  });

  it('treats the same push as unchanged, and a new cover or a new video as a change', async () => {
    const videoAssetId = await sendVideo();
    const cover = await sendCover();
    expect(
      (await put('VID-5', post({ videoAssetId, coverMediaAssetId: cover }))).body.outcome,
    ).toBe('created');
    expect(
      (await put('VID-5', post({ videoAssetId, coverMediaAssetId: cover }))).body.outcome,
    ).toBe('unchanged');
    const otherCover = await sendCover();
    const newCover = await put('VID-5', post({ videoAssetId, coverMediaAssetId: otherCover }));
    expect(newCover.body.outcome).toBe('updated');
    expect(await rowsOf('VID-5')).toEqual([
      { id: videoAssetId, role: 'video' },
      { id: otherCover, role: 'cover' },
    ]);
    const otherVideo = await sendVideo();
    const swapped = await put(
      'VID-5',
      post({ videoAssetId: otherVideo, coverMediaAssetId: otherCover }),
    );
    expect(swapped.body.outcome).toBe('updated');
    // Sending the same video bytes again is the same video, so it is not a change.
    const again = await put(
      'VID-5',
      post({ videoAssetId: otherVideo, coverMediaAssetId: otherCover }),
    );
    expect(again.body.outcome).toBe('unchanged');
    // Back to images, and the video rows go.
    const jpeg = await sendCover();
    const images = await put('VID-5', post({ mediaAssetIds: [jpeg], format: 'card' }));
    expect(images.body.outcome).toBe('updated');
    expect((await rowsOf('VID-5'))?.map((row) => row.role)).toEqual(['image']);
  });

  it('refuses images and a video together, a cover with no video, and the wrong kind of file in either field', async () => {
    const videoAssetId = await sendVideo();
    const image = await sendCover();
    for (const [name, extra] of [
      ['ids and video', { mediaAssetIds: [image], videoAssetId }],
      ['id and video', { mediaAssetId: image, videoAssetId }],
      ['cover alone', { coverMediaAssetId: image }],
    ] as const) {
      expect((await put(`VID-6-${name}`, post(extra))).status, name).toBe(400);
    }
    const asImage = await put('VID-7', post({ mediaAssetIds: [videoAssetId] }));
    expect(asImage.status).toBe(400);
    expect(JSON.stringify(asImage.body)).toContain('That file is a video, not an image');
    const asVideo = await put('VID-8', post({ videoAssetId: image }));
    expect(asVideo.status).toBe(400);
    expect(JSON.stringify(asVideo.body)).toContain('That file is an image, not a video');
    const asCover = await put('VID-9', post({ videoAssetId, coverMediaAssetId: videoAssetId }));
    expect(asCover.status).toBe(400);
    const unknown = await put('VID-10', post({ videoAssetId: crypto.randomUUID() }));
    expect(unknown.status).toBe(400);
    expect(JSON.stringify(unknown.body)).toContain('That video is not in the');
    for (const name of ['VID-7', 'VID-8', 'VID-9', 'VID-10']) {
      expect(await rowsOf(name)).toBeUndefined();
    }
  });

  it('still says a video format with no video is posted by hand', async () => {
    const created = await put('VID-11', post({ mediaAssetIds: [] }));
    expect(created.status).toBe(201);
    expect(created.body.warnings.join(' ')).toMatch(/no video is stored here/);
  });
});
