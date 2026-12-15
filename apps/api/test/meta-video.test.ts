import { beforeEach, describe, expect, it } from 'vitest';
import { createGraphClient } from '../src/meta/graph.js';
import {
  facebookReelExists,
  instagramReelExists,
  isResumableReelCheckpoint,
  publishFacebookReel,
  publishInstagramReel,
  recoverFacebookReel,
  recoverInstagramReel,
  removeFacebookReel,
  removeInstagramReel,
} from '../src/publishing/meta-video.js';
import type { ReelDeps, ReelRequest } from '../src/publishing/meta-video.js';
import type { Checkpoint } from '../src/publishing/provider.js';
import { FakeMeta, FakeRupload, graphError } from './fake-meta.js';

const IG = { token: 'ig-token', instagramUserId: '17841400000000001' };
const FB = { token: 'page-token', pageId: '1000200030004000' };
const VIDEO = 'https://social.example.test/media/ws/clip.mp4';
const COVER = 'https://social.example.test/media/ws/cover.jpg';
const NOW = new Date('2030-06-01T12:00:00.000Z');

let meta: FakeMeta;
let rupload: FakeRupload;
let clock = NOW.getTime();
let sleeps: number[];

function deps(extra: Partial<ReelDeps> = {}): ReelDeps {
  return {
    graph: createGraphClient({ fetch: meta.fetch }),
    fetch: rupload.fetch,
    now: () => new Date(clock),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    pollIntervalMs: 10,
    maxPolls: 3,
    retryAfterMs: 60_000,
    ...extra,
  };
}

/** A request that records every checkpoint, with how many Graph calls had been made at the time. */
function request(extra: Partial<ReelRequest> = {}) {
  const saved: Array<{ checkpoint: Checkpoint; callsBefore: number }> = [];
  const value: ReelRequest = {
    variantId: 'variant-1',
    caption: 'A caption #reel',
    videoUrl: VIDEO,
    checkpoint: null,
    saveCheckpoint: (checkpoint) => {
      saved.push({ checkpoint, callsBefore: meta.calls.length });
      return Promise.resolve();
    },
    ...extra,
  };
  return { value, saved, stages: () => saved.map((entry) => entry.checkpoint['stage']) };
}

beforeEach(() => {
  meta = new FakeMeta();
  rupload = new FakeRupload();
  clock = NOW.getTime();
  sleeps = [];
});

// ======================================================================
// Instagram
// ======================================================================

const igMedia = `${IG.instagramUserId}/media`;
const igPublish = `${IG.instagramUserId}/media_publish`;

function igHappy(statuses: readonly string[] = ['FINISHED']): void {
  meta
    .on('GET', `${IG.instagramUserId}/content_publishing_limit`, {
      body: { data: [{ quota_usage: 1, config: { quota_total: 100 } }] },
    })
    .on('POST', igMedia, { body: { id: 'container-1' } })
    .onSequence(
      'GET',
      'container-1',
      statuses.map((status_code) => ({ body: { status_code, id: 'container-1' } })),
    )
    .on('POST', igPublish, { body: { id: 'media-9' } })
    .on('GET', 'media-9', { body: { permalink: 'https://www.instagram.com/reel/abc/' } });
}

