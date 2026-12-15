import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { VIDEO_PART_BYTES } from '@sp/contracts';
import type { CreatedImportKeyDto } from '@sp/contracts';
import {
  Client,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  fakeJpeg,
} from './helpers.js';
import { importCall } from './import-helpers.js';
import { buildMp4OfSize } from './mp4-fixtures.js';
import { importPart, importStart, importWholeVideo, partOf, sha256Hex } from './video-helpers.js';

/** The video half of the import API, as the generator calls it: only an import key. */
let key = '';
let otherOrgKey = '';
let workspaceId = '';
let counter = 0;

function video(options: Parameters<typeof buildMp4OfSize>[1] = {}): Uint8Array {
  counter += 1;
  return buildMp4OfSize(VIDEO_PART_BYTES + 100_000 + counter, options);
}

async function makeKey(client: Client, organisationId: string): Promise<string> {
  const made = await client.post(`/api/v1/organisations/${organisationId}/import-keys`, {
    name: 'Video generator',
    scope: 'full',
  });
  expect(made.status).toBe(201);
  return (made.body as CreatedImportKeyDto).secret;
}

beforeAll(async () => {
  const orgA = await createOrganisation('Import video org a');
  const orgB = await createOrganisation('Import video org b');
  await createUser('iv_alice', { organisationId: orgA, role: 'owner' });
  await createUser('iv_olly', { organisationId: orgB, role: 'owner' });
  workspaceId = await createWorkspace(orgA, 'Import video studio');
  await createBrand(workspaceId, 'Alpha');
  const wsB = await createWorkspace(orgB, 'Import video other');
  await createBrand(wsB, 'Alpha');
  key = await makeKey(await new Client().signIn('iv_alice@example.test'), orgA);
  otherOrgKey = await makeKey(await new Client().signIn('iv_olly@example.test'), orgB);
});

describe('import video: authentication', () => {
  it('needs an import key on every video path', async () => {
    const bytes = video();
    for (const [method, path] of [
      ['POST', '/media/video/start?brand=Alpha'],
      ['PUT', `/media/video/${crypto.randomUUID()}/parts/1`],
      ['GET', `/media/video/${crypto.randomUUID()}`],
      ['POST', `/media/video/${crypto.randomUUID()}/complete`],
      ['DELETE', `/media/video/${crypto.randomUUID()}`],
    ] as const) {
      const response = await importCall(
        method,
        path,
        method === 'PUT' ? { raw: bytes.subarray(0, 10) } : {},
      );
      expect(response.status, `${method} ${path}`).toBe(401);
    }
    expect((await importStart('wrong-key-wrong-key', bytes)).status).toBe(401);
  });

  it('leaves the other import paths alone', async () => {
    expect((await importCall('GET', '/media/nothing', { key })).status).toBe(404);
    expect((await importCall('GET', '/whoami', { key })).status).toBe(200);
  });
});

