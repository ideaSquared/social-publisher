import { beforeEach, describe, expect, it } from 'vitest';
import type { LinkedinCredentials, LinkedinNoAccess } from '../src/linkedin/access.js';
import { createLinkedInClient } from '../src/linkedin/client.js';
import type { LogFields, Logger } from '../src/logger.js';
import {
  createLinkedInProvider,
  fromLittleText,
  toLittleText,
} from '../src/publishing/linkedin-provider.js';
import type { LinkedInProblem } from '../src/publishing/linkedin-provider.js';
import type {
  Checkpoint,
  PostReference,
  PublishOutcome,
  PublishRequest,
  PublishVideo,
  SocialProvider,
} from '../src/publishing/provider.js';
import {
  FakeLinkedIn,
  IMAGE_URN,
  ORG_URN,
  UPLOAD_URL,
  VIDEO_URN,
  linkedInError,
  videoPartUrl,
} from './fake-linkedin.js';
import { imagesOf } from './publish-request.js';
import type { RequestOverrides } from './publish-request.js';

const TOKEN = 'LINKEDIN-TOKEN-SECRET-VALUE';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const CAPTION = 'A caption for the page';
const POST_URN = 'urn:li:share:6844785523593134080';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const IMAGE = {
  url: 'https://app.test/media/abc',
  publiclyReachable: true,
  width: 1200,
  height: 800,
  storageKey: 'ws/abc.jpg',
  fileSize: JPEG.byteLength,
};
const PART = 4 * 1024 * 1024;
/** A video of two and a half parts. */
const VIDEO_SIZE = PART * 2 + PART / 2;

let linkedin: FakeLinkedIn;
let logged: string[];
let problems: Array<[string, LinkedInProblem]>;
let credentialsResult: LinkedinCredentials | LinkedinNoAccess;
/** What "R2" holds, by key. */
let stored: Map<string, Uint8Array>;
let reads: string[];

const capturingLogger: Logger = {
  info: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  warn: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  error: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
};

beforeEach(() => {
  linkedin = new FakeLinkedIn();
  logged = [];
  problems = [];
  credentialsResult = { organisationUrn: ORG_URN, accessToken: TOKEN };
  stored = new Map([['ws/abc.jpg', JPEG]]);
  reads = [];
});

const media = {
  reader(key: string, size: number) {
    return {
      size,
      read(offset: number, length: number): Promise<Uint8Array> {
        reads.push(`${key}:${offset}+${length}`);
        const bytes = stored.get(key);
        if (bytes === undefined) return Promise.reject(new Error('missing'));
        return Promise.resolve(bytes.slice(offset, offset + length));
      },
    };
  },
};