describe('publishInstagramReel', () => {
  it('creates a reel container, waits for it, publishes, and reads the permalink', async () => {
    igHappy(['IN_PROGRESS', 'IN_PROGRESS', 'FINISHED']);
    const req = request({ coverUrl: COVER });
    const outcome = await publishInstagramReel(deps(), IG, req.value);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: 'media-9',
      permalink: 'https://www.instagram.com/reel/abc/',
    });
    const create = meta.callsTo('POST', igMedia)[0];
    expect(Object.fromEntries(create?.params ?? [])).toEqual({
      media_type: 'REELS',
      video_url: VIDEO,
      caption: 'A caption #reel',
      share_to_feed: 'true',
      cover_url: COVER,
      access_token: 'ig-token',
    });
    expect(meta.callsTo('POST', igPublish)).toHaveLength(1);
    expect(sleeps).toEqual([10, 10]);
  });

  it('saves a checkpoint before each step that cannot be undone', async () => {
    igHappy();
    const req = request();
    await publishInstagramReel(deps(), IG, req.value);
    expect(req.stages()).toEqual(['creating', 'container', 'publishing']);
    // "creating" before the container was made, "publishing" before media_publish was called.
    const publishing = req.saved[2];
    expect(publishing?.checkpoint).toMatchObject({ containerId: 'container-1', kind: 'reel' });
    const publishCall = meta.calls.findIndex((call) => call.path === igPublish);
    expect(publishing?.callsBefore).toBeLessThanOrEqual(publishCall);
    const createCall = meta.calls.findIndex((call) => call.path === igMedia);
    expect(req.saved[0]?.callsBefore).toBeLessThanOrEqual(createCall);
  });

  it('leaves out the cover and the feed when asked', async () => {
    igHappy();
    await publishInstagramReel(deps(), IG, { ...request().value, shareToFeed: false });
    const params = meta.callsTo('POST', igMedia)[0]?.params;
    expect(params?.get('share_to_feed')).toBe('false');
    expect(params?.has('cover_url')).toBe(false);
  });

  it('returns in_progress when processing outlasts one call, and carries on from the checkpoint', async () => {
    igHappy(['IN_PROGRESS', 'IN_PROGRESS', 'IN_PROGRESS', 'FINISHED']);
    const first = request();
    const outcome = await publishInstagramReel(deps(), IG, first.value);
    expect(outcome).toEqual({
      kind: 'in_progress',
      message: 'Instagram is still processing the video.',
      retryAfterMs: 60_000,
      mayPublish: false,
    });
    expect(first.saved.at(-1)?.checkpoint).toMatchObject({
      stage: 'container',
      containerId: 'container-1',
    });
    expect(meta.callsTo('POST', igPublish)).toHaveLength(0);

    // The next scheduler tick: same checkpoint, no second container.
    clock += 60_000;
    const second = request({ checkpoint: first.saved.at(-1)?.checkpoint ?? null });
    const done = await publishInstagramReel(deps(), IG, second.value);
    expect(done.kind).toBe('published');
    expect(meta.callsTo('POST', igMedia)).toHaveLength(1);
    expect(meta.callsTo('POST', igPublish)).toHaveLength(1);
    expect(second.stages()).toEqual(['publishing']);
  });

  it('keeps asking, and never publishes, while the container is still processing (the engine bounds the wait)', async () => {
    igHappy(['IN_PROGRESS']);
    const started = String(NOW.getTime() - 31 * 60 * 1000);
    const outcome = await publishInstagramReel(
      deps(),
      IG,
      request({
        checkpoint: {
          stage: 'container',
          kind: 'reel',
          startedAt: started,
          containerId: 'container-1',
        },
      }).value,
    );
    expect(outcome.kind).toBe('in_progress');
    expect(meta.callsTo('POST', igPublish)).toHaveLength(0);
  });

  it('rejects a video Instagram cannot process, with its reason', async () => {
    igHappy();
    meta.onSequence('GET', 'container-1', [
      { body: { status_code: 'ERROR', status: 'Error: aspect ratio not supported' } },
    ]);
    const outcome = await publishInstagramReel(deps(), IG, request().value);
    expect(outcome).toEqual({
      kind: 'rejected',
      message: 'Instagram could not process the video: Error: aspect ratio not supported',
    });
    expect(meta.callsTo('POST', igPublish)).toHaveLength(0);
  });

  it('retries when the container expired', async () => {
    igHappy();
    meta.onSequence('GET', 'container-1', [{ body: { status_code: 'EXPIRED' } }]);
    const outcome = await publishInstagramReel(deps(), IG, request().value);
    expect(outcome).toMatchObject({ kind: 'retry' });
  });

  it('does not start when the daily limit is used up', async () => {
    igHappy();
    meta.on('GET', `${IG.instagramUserId}/content_publishing_limit`, {
      body: { data: [{ quota_usage: 100, config: { quota_total: 100 } }] },
    });
    const outcome = await publishInstagramReel(deps(), IG, request().value);
    expect(outcome.kind).toBe('retry');
    expect(meta.callsTo('POST', igMedia)).toHaveLength(0);
  });

  describe('errors creating the container are mapped and are always safe to retry', () => {
    const cases: Array<
      [string, ReturnType<typeof graphError> | { throws: 'network' | 'timeout' }, string]
    > = [
      ['an expired token', graphError(190, 'Token expired', { status: 401 }), 'not_connected'],
      ['a missing permission', graphError(10, 'Permission denied'), 'not_connected'],
      ['a rate limit', graphError(4, 'Too many calls', { status: 429 }), 'retry'],
      [
        'a temporary error',
        graphError(2, 'Service temporarily unavailable', { status: 500 }),
        'retry',
      ],
      [
        'a refused video',
        graphError(100, 'Invalid parameter', { userMessage: 'Bad video' }),
        'rejected',
      ],
      ['a lost connection', { throws: 'network' }, 'retry'],
      ['a timeout', { throws: 'timeout' }, 'retry'],
    ];
    it.each(cases)('%s', async (_name, reply, kind) => {
      igHappy();
      meta.on('POST', igMedia, reply);
      const outcome = await publishInstagramReel(deps(), IG, request().value);
      expect(outcome.kind).toBe(kind);
      expect(meta.callsTo('POST', igPublish)).toHaveLength(0);
      if (outcome.kind === 'not_connected') {
        expect(outcome.reason).toBe(_name === 'an expired token' ? 'token' : 'permission');
      }
    });
  });

  describe('an unclear publish is settled by asking, never by sending again', () => {
    it('finds the post through the container status and the account posts', async () => {
      igHappy();
      meta
        .on('POST', igPublish, { throws: 'timeout' })
        .on('GET', 'container-1', { body: { status_code: 'PUBLISHED' } })
        .on('GET', igMedia, {
          body: {
            data: [
              {
                id: 'media-77',
                caption: 'A caption #reel',
                permalink: 'https://www.instagram.com/reel/zzz/',
                timestamp: new Date(clock + 1000).toISOString(),
              },
            ],
          },
        });
      // The status calls before publish must say FINISHED: use a sequence.
      meta.onSequence('GET', 'container-1', [
        { body: { status_code: 'FINISHED' } },
        { body: { status_code: 'PUBLISHED' } },
      ]);
      const outcome = await publishInstagramReel(deps(), IG, request().value);
      expect(outcome).toEqual({
        kind: 'published',
        externalPostId: 'media-77',
        permalink: 'https://www.instagram.com/reel/zzz/',
      });
      expect(meta.callsTo('POST', igPublish)).toHaveLength(1);
    });

    it('says the container id when the account posts cannot be read', async () => {
      igHappy();
      meta
        .on('POST', igPublish, { throws: 'network' })
        .onSequence('GET', 'container-1', [
          { body: { status_code: 'FINISHED' } },
          { body: { status_code: 'PUBLISHED' } },
        ])
        .on('GET', igMedia, { throws: 'network' });
      const outcome = await publishInstagramReel(deps(), IG, request().value);
      expect(outcome).toEqual({ kind: 'published', externalPostId: 'container-1' });
    });

    it('asks twice, then retries, when the container is still not published', async () => {
      igHappy();
      meta
        .on('POST', igPublish, { throws: 'timeout' })
        .onSequence('GET', 'container-1', [{ body: { status_code: 'FINISHED' } }]);
      const outcome = await publishInstagramReel(deps(), IG, request().value);
      expect(outcome.kind).toBe('retry');
      expect(meta.callsTo('POST', igPublish)).toHaveLength(1);
      expect(sleeps.length).toBeGreaterThanOrEqual(1);
    });

    it('is uncertain only when Instagram cannot be asked at all', async () => {
      igHappy();
      meta
        .on('POST', igPublish, { throws: 'network' })
        .onSequence('GET', 'container-1', [
          { body: { status_code: 'FINISHED' } },
          { throws: 'network' },
        ])
        .on('GET', igMedia, { throws: 'network' });
      const outcome = await publishInstagramReel(deps(), IG, request().value);
      expect(outcome.kind).toBe('uncertain');
      expect(meta.callsTo('POST', igPublish)).toHaveLength(1);
    });

    it('takes a refusal Meta gave in words as definite', async () => {
      igHappy();
      meta.on('POST', igPublish, graphError(9007, 'Media ID is not available', { status: 400 }));
      const outcome = await publishInstagramReel(deps(), IG, request().value);
      expect(outcome.kind).toBe('rejected');
    });
  });

  it('checks before publishing again when an earlier call stopped at "publishing"', async () => {
    igHappy();
    meta.on('GET', 'container-1', { body: { status_code: 'PUBLISHED' } });
    meta.on('GET', igMedia, {
      body: {
        data: [
          {
            id: 'media-5',
            caption: 'A caption #reel',
            timestamp: new Date(clock).toISOString(),
          },
        ],
      },
    });
    const outcome = await publishInstagramReel(
      deps(),
      IG,
      request({
        checkpoint: {
          stage: 'publishing',
          kind: 'reel',
          startedAt: String(clock),
          containerId: 'container-1',
        },
      }).value,
    );
    expect(outcome).toMatchObject({ kind: 'published', externalPostId: 'media-5' });
    expect(meta.callsTo('POST', igPublish)).toHaveLength(0);
    expect(meta.callsTo('POST', igMedia)).toHaveLength(0);
  });

  it('publishes the existing container when an earlier call stopped at "publishing" and nothing went out', async () => {
    igHappy();
    meta.onSequence('GET', 'container-1', [
      { body: { status_code: 'FINISHED' } },
      { body: { status_code: 'FINISHED' } },
    ]);
    const outcome = await publishInstagramReel(
      deps(),
      IG,
      request({
        checkpoint: {
          stage: 'publishing',
          kind: 'reel',
          startedAt: String(clock),
          containerId: 'container-1',
        },
      }).value,
    );
    expect(outcome.kind).toBe('published');
    expect(meta.callsTo('POST', igMedia)).toHaveLength(0);
    expect(meta.callsTo('POST', igPublish)).toHaveLength(1);
  });

  it('is uncertain, without publishing, when that earlier call cannot be checked', async () => {
    igHappy();
    meta.on('GET', 'container-1', { throws: 'network' }).on('GET', igMedia, { throws: 'network' });
    const outcome = await publishInstagramReel(
      deps(),
      IG,
      request({
        checkpoint: {
          stage: 'publishing',
          kind: 'reel',
          startedAt: String(clock),
          containerId: 'container-1',
        },
      }).value,
    );
    expect(outcome.kind).toBe('uncertain');
    expect(meta.callsTo('POST', igPublish)).toHaveLength(0);
  });
});