describe('import video: upload', () => {
  it('stores a video in parts, with a resume in the middle', async () => {
    const bytes = video({ durationSec: 20 });
    const started = await importStart(key, bytes);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({
      state: 'uploading',
      fileSize: bytes.length,
      partSize: VIDEO_PART_BYTES,
      totalParts: 2,
      parts: [],
      reused: false,
    });
    const uploadId = started.body.uploadId as string;

    expect((await importPart(key, uploadId, bytes, 1)).body).toEqual({
      partNumber: 1,
      size: VIDEO_PART_BYTES,
    });
    // The generator crashed here. A new run asks what the server has.
    const status = await importCall('GET', `/media/video/${uploadId}`, { key });
    expect(status.status).toBe(200);
    expect(status.body.parts).toEqual([{ partNumber: 1, size: VIDEO_PART_BYTES }]);
    expect((await importPart(key, uploadId, bytes, 2)).status).toBe(200);

    const done = await importCall('POST', `/media/video/${uploadId}/complete`, { key });
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({
      width: 1080,
      height: 1920,
      durationMs: 20000,
      fileSize: bytes.length,
      videoCodec: 'avc1',
      hasAudio: true,
      fastStart: true,
      warnings: [],
      coverMediaAssetId: null,
      reused: false,
    });
    expect(typeof done.body.mediaAssetId).toBe('string');
    expect((await env.MEDIA.list({ prefix: `${workspaceId}/` })).objects.length).toBeGreaterThan(0);
  });

  it('returns the same asset for the same bytes, without taking them again', async () => {
    const bytes = video();
    const first = await importWholeVideo(key, bytes);
    expect(first.status).toBe(201);
    const again = await importStart(key, bytes);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ reused: true, mediaAssetId: first.body.mediaAssetId });
    // A different file name does not matter: the bytes decide.
    const renamed = await importStart(key, bytes, { filename: 'other.mp4' });
    expect(renamed.body.mediaAssetId).toBe(first.body.mediaAssetId);
  });

  it('needs the SHA-256 of the file', async () => {
    const bytes = video();
    const response = await importCall('POST', '/media/video/start?brand=Alpha', {
      key,
      body: { filename: 'a.mp4', fileSize: bytes.length, mimeType: 'video/mp4' },
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('SHA-256');
  });

  it('refuses a file that does not match the SHA-256 it declared', async () => {
    const bytes = video();
    const response = await importWholeVideo(key, bytes, { sha256: sha256Hex(new Uint8Array(1)) });
    expect(response.status).toBe(422);
    expect(response.body.error.message).toContain('does not match');
  });

  it('refuses something that is not a video, with the reason', async () => {
    const junk = new Uint8Array(VIDEO_PART_BYTES + 10).fill(3);
    const response = await importWholeVideo(key, junk);
    expect(response.status).toBe(415);
    expect(response.body.error.message).toBe('That file is not an MP4 or MOV video.');
  });

  it('applies the same limits as the app: type, size and part length', async () => {
    const bytes = video();
    expect((await importStart(key, bytes, { mimeType: 'video/webm' })).status).toBe(400);
    expect((await importStart(key, bytes, { fileSize: 600 * 1024 * 1024 })).status).toBe(400);
    const started = await importStart(key, bytes);
    const uploadId = started.body.uploadId as string;
    const wrong = await importCall('PUT', `/media/video/${uploadId}/parts/1`, {
      key,
      raw: partOf(bytes, 1).subarray(0, 500),
      contentType: 'application/octet-stream',
    });
    expect(wrong.status).toBe(400);
    expect((await importCall('POST', `/media/video/${uploadId}/complete`, { key })).status).toBe(
      409,
    );
    expect((await importCall('DELETE', `/media/video/${uploadId}`, { key })).body).toEqual({
      cancelled: true,
    });
    expect((await importCall('GET', `/media/video/${uploadId}`, { key })).status).toBe(404);
  });

  it('matches the brand like the other import calls', async () => {
    const bytes = video();
    expect((await importStart(key, bytes, {}, 'brand=Nobody')).status).toBe(422);
    expect((await importStart(key, bytes, {}, '')).status).toBe(400);
  });

  it("does not let one organisation touch another's upload", async () => {
    const bytes = video();
    const started = await importStart(key, bytes);
    const uploadId = started.body.uploadId as string;
    expect((await importPart(otherOrgKey, uploadId, bytes, 1)).status).toBe(404);
    expect((await importCall('GET', `/media/video/${uploadId}`, { key: otherOrgKey })).status).toBe(
      404,
    );
    expect(
      (await importCall('DELETE', `/media/video/${uploadId}`, { key: otherOrgKey })).status,
    ).toBe(404);
    // Another organisation cannot start an upload in this brand either.
    expect((await importStart(otherOrgKey, bytes, {}, 'brand=Nope')).status).toBe(422);
    await importCall('DELETE', `/media/video/${uploadId}`, { key });
  });

  it('attaches a cover that was sent with the image endpoint', async () => {
    const image = await importCall('POST', '/media?brand=Alpha', {
      key,
      raw: fakeJpeg(1080, 1920),
      contentType: 'image/jpeg',
    });
    expect(image.status).toBe(201);
    const bytes = video();
    const started = await importStart(key, bytes);
    const uploadId = started.body.uploadId as string;
    await importPart(key, uploadId, bytes, 1);
    await importPart(key, uploadId, bytes, 2);
    const done = await importCall('POST', `/media/video/${uploadId}/complete`, {
      key,
      body: { coverMediaAssetId: image.body.mediaAssetId },
    });
    expect(done.status).toBe(201);
    expect(done.body.coverMediaAssetId).toBe(image.body.mediaAssetId);
  });
});