function provider(
  extra: { maxPartsPerRun?: number; mediaPollAttempts?: number } = {},
): SocialProvider {
  return createLinkedInProvider({
    client: createLinkedInClient({ fetch: linkedin.fetch }),
    credentials: () => Promise.resolve(credentialsResult),
    media,
    logger: capturingLogger,
    ...extra,
    reportProblem: (accountId, problem) => void problems.push([accountId, problem]),
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
}

interface Saved {
  readonly request: PublishRequest;
  readonly saved: Checkpoint[];
}

function request(overrides: RequestOverrides = {}): Saved {
  const saved: Checkpoint[] = [];
  return {
    saved,
    request: {
      variantId: 'variant-1',
      account: {
        id: 'account-1',
        platform: 'linkedin',
        handle: 'company',
        connectionStatus: 'connected',
      },
      caption: CAPTION,
      checkpoint: null,
      saveCheckpoint: (checkpoint) => {
        saved.push(checkpoint);
        return Promise.resolve();
      },
      ...imagesOf(overrides, null),
    },
  };
}

function whenImageWorks(): void {
  linkedin
    .on('POST', '/images', { body: { value: { uploadUrl: UPLOAD_URL, image: IMAGE_URN } } })
    .on('PUT', '/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0', { status: 201 })
    .on('GET', `/images/${IMAGE_URN}`, { body: { status: 'AVAILABLE' } });
}

function post(
  id: string,
  extra: Partial<{
    commentary: string;
    createdAt: number;
    lifecycleState: string;
    image: string;
    images: readonly string[];
  }> = {},
): Record<string, unknown> {
  return {
    id,
    author: ORG_URN,
    commentary: extra.commentary ?? '',
    lifecycleState: extra.lifecycleState ?? 'PUBLISHED',
    createdAt: extra.createdAt ?? NOW.getTime() + 1000,
    ...(extra.image === undefined ? {} : { content: { media: { id: extra.image } } }),
    ...(extra.images === undefined
      ? {}
      : { content: { multiImage: { images: extra.images.map((id) => ({ id })) } } }),
  };
}

const created = (id: string = POST_URN) => ({ status: 201, headers: { 'x-restli-id': id } });

function expectKind<K extends PublishOutcome['kind']>(
  outcome: PublishOutcome,
  kind: K,
): Extract<PublishOutcome, { kind: K }> {
  expect(outcome.kind).toBe(kind);
  return outcome as Extract<PublishOutcome, { kind: K }>;
}

describe('text posts', () => {
  it('posts as the organisation and returns the post and its address', async () => {
    linkedin.on('POST', '/posts', created());
    const { request: req, saved } = request();
    const outcome = expectKind(await provider().publish(req), 'published');
    expect(outcome.externalPostId).toBe(POST_URN);
    expect(outcome.permalink).toBe(`https://www.linkedin.com/feed/update/${POST_URN}/`);
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      author: ORG_URN,
      commentary: CAPTION,
      visibility: 'PUBLIC',
      lifecycleState: 'PUBLISHED',
    });
    expect(saved[0]).toMatchObject({ stage: 'publishing', kind: 'none' });
    expect(saved[saved.length - 1]).toMatchObject({ stage: 'created', postId: POST_URN });
  });

  it('records the checkpoint before the public call', async () => {
    const order: string[] = [];
    linkedin.on('POST', '/posts', () => {
      order.push('post');
      return created();
    });
    const { request: req } = request({
      saveCheckpoint: (checkpoint) => {
        order.push(`checkpoint:${checkpoint['stage']}`);
        return Promise.resolve();
      },
    });
    await provider().publish(req);
    expect(order.slice(0, 2)).toEqual(['checkpoint:publishing', 'post']);
  });

  it('escapes characters LinkedIn reserves, keeping hashtags', async () => {
    linkedin.on('POST', '/posts', created());
    const { request: req } = request({ caption: 'Hello (world) @you #launch C# *bold*' });
    await provider().publish(req);
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      commentary: 'Hello \\(world\\) \\@you #launch C\\# \\*bold\\*',
    });
  });

  it('reads escaped text back to what was typed', () => {
    const typed = 'Hello (world) @you #launch C# *bold* a_b {x} a|b';
    expect(fromLittleText(toLittleText(typed))).toBe(typed);
    expect(fromLittleText('Go {hashtag|\\#|coding}')).toBe('Go #coding');
  });

  it('refuses a text post with no text, or a too long caption, without calling LinkedIn', async () => {
    expectKind(await provider().publish(request({ caption: '   ' }).request), 'rejected');
    expectKind(
      await provider().publish(request({ caption: 'a'.repeat(3001) }).request),
      'rejected',
    );
    expect(linkedin.calls).toHaveLength(0);
  });
});

describe('connection problems', () => {
  it('reports not connected when there are no credentials', async () => {
    credentialsResult = { kind: 'not_connected', message: 'No page is linked.' };
    const outcome = expectKind(await provider().publish(request().request), 'not_connected');
    expect(outcome.message).toBe('No page is linked.');
    expect(linkedin.calls).toHaveLength(0);
  });

  it('passes on a temporary problem with the login as a retry', async () => {
    credentialsResult = {
      kind: 'retry',
      message: 'LinkedIn could not be reached to renew the login.',
    };
    expectKind(await provider().publish(request().request), 'retry');
    expect(linkedin.calls).toHaveLength(0);
  });

  it('treats 401 as a reconnect, with no search for the post', async () => {
    linkedin.on('POST', '/posts', linkedInError(401, 'Invalid access token'));
    expectKind(await provider().publish(request().request), 'not_connected');
    expect(problems).toEqual([['account-1', 'token']]);
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(0);
  });

  it('treats 403 as a missing permission', async () => {
    linkedin.on('POST', '/posts', linkedInError(403, 'ACCESS_DENIED'));
    const outcome = expectKind(await provider().publish(request().request), 'not_connected');
    expect(outcome.message).toContain('super admin or content admin');
    expect(problems).toEqual([['account-1', 'permission']]);
  });

  it('retries after 429 without searching', async () => {
    linkedin.on('POST', '/posts', linkedInError(429, 'Too many requests'));
    expectKind(await provider().publish(request().request), 'retry');
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(0);
  });

  it('rejects a post LinkedIn refuses as invalid', async () => {
    linkedin.on('POST', '/posts', linkedInError(422, 'Unprocessable'));
    const outcome = expectKind(await provider().publish(request().request), 'rejected');
    expect(outcome.message).toContain('Unprocessable');
  });
});