describe('Instagram reel recovery, existence and removal', () => {
  const recover = (checkpoint: Checkpoint | null) =>
    recoverInstagramReel(deps(), IG, { caption: 'A caption #reel', checkpoint });

  it('says nothing was published before the publish step', async () => {
    expect(await recover(null)).toEqual({ kind: 'not_published' });
    expect(await recover({ stage: 'creating', startedAt: '1' })).toEqual({ kind: 'not_published' });
  });

  it('carries on checking a container that exists, instead of making another', async () => {
    expect(await recover({ stage: 'container', startedAt: '1', containerId: 'c' })).toMatchObject({
      kind: 'in_progress',
      mayPublish: false,
    });
  });

  it('asks Instagram after the publish step', async () => {
    const checkpoint = {
      stage: 'publishing',
      startedAt: String(clock),
      containerId: 'container-1',
    };
    meta.on('GET', 'container-1', { body: { status_code: 'PUBLISHED' } }).on('GET', igMedia, {
      body: {
        data: [
          { id: 'media-3', caption: 'A caption #reel', timestamp: new Date(clock).toISOString() },
        ],
      },
    });
    expect(await recover(checkpoint)).toMatchObject({
      kind: 'published',
      externalPostId: 'media-3',
    });
    meta.on('GET', 'container-1', { body: { status_code: 'FINISHED' } });
    expect(await recover(checkpoint)).toEqual({ kind: 'not_published' });
    meta.on('GET', 'container-1', { throws: 'network' }).on('GET', igMedia, { throws: 'network' });
    expect((await recover(checkpoint)).kind).toBe('uncertain');
  });

  it('is uncertain about a record it cannot read', async () => {
    expect((await recover({ stage: 'publishing' })).kind).toBe('uncertain');
    expect((await recover({ stage: 'mystery' })).kind).toBe('uncertain');
  });

  it('knows whether a reel still exists', async () => {
    meta.on('GET', 'media-1', { body: { id: 'media-1' } });
    expect(await instagramReelExists(deps(), IG, 'media-1')).toEqual({ kind: 'exists' });
    meta.on('GET', 'media-1', graphError(100, 'Unsupported get request', { subcode: 33 }));
    expect(await instagramReelExists(deps(), IG, 'media-1')).toEqual({ kind: 'gone' });
    meta.on('GET', 'media-1', graphError(190, 'expired', { status: 401 }));
    expect((await instagramReelExists(deps(), IG, 'media-1')).kind).toBe('unknown');
    meta.on('GET', 'media-1', { throws: 'timeout' });
    expect((await instagramReelExists(deps(), IG, 'media-1')).kind).toBe('unknown');
  });

  it('cannot delete a reel, and sends nothing', () => {
    expect(removeInstagramReel()).toEqual({ kind: 'not_supported' });
    expect(meta.calls).toHaveLength(0);
  });
});