describe('image posts', () => {
  it('reads the image from storage, uploads it, waits for it, then posts it', async () => {
    whenImageWorks();
    linkedin.on('POST', '/posts', created());
    const { request: req, saved } = request({ image: IMAGE });
    expectKind(await provider().publish(req), 'published');
    expect(reads).toEqual([`ws/abc.jpg:0+${JPEG.byteLength}`]);
    expect(
      linkedin.callsTo('PUT', '/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0')[0]?.body,
    ).toEqual(JPEG);
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      content: { media: { id: IMAGE_URN } },
    });
    expect(saved.map((s) => s['stage'])).toEqual(['images', 'publishing', 'created']);
    expect(saved[1]).toMatchObject({ media: JSON.stringify([IMAGE_URN]), kind: 'media' });
  });

  it('reuses an image already uploaded by an earlier attempt', async () => {
    linkedin
      .on('GET', `/images/${IMAGE_URN}`, { body: { status: 'AVAILABLE' } })
      .on('POST', '/posts', created());
    const { request: req } = request({
      image: IMAGE,
      checkpoint: {
        stage: 'images',
        images: JSON.stringify([{ assetId: 'asset-1', urn: IMAGE_URN }]),
      },
    });
    expectKind(await provider().publish(req), 'published');
    expect(linkedin.callsTo('POST', '/images')).toHaveLength(0);
    expect(reads).toHaveLength(0);
  });

  it('waits while LinkedIn processes the image', async () => {
    whenImageWorks();
    linkedin
      .on(
        'GET',
        `/images/${IMAGE_URN}`,
        { body: { status: 'PROCESSING' } },
        { body: { status: 'AVAILABLE' } },
      )
      .on('POST', '/posts', created());
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'published');
    expect(linkedin.callsTo('GET', `/images/${IMAGE_URN}`)).toHaveLength(2);
  });

  it('carries on later, keeping the image, while it is still processing', async () => {
    whenImageWorks();
    linkedin.on('GET', `/images/${IMAGE_URN}`, { body: { status: 'PROCESSING' } });
    const { request: req, saved } = request({ image: IMAGE });
    const outcome = expectKind(await provider().publish(req), 'in_progress');
    expect(outcome.mayPublish).toBe(false);
    expect(saved).toEqual([
      { stage: 'images', images: JSON.stringify([{ assetId: 'asset-1', urn: IMAGE_URN }]) },
    ]);
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(0);
  });

  it('rejects an image LinkedIn cannot process', async () => {
    whenImageWorks();
    linkedin.on('GET', `/images/${IMAGE_URN}`, { body: { status: 'PROCESSING_FAILED' } });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'rejected');
  });

  it('rejects an image that cannot be read from storage, sending nothing', async () => {
    stored.clear();
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'rejected');
    expect(linkedin.calls).toHaveLength(0);
  });

  it('retries when the upload itself fails temporarily', async () => {
    linkedin
      .on('POST', '/images', { body: { value: { uploadUrl: UPLOAD_URL, image: IMAGE_URN } } })
      .on('PUT', '/dms-uploads/C4E10AQFoyyAjHPMQuQ/uploaded-image/0', { status: 503 });
    expectKind(await provider().publish(request({ image: IMAGE }).request), 'retry');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(0);
  });
});

describe('several images', () => {
  const images = ['a', 'b', 'c'].map((name) => ({
    ...IMAGE,
    id: `asset-${name}`,
    storageKey: `ws/${name}.jpg`,
  }));

  function whenImagesWork(): void {
    let count = 0;
    linkedin
      .on('POST', '/images', () => {
        count += 1;
        return {
          body: {
            value: {
              uploadUrl: `https://www.linkedin.com/dms-uploads/I${count}/uploaded-image/0?ut=x`,
              image: `urn:li:image:I${count}`,
            },
          },
        };
      })
      .on('PUT', '/dms-uploads/I1/uploaded-image/0', { status: 201 })
      .on('PUT', '/dms-uploads/I2/uploaded-image/0', { status: 201 })
      .on('PUT', '/dms-uploads/I3/uploaded-image/0', { status: 503 })
      .on('PUT', '/dms-uploads/I4/uploaded-image/0', { status: 201 });
    for (const n of [1, 2, 3, 4]) {
      linkedin.on('GET', `/images/urn:li:image:I${n}`, { body: { status: 'AVAILABLE' } });
    }
  }

  beforeEach(() => {
    for (const name of ['a', 'b', 'c']) stored.set(`ws/${name}.jpg`, JPEG);
  });

  it('posts a carousel as one multi-image post, carrying on from the images LinkedIn already has', async () => {
    whenImagesWork();
    linkedin.on('POST', '/posts', created());
    const first = request({ images });
    // The third image fails once: the two LinkedIn has are kept for the next attempt.
    const retry = expectKind(await provider().publish(first.request), 'retry');
    expect(retry.keepCheckpoint?.['images']).toBe(
      JSON.stringify([
        { assetId: 'asset-a', urn: 'urn:li:image:I1' },
        { assetId: 'asset-b', urn: 'urn:li:image:I2' },
      ]),
    );
    const second = request({ images, checkpoint: retry.keepCheckpoint ?? null });
    expectKind(await provider().publish(second.request), 'published');
    expect(linkedin.callsTo('POST', '/images')).toHaveLength(4);
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      content: {
        multiImage: {
          images: [{ id: 'urn:li:image:I1' }, { id: 'urn:li:image:I2' }, { id: 'urn:li:image:I4' }],
        },
      },
    });
  });

  it('finds a multi-image post by its images after an unclear answer', async () => {
    linkedin
      .on('GET', '/images/urn:li:image:X1', { body: { status: 'AVAILABLE' } })
      .on('GET', '/images/urn:li:image:X2', { body: { status: 'AVAILABLE' } })
      .on('POST', '/posts', { status: 504 })
      .on('GET', '/posts', {
        body: {
          elements: [post('urn:li:ugcPost:9', { images: ['urn:li:image:X1', 'urn:li:image:X2'] })],
        },
      });
    const done = request({
      images: images.slice(0, 2),
      checkpoint: {
        stage: 'images',
        images: JSON.stringify([
          { assetId: 'asset-a', urn: 'urn:li:image:X1' },
          { assetId: 'asset-b', urn: 'urn:li:image:X2' },
        ]),
      },
    });
    const outcome = expectKind(await provider().publish(done.request), 'published');
    expect(outcome.externalPostId).toBe('urn:li:ugcPost:9');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
  });
});