// ======================================================================
// Facebook
// ======================================================================

const fbReels = `${FB.pageId}/video_reels`;
const uploadUrl = 'https://rupload.facebook.com/video-upload/video-1';

const status = (parts: {
  video?: string;
  upload?: string;
  processing?: string;
  publishing?: string;
  publish?: string;
  error?: string;
}) => ({
  body: {
    id: 'video-1',
    status: {
      video_status: parts.video ?? 'processing',
      uploading_phase: { status: parts.upload ?? 'complete', bytes_transfered: 10 },
      processing_phase: {
        status: parts.processing ?? 'not_started',
        ...(parts.error === undefined ? {} : { error: { message: parts.error } }),
      },
      publishing_phase: {
        status: parts.publishing ?? 'not_started',
        ...(parts.publish === undefined ? {} : { publish_status: parts.publish }),
      },
    },
  },
});

function fbHappy(): void {
  meta
    .onSequence('POST', fbReels, [
      { body: { video_id: 'video-1', upload_url: uploadUrl } },
      { body: { success: true } },
    ])
    .onSequence('GET', 'video-1', [
      status({ upload: 'complete', video: 'upload_complete' }),
      status({ video: 'processing', processing: 'in_progress', publishing: 'in_progress' }),
      status({
        video: 'ready',
        processing: 'complete',
        publishing: 'complete',
        publish: 'published',
      }),
    ]);
}

const finishCalls = () =>
  meta.callsTo('POST', fbReels).filter((c) => c.params.get('upload_phase') !== 'start');