describe('videos', () => {
  const video: PublishVideo = {
    id: 'video-1',
    url: 'https://app.test/media/v.mp4',
    publiclyReachable: true,
    storageKey: 'ws/v.mp4',
    filename: 'v.mp4',
    mimeType: 'video/mp4',
    fileSize: VIDEO_SIZE,
    width: 1080,
    height: 1920,
    durationMs: 12_000,
    cover: null,
  };

  function whenVideoWorks(): void {
    stored.set('ws/v.mp4', new Uint8Array(VIDEO_SIZE));
    linkedin.on('POST', '/videos', (call) =>
      call.query.get('action') === 'initializeUpload'
        ? {
            body: {
              value: {
                video: VIDEO_URN,
                uploadToken: '',
                uploadInstructions: [0, 1, 2].map((n) => ({
                  uploadUrl: videoPartUrl(n),
                  firstByte: n * PART,
                  lastByte: Math.min((n + 1) * PART, VIDEO_SIZE) - 1,
                })),
              },
            },
          }
        : { status: 200, body: {} },
    );
    for (const n of [0, 1, 2]) {
      linkedin.on('PUT', `/dms-uploads/C5505AQH-oV1qvnFtKA/uploadedVideo/${n}`, {
        status: 200,
        headers: { etag: `etag-${n}` },
      });
    }
  }

  it('sends the parts, finalises with the ETags, waits for AVAILABLE, then posts the video', async () => {
    whenVideoWorks();
    linkedin
      .on(
        'GET',
        `/videos/${VIDEO_URN}`,
        { body: { status: 'PROCESSING' } },
        { body: { status: 'AVAILABLE' } },
      )
      .on('POST', '/posts', created());
    const { request: req, saved } = request({ video, caption: 'Watch this' });
    expectKind(await provider().publish(req), 'published');
    const finalize = linkedin
      .callsTo('POST', '/videos')
      .find((call) => call.query.get('action') === 'finalizeUpload');
    expect(finalize?.body).toEqual({
      finalizeUploadRequest: {
        video: VIDEO_URN,
        uploadToken: '',
        uploadedPartIds: ['etag-0', 'etag-1', 'etag-2'],
      },
    });
    expect(linkedin.callsTo('POST', '/posts')[0]?.body).toMatchObject({
      content: { media: { id: VIDEO_URN } },
    });
    expect(reads).toEqual([
      `ws/v.mp4:0+${PART}`,
      `ws/v.mp4:${PART}+${PART}`,
      `ws/v.mp4:${2 * PART}+${PART / 2}`,
    ]);
    expect(saved.map((item) => item['stage'])).toEqual([
      'video_parts',
      'video_parts',
      'video_parts',
      'video_parts',
      'video_finalized',
      'publishing',
      'created',
    ]);
  });

  it('sends a few parts per run and carries on from the checkpoint', async () => {
    whenVideoWorks();
    linkedin
      .on('GET', `/videos/${VIDEO_URN}`, { body: { status: 'AVAILABLE' } })
      .on('POST', '/posts', created());
    const first = request({ video });
    const waiting = expectKind(
      await provider({ maxPartsPerRun: 2 }).publish(first.request),
      'in_progress',
    );
    expect(waiting.mayPublish).toBe(false);
    expect(
      linkedin.callsTo('PUT', '/dms-uploads/C5505AQH-oV1qvnFtKA/uploadedVideo/2'),
    ).toHaveLength(0);
    const last = first.saved[first.saved.length - 1] ?? null;
    expect(last).toMatchObject({
      stage: 'video_parts',
      etags: JSON.stringify(['etag-0', 'etag-1']),
    });
    const second = request({ video, checkpoint: last });
    expectKind(await provider({ maxPartsPerRun: 2 }).publish(second.request), 'published');
    expect(
      linkedin.calls.filter((call) => call.query.get('action') === 'initializeUpload'),
    ).toHaveLength(1);
    expect(
      linkedin.callsTo('PUT', '/dms-uploads/C5505AQH-oV1qvnFtKA/uploadedVideo/0'),
    ).toHaveLength(1);
  });

  it('keeps the parts sent when one fails for a moment, and starts again when the address expired', async () => {
    whenVideoWorks();
    linkedin.on('PUT', '/dms-uploads/C5505AQH-oV1qvnFtKA/uploadedVideo/1', { status: 503 });
    const first = request({ video });
    const retry = expectKind(await provider().publish(first.request), 'retry');
    expect(retry.keepCheckpoint).toMatchObject({ etags: JSON.stringify(['etag-0']) });
    linkedin.on(
      'PUT',
      '/dms-uploads/C5505AQH-oV1qvnFtKA/uploadedVideo/1',
      linkedInError(401, 'Upload URL expired'),
    );
    const second = request({ video, checkpoint: retry.keepCheckpoint ?? null });
    const restart = expectKind(await provider().publish(second.request), 'retry');
    expect(restart.keepCheckpoint).toBeUndefined();
    expect(restart.message).toContain('start again');
    expect(problems).toEqual([]);
  });

  it('waits while LinkedIn processes the video, and rejects one it cannot process', async () => {
    const finalized: Checkpoint = {
      stage: 'video_finalized',
      videoAsset: 'video-1',
      videoUrn: VIDEO_URN,
    };
    linkedin.on('GET', `/videos/${VIDEO_URN}`, { body: { status: 'PROCESSING' } });
    expectKind(
      await provider().publish(request({ video, checkpoint: finalized }).request),
      'in_progress',
    );
    linkedin.on('GET', `/videos/${VIDEO_URN}`, {
      body: { status: 'PROCESSING_FAILED', processingFailureReason: 'Unsupported codec' },
    });
    const rejected = expectKind(
      await provider().publish(request({ video, checkpoint: finalized }).request),
      'rejected',
    );
    expect(rejected.message).toContain('Unsupported codec');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(0);
  });

  it('refuses a video outside LinkedIn’s limits without sending anything', async () => {
    expectKind(
      await provider().publish(request({ video: { ...video, durationMs: 1000 } }).request),
      'rejected',
    );
    expectKind(
      await provider().publish(request({ video: { ...video, fileSize: 1000 } }).request),
      'rejected',
    );
    expect(linkedin.calls).toHaveLength(0);
  });
});

describe('remove and exists', () => {
  const reference: PostReference = {
    variantId: 'variant-1',
    account: {
      id: 'account-1',
      platform: 'linkedin',
      handle: 'company',
      connectionStatus: 'connected',
    },
    externalPostId: POST_URN,
  };

  it('deletes a post, and says so when LinkedIn no longer has it', async () => {
    linkedin.on('DELETE', `/posts/${POST_URN}`, { status: 204 });
    expect(await provider().remove?.(reference)).toEqual({ kind: 'removed' });
    linkedin.on('DELETE', `/posts/${POST_URN}`, linkedInError(404, 'Not found'));
    expect(await provider().remove?.(reference)).toEqual({ kind: 'already_gone' });
  });

  it('passes on a refusal to delete without marking the login', async () => {
    linkedin.on('DELETE', `/posts/${POST_URN}`, linkedInError(403, 'ACCESS_DENIED'));
    expect((await provider().remove?.(reference))?.kind).toBe('permission_refused');
    expect(problems).toEqual([]);
    linkedin.on('DELETE', `/posts/${POST_URN}`, linkedInError(401, 'Expired'));
    expect((await provider().remove?.(reference))?.kind).toBe('not_connected');
    expect(problems).toEqual([['account-1', 'token']]);
  });

  it('asks whether a post is still there', async () => {
    linkedin.on(
      'GET',
      `/posts/${POST_URN}`,
      { body: post(POST_URN) },
      linkedInError(404, 'Not found'),
      linkedInError(500, 'Down'),
    );
    expect(await provider().exists?.(reference)).toEqual({ kind: 'exists' });
    expect(await provider().exists?.(reference)).toEqual({ kind: 'gone' });
    expect((await provider().exists?.(reference))?.kind).toBe('unknown');
  });
});

describe('an unclear result', () => {
  const unclear = [{ status: 503 }, { throws: 'timeout' }, { throws: 'network' }] as const;

  for (const reply of unclear) {
    it(`finds a text post that was made (${JSON.stringify(reply)}) and never sends twice`, async () => {
      linkedin.on('POST', '/posts', reply);
      linkedin.on('GET', '/posts', {
        body: { elements: [post('urn:li:share:55', { commentary: CAPTION })] },
      });
      const outcome = expectKind(await provider().publish(request().request), 'published');
      expect(outcome.externalPostId).toBe('urn:li:share:55');
      expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
    });
  }

  it('finds an image post by its image, whatever the text reads back as', async () => {
    whenImageWorks();
    linkedin.on('POST', '/posts', { throws: 'timeout' });
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:56', { commentary: 'odd', image: IMAGE_URN })] },
    });
    const outcome = expectKind(
      await provider().publish(request({ image: IMAGE }).request),
      'published',
    );
    expect(outcome.externalPostId).toBe('urn:li:share:56');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
  });

  it('matches escaped text as it is read back', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', {
      body: {
        elements: [post('urn:li:share:57', { commentary: 'Hi \\(there\\) {hashtag|\\#|go}' })],
      },
    });
    const outcome = expectKind(
      await provider().publish(request({ caption: 'Hi (there) #go' }).request),
      'published',
    );
    expect(outcome.externalPostId).toBe('urn:li:share:57');
  });

  it('retries only after looking twice and finding nothing', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', {
      body: {
        elements: [
          post('urn:li:share:1', { commentary: 'old', createdAt: NOW.getTime() - 3_600_000 }),
        ],
      },
    });
    expectKind(await provider().publish(request().request), 'retry');
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(2);
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
  });

  it('is uncertain when other posts appeared that could be ours', async () => {
    linkedin.on('POST', '/posts', { throws: 'timeout' });
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:2', { commentary: 'something else' })] },
    });
    expectKind(await provider().publish(request().request), 'uncertain');
  });

  it('ignores a post that failed to publish', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', {
      body: {
        elements: [
          post('urn:li:share:3', { commentary: CAPTION, lifecycleState: 'PUBLISH_FAILED' }),
        ],
      },
    });
    expectKind(await provider().publish(request().request), 'retry');
  });

  it('is uncertain when the page cannot be read', async () => {
    linkedin.on('POST', '/posts', { status: 503 });
    linkedin.on('GET', '/posts', linkedInError(403, 'ACCESS_DENIED'));
    expectKind(await provider().publish(request().request), 'uncertain');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(1);
  });

  it('never retries a post LinkedIn accepted without naming it', async () => {
    linkedin.on('POST', '/posts', { status: 201 });
    linkedin.on('GET', '/posts', { body: { elements: [] } });
    expectKind(await provider().publish(request().request), 'uncertain');
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:58', { commentary: CAPTION })] },
    });
    const outcome = expectKind(await provider().publish(request().request), 'published');
    expect(outcome.externalPostId).toBe('urn:li:share:58');
  });
});