describe('publishFacebookReel', () => {
  it('starts, has Meta fetch the file, finishes as published, and waits for it', async () => {
    fbHappy();
    meta.on('GET', 'video-1', status({ upload: 'complete' }));
    meta.onSequence('GET', 'video-1', [
      status({ upload: 'complete', video: 'upload_complete' }),
      status({ upload: 'complete', processing: 'in_progress' }),
      status({
        upload: 'complete',
        processing: 'complete',
        publish: 'published',
        publishing: 'complete',
      }),
    ]);
    const req = request();
    const outcome = await publishFacebookReel(deps(), FB, req.value);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: 'video-1',
      permalink: 'https://www.facebook.com/reel/video-1',
    });
    const start = meta.callsTo('POST', fbReels)[0];
    expect(start?.params.get('upload_phase')).toBe('start');
    expect(start?.params.get('access_token')).toBe('page-token');
    expect(rupload.calls).toHaveLength(1);
    expect(rupload.calls[0]?.url).toBe(uploadUrl);
    expect(rupload.calls[0]?.method).toBe('POST');
    expect(rupload.calls[0]?.headers.get('authorization')).toBe('OAuth page-token');
    expect(rupload.calls[0]?.headers.get('file_url')).toBe(VIDEO);
    const finish = finishCalls();
    expect(finish).toHaveLength(1);
    expect(Object.fromEntries(finish[0]?.params ?? [])).toEqual({
      video_id: 'video-1',
      upload_phase: 'finish',
      video_state: 'PUBLISHED',
      description: 'A caption #reel',
      access_token: 'page-token',
    });
    expect(req.stages()).toEqual(['starting', 'started', 'uploaded', 'finishing', 'processing']);
    // "finishing" was saved before the finish call.
    const finishIndex = meta.calls.findIndex((c) => c.params.get('upload_phase') === 'finish');
    const finishing = req.saved.find((entry) => entry.checkpoint['stage'] === 'finishing');
    expect(finishing?.callsBefore).toBeLessThanOrEqual(finishIndex);
    expect(finishing?.checkpoint['videoId']).toBe('video-1');
  });

  it('uses a permalink from Meta when it gives one, and only a Facebook address', async () => {
    fbHappy();
    meta.onSequence('GET', 'video-1', [
      status({ upload: 'complete' }),
      status({ upload: 'complete', publish: 'published' }),
    ]);
    // The first read after publishing asks for the permalink on the same path.
    meta.on('GET', 'video-1', (call) =>
      call.params.get('fields') === 'permalink_url'
        ? { body: { permalink_url: 'https://evil.example.com/x' } }
        : status({ upload: 'complete', publish: 'published' }),
    );
    const outcome = await publishFacebookReel(deps(), FB, request().value);
    expect(outcome).toMatchObject({
      kind: 'published',
      permalink: 'https://www.facebook.com/reel/video-1',
    });
    meta.on('GET', 'video-1', (call) =>
      call.params.get('fields') === 'permalink_url'
        ? { body: { permalink_url: '/reel/555' } }
        : status({ upload: 'complete', publish: 'published' }),
    );
    meta.onSequence('POST', fbReels, [
      { body: { video_id: 'video-1', upload_url: uploadUrl } },
      { body: { success: true } },
    ]);
    const again = await publishFacebookReel(deps(), FB, request().value);
    expect(again).toMatchObject({ permalink: 'https://www.facebook.com/reel/555' });
  });

  it('returns in_progress while Meta is still fetching the video, then carries on without starting again', async () => {
    fbHappy();
    meta.onSequence('GET', 'video-1', [
      status({ upload: 'in_progress', video: 'uploading' }),
      status({ upload: 'in_progress', video: 'uploading' }),
      status({ upload: 'in_progress', video: 'uploading' }),
      status({ upload: 'complete', video: 'upload_complete' }),
      status({ upload: 'complete', publish: 'published' }),
    ]);
    const first = request();
    const outcome = await publishFacebookReel(deps(), FB, first.value);
    expect(outcome).toMatchObject({ kind: 'in_progress', retryAfterMs: 60_000 });
    expect(first.stages()).toEqual(['starting', 'started', 'uploaded']);

    const second = request({ checkpoint: first.saved.at(-1)?.checkpoint ?? null });
    const done = await publishFacebookReel(deps(), FB, second.value);
    expect(done.kind).toBe('published');
    // One start, one upload, one finish in total.
    expect(
      meta.callsTo('POST', fbReels).filter((c) => c.params.get('upload_phase') === 'start'),
    ).toHaveLength(1);
    expect(rupload.calls).toHaveLength(1);
    expect(finishCalls()).toHaveLength(1);
  });

  it('returns in_progress while the reel is processing, and a later call only reads the status', async () => {
    fbHappy();
    meta.onSequence('GET', 'video-1', [
      status({ upload: 'complete' }),
      status({ processing: 'in_progress' }),
      status({ processing: 'in_progress' }),
      status({ processing: 'in_progress' }),
      status({ processing: 'complete', publish: 'published' }),
    ]);
    const first = request();
    const outcome = await publishFacebookReel(deps(), FB, first.value);
    expect(outcome.kind).toBe('in_progress');
    expect(first.saved.at(-1)?.checkpoint['stage']).toBe('processing');
    expect(isResumableReelCheckpoint(first.saved.at(-1)?.checkpoint ?? null)).toBe(true);

    const second = request({ checkpoint: first.saved.at(-1)?.checkpoint ?? null });
    const done = await publishFacebookReel(deps(), FB, second.value);
    expect(done.kind).toBe('published');
    expect(finishCalls()).toHaveLength(1);
    expect(rupload.calls).toHaveLength(1);
  });

  it('keeps waiting, flagged as possibly published, however long the reel has been processing', async () => {
    fbHappy();
    meta.on('GET', 'video-1', status({ processing: 'in_progress' }));
    const outcome = await publishFacebookReel(
      deps(),
      FB,
      request({
        checkpoint: {
          stage: 'processing',
          kind: 'reel',
          videoId: 'video-1',
          startedAt: String(clock - 31 * 60 * 1000),
        },
      }).value,
    );
    expect(outcome).toMatchObject({ kind: 'in_progress', mayPublish: true });
    expect(finishCalls()).toHaveLength(0);
  });

  it('never starts again when it cannot read the status after finishing, however it fails', async () => {
    fbHappy();
    meta.on('GET', 'video-1', { throws: 'network' });
    const outcome = await publishFacebookReel(
      deps(),
      FB,
      request({
        checkpoint: {
          stage: 'finishing',
          kind: 'reel',
          videoId: 'video-1',
          startedAt: String(clock),
        },
      }).value,
    );
    expect(outcome).toMatchObject({ kind: 'in_progress', mayPublish: true });
    expect(meta.callsTo('POST', 'page-1/video_reels')).toHaveLength(0);
  });

  it('rejects a video Meta could not process, with its reason', async () => {
    fbHappy();
    meta.onSequence('GET', 'video-1', [
      status({ upload: 'complete' }),
      status({ video: 'error', processing: 'error', error: 'Unsupported aspect ratio (1363040)' }),
    ]);
    const outcome = await publishFacebookReel(deps(), FB, request().value);
    expect(outcome).toEqual({
      kind: 'rejected',
      message: 'Facebook could not process the video: Unsupported aspect ratio (1363040)',
    });
  });

  it('rejects a video Meta could not fetch, before anything is finished', async () => {
    fbHappy();
    meta.onSequence('GET', 'video-1', [
      status({ upload: 'error', video: 'upload_failed', processing: 'not_started' }),
    ]);
    const outcome = await publishFacebookReel(deps(), FB, request().value);
    expect(outcome.kind).toBe('rejected');
    expect(finishCalls()).toHaveLength(0);
  });

  describe('errors before anything is public are mapped and safe to retry', () => {
    it.each([
      ['an expired token on start', graphError(190, 'expired', { status: 401 }), 'not_connected'],
      ['a missing permission on start', graphError(200, 'no permission'), 'not_connected'],
      ['a rate limit on start', graphError(32, 'limit', { status: 429 }), 'retry'],
      ['a refusal on start', graphError(100, 'bad'), 'rejected'],
      ['a lost connection on start', { throws: 'network' as const }, 'retry'],
    ])('%s', async (_name, reply, kind) => {
      meta.on('POST', fbReels, reply);
      const outcome = await publishFacebookReel(deps(), FB, request().value);
      expect(outcome.kind).toBe(kind);
      expect(rupload.calls).toHaveLength(0);
    });

    it('does not start without a video id', async () => {
      meta.on('POST', fbReels, { body: {} });
      expect((await publishFacebookReel(deps(), FB, request().value)).kind).toBe('retry');
    });

    it.each([
      [
        'an expired token',
        { status: 401, body: { error: { message: 'x' } } },
        'not_connected',
        'token',
      ],
      [
        'no permission',
        { status: 403, body: { error: { message: 'x' } } },
        'not_connected',
        'permission',
      ],
      ['a server error', { status: 500, body: {} }, 'retry', undefined],
      [
        'a temporary upload error',
        { status: 400, body: { debug_info: { retriable: true, message: 'again' } } },
        'retry',
        undefined,
      ],
      [
        'a refused file',
        {
          status: 400,
          body: { debug_info: { retriable: false, type: 'ProcessingFailedError', message: 'bad' } },
        },
        'rejected',
        undefined,
      ],
      ['an unsuccessful answer', { body: { success: false } }, 'rejected', undefined],
      ['a lost connection', { throws: 'network' as const }, 'retry', undefined],
      ['a timeout', { throws: 'timeout' as const }, 'retry', undefined],
    ])('%s while telling Meta where the video is', async (_name, reply, kind, reason) => {
      fbHappy();
      rupload.reply = reply;
      const outcome = await publishFacebookReel(deps(), FB, request().value);
      expect(outcome.kind).toBe(kind);
      if (reason !== undefined && outcome.kind === 'not_connected')
        expect(outcome.reason).toBe(reason);
      expect(finishCalls()).toHaveLength(0);
    });

    it('sends the token only to rupload.facebook.com', async () => {
      meta.on('POST', fbReels, {
        body: { video_id: 'video-1', upload_url: 'https://evil.example.com/steal' },
      });
      const outcome = await publishFacebookReel(deps(), FB, request().value);
      expect(outcome.kind).toBe('retry');
      expect(rupload.calls).toHaveLength(0);
      meta.on('POST', fbReels, {
        body: { video_id: 'video-1', upload_url: 'http://rupload.facebook.com/x' },
      });
      expect((await publishFacebookReel(deps(), FB, request().value)).kind).toBe('retry');
      expect(rupload.calls).toHaveLength(0);
    });
  });

  describe('an unclear finish is settled by the video status and never repeated', () => {
    function finishFails(reply: { throws: 'network' | 'timeout' }): void {
      meta.onSequence('POST', fbReels, [
        { body: { video_id: 'video-1', upload_url: uploadUrl } },
        reply,
      ]);
    }

    it('carries on when the status shows Meta received it', async () => {
      finishFails({ throws: 'timeout' });
      meta.onSequence('GET', 'video-1', [
        status({ upload: 'complete' }),
        status({ upload: 'complete', processing: 'in_progress' }),
        status({ processing: 'complete', publish: 'published' }),
      ]);
      const outcome = await publishFacebookReel(deps(), FB, request().value);
      expect(outcome.kind).toBe('published');
      expect(finishCalls()).toHaveLength(1);
    });

    it('retries (with a new video) when the status shows it did not arrive', async () => {
      finishFails({ throws: 'network' });
      meta.onSequence('GET', 'video-1', [
        status({ upload: 'complete' }),
        status({ upload: 'complete', processing: 'not_started', publishing: 'not_started' }),
      ]);
      const outcome = await publishFacebookReel(deps(), FB, request().value);
      expect(outcome.kind).toBe('retry');
      expect(finishCalls()).toHaveLength(1);
    });

    it('is uncertain when the status cannot be read either', async () => {
      finishFails({ throws: 'network' });
      meta.onSequence('GET', 'video-1', [status({ upload: 'complete' }), { throws: 'network' }]);
      const outcome = await publishFacebookReel(deps(), FB, request().value);
      expect(outcome.kind).toBe('uncertain');
      expect(finishCalls()).toHaveLength(1);
    });

    it('takes a refusal in words as definite', async () => {
      meta.onSequence('POST', fbReels, [
        { body: { video_id: 'video-1', upload_url: uploadUrl } },
        graphError(1363128, 'Unsupported duration', { userMessage: 'Too short' }),
      ]);
      meta.on('GET', 'video-1', status({ upload: 'complete' }));
      const outcome = await publishFacebookReel(deps(), FB, request().value);
      expect(outcome).toMatchObject({
        kind: 'rejected',
        message: 'Facebook refused this video: Too short',
      });
    });

    it('reads the status before doing anything when an earlier call stopped at "finishing"', async () => {
      meta.on('GET', 'video-1', status({ upload: 'complete', processing: 'in_progress' }));
      meta.onSequence('GET', 'video-1', [
        status({ processing: 'in_progress' }),
        status({ processing: 'complete', publish: 'published' }),
      ]);
      const outcome = await publishFacebookReel(
        deps(),
        FB,
        request({
          checkpoint: {
            stage: 'finishing',
            kind: 'reel',
            videoId: 'video-1',
            startedAt: String(clock),
          },
        }).value,
      );
      expect(outcome.kind).toBe('published');
      expect(finishCalls()).toHaveLength(0);
      expect(rupload.calls).toHaveLength(0);
    });

    it('retries when that earlier call never reached Meta', async () => {
      meta.on('GET', 'video-1', status({ upload: 'complete' }));
      const outcome = await publishFacebookReel(
        deps(),
        FB,
        request({
          checkpoint: {
            stage: 'finishing',
            kind: 'reel',
            videoId: 'video-1',
            startedAt: String(clock),
          },
        }).value,
      );
      expect(outcome.kind).toBe('retry');
      expect(finishCalls()).toHaveLength(0);
    });
  });

  it('can use the other spelling of the finish phase', async () => {
    fbHappy();
    await publishFacebookReel(deps({ facebookFinishPhase: 'complete' }), FB, request().value);
    expect(finishCalls()[0]?.params.get('upload_phase')).toBe('complete');
  });
});