describe('recover', () => {
  const stored = (extra: Record<string, string> = {}): Checkpoint => ({
    stage: 'publishing',
    startedAt: String(NOW.getTime()),
    kind: 'none',
    media: '[]',
    ...extra,
  });

  function recover(checkpoint: Checkpoint | null): ReturnType<SocialProvider['recover']> {
    const { request: req } = request({ checkpoint });
    return provider().recover(req);
  }

  it('says nothing was published when nothing was recorded, and carries on with media', async () => {
    expect(await recover(null)).toEqual({ kind: 'not_published' });
    expect(await recover({ stage: 'images', images: '[]' })).toMatchObject({
      kind: 'in_progress',
      mayPublish: false,
    });
    expect(await recover({ stage: 'video_parts', videoUrn: VIDEO_URN })).toMatchObject({
      kind: 'in_progress',
    });
    expect(linkedin.calls).toHaveLength(0);
  });

  it('never sends again when publish is called after the public call started', async () => {
    linkedin.on('GET', '/posts', { body: { elements: [] } });
    const { request: req } = request({ checkpoint: stored() });
    expectKind(await provider().publish(req), 'uncertain');
    expect(linkedin.callsTo('POST', '/posts')).toHaveLength(0);
  });

  it('finds the post on the page', async () => {
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:60', { commentary: CAPTION })] },
    });
    expect(await recover(stored())).toMatchObject({
      kind: 'published',
      externalPostId: 'urn:li:share:60',
    });
  });

  it('asks for the post directly when its ID was recorded', async () => {
    linkedin.on('GET', `/posts/${POST_URN}`, { body: post(POST_URN, { commentary: CAPTION }) });
    expect(await recover(stored({ stage: 'created', postId: POST_URN }))).toMatchObject({
      kind: 'published',
      externalPostId: POST_URN,
    });
    expect(linkedin.callsTo('GET', '/posts')).toHaveLength(0);
  });

  it('falls back to the list when the recorded post is gone', async () => {
    linkedin.on('GET', `/posts/${POST_URN}`, linkedInError(404, 'Not found'));
    linkedin.on('GET', '/posts', { body: { elements: [] } });
    expect(await recover(stored({ stage: 'created', postId: POST_URN }))).toEqual({
      kind: 'not_published',
    });
  });

  it('matches an image post by its recorded image', async () => {
    linkedin.on('GET', '/posts', {
      body: { elements: [post('urn:li:share:61', { image: IMAGE_URN })] },
    });
    expect(
      await recover(stored({ kind: 'media', media: JSON.stringify([IMAGE_URN]) })),
    ).toMatchObject({
      kind: 'published',
      externalPostId: 'urn:li:share:61',
    });
  });

  it('is uncertain when the record is unreadable or LinkedIn cannot be asked', async () => {
    expect((await recover({ stage: 'mystery' })).kind).toBe('uncertain');
    linkedin.on('GET', '/posts', linkedInError(500, 'Server error'));
    expect((await recover(stored())).kind).toBe('uncertain');
    credentialsResult = { kind: 'not_connected', message: 'x' };
    expect((await recover(stored())).kind).toBe('uncertain');
  });
});

describe('secrets', () => {
  it('never puts the token in an outcome message or a log line', async () => {
    linkedin.on('POST', '/posts', linkedInError(503, `Failure for Bearer ${TOKEN}`));
    linkedin.on('GET', '/posts', linkedInError(500, `Failure for Bearer ${TOKEN}`));
    const outcome = await provider().publish(request().request);
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
    expect(logged.join('\n')).not.toContain(TOKEN);
  });
});