describe('Facebook reel recovery, existence and removal', () => {
  const recover = (checkpoint: Checkpoint | null) =>
    recoverFacebookReel(deps(), FB, { checkpoint });

  it('says nothing was published up to the upload', async () => {
    expect(await recover(null)).toEqual({ kind: 'not_published' });
    for (const stage of ['starting', 'started']) {
      expect(await recover({ stage, videoId: 'video-1', startedAt: '1' })).toEqual({
        kind: 'not_published',
      });
    }
    expect(meta.calls).toHaveLength(0);
  });

  it('carries on after the upload instead of starting again', async () => {
    expect(await recover({ stage: 'uploaded', videoId: 'video-1', startedAt: '1' })).toMatchObject({
      kind: 'in_progress',
      mayPublish: false,
    });
  });

  it('reads the status after the finish step', async () => {
    const checkpoint = { stage: 'processing', videoId: 'video-1', startedAt: '1' };
    meta.on('GET', 'video-1', (call) =>
      call.params.get('fields') === 'permalink_url'
        ? { body: {} }
        : status({ processing: 'complete', publish: 'published' }),
    );
    expect(await recover(checkpoint)).toMatchObject({
      kind: 'published',
      externalPostId: 'video-1',
    });
    meta.on('GET', 'video-1', status({ processing: 'in_progress' }));
    expect(await recover(checkpoint)).toMatchObject({ kind: 'in_progress', mayPublish: true });
    meta.on('GET', 'video-1', status({ upload: 'complete' }));
    expect(await recover({ ...checkpoint, stage: 'finishing' })).toEqual({ kind: 'not_published' });
    // A question that cannot be answered after finishing is asked again, never given up on.
    meta.on('GET', 'video-1', { throws: 'network' });
    expect(await recover(checkpoint)).toMatchObject({ kind: 'in_progress', mayPublish: true });
  });

  it('is uncertain about a record it cannot read', async () => {
    expect((await recover({ stage: 'processing' })).kind).toBe('uncertain');
    expect((await recover({ stage: 'odd', videoId: 'v' })).kind).toBe('uncertain');
  });

  it('knows whether a reel still exists', async () => {
    meta.on('GET', 'video-1', { body: { id: 'video-1' } });
    expect(await facebookReelExists(deps(), FB, 'video-1')).toEqual({ kind: 'exists' });
    meta.on('GET', 'video-1', graphError(100, 'Unsupported get request', { subcode: 33 }));
    expect(await facebookReelExists(deps(), FB, 'video-1')).toEqual({ kind: 'gone' });
    meta.on('GET', 'video-1', { throws: 'network' });
    expect((await facebookReelExists(deps(), FB, 'video-1')).kind).toBe('unknown');
  });

  describe('removal', () => {
    it('deletes the reel', async () => {
      meta.on('DELETE', 'video-1', { body: { success: true } });
      expect(await removeFacebookReel(deps(), FB, 'video-1')).toEqual({ kind: 'removed' });
      meta.on('DELETE', 'video-1', { body: { success: false } });
      expect((await removeFacebookReel(deps(), FB, 'video-1')).kind).toBe('failed');
    });

    it('treats a reel that is already gone as done', async () => {
      meta.on('DELETE', 'video-1', graphError(100, 'Unsupported delete request', { subcode: 33 }));
      expect(await removeFacebookReel(deps(), FB, 'video-1')).toEqual({ kind: 'already_gone' });
    });

    it('asks before saying anything when the answer is lost', async () => {
      meta.on('DELETE', 'video-1', { throws: 'timeout' });
      meta.on('GET', 'video-1', graphError(100, 'gone', { subcode: 33 }));
      expect(await removeFacebookReel(deps(), FB, 'video-1')).toEqual({ kind: 'removed' });
      meta.on('GET', 'video-1', { body: { id: 'video-1' } });
      expect((await removeFacebookReel(deps(), FB, 'video-1')).kind).toBe('retry');
    });

    it.each([
      ['an expired token', graphError(190, 'expired', { status: 401 }), 'not_connected'],
      ['a missing permission', graphError(200, 'no permission'), 'not_connected'],
      ['a rate limit', graphError(4, 'limit', { status: 429 }), 'retry'],
      ['a refusal', graphError(100, 'cannot delete'), 'failed'],
    ])('maps %s', async (_name, reply, kind) => {
      meta.on('DELETE', 'video-1', reply);
      expect((await removeFacebookReel(deps(), FB, 'video-1')).kind).toBe(kind);
    });
  });
});

describe('isResumableReelCheckpoint', () => {
  it('is true only for a reel checkpoint that was left by in_progress', () => {
    expect(isResumableReelCheckpoint(null)).toBe(false);
    expect(isResumableReelCheckpoint({ stage: 'container', kind: 'reel' })).toBe(true);
    expect(isResumableReelCheckpoint({ stage: 'processing', kind: 'reel' })).toBe(true);
    expect(isResumableReelCheckpoint({ stage: 'publishing', kind: 'reel' })).toBe(false);
    expect(isResumableReelCheckpoint({ stage: 'container' })).toBe(false);
  });
});
