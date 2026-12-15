import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import { createFacebookProvider } from '../src/publishing/facebook-provider.js';
import { createInstagramProvider } from '../src/publishing/instagram-provider.js';
import type {
  Checkpoint,
  PublishOutcome,
  PublishVideo,
  RecoveryOutcome,
  SocialProvider,
} from '../src/publishing/provider.js';
import { FakeMeta, FakeRupload, graphError } from './fake-meta.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';

const SECRET = 'reel-provider-secret-not-real';
const LOGIN_TOKEN = 'LOGIN-TOKEN-REEL';
const PAGE_TOKEN = 'PAGE-TOKEN-REEL';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const CAPTION = 'A reel caption #reel';

let organisationId: string;
let workspaceId: string;
let brandId: string;
let meta: FakeMeta;
let rupload: FakeRupload;
let counter = 0;

beforeAll(async () => {
  organisationId = await createOrganisation('Reel Org');
  workspaceId = await createWorkspace(organisationId, 'Reel Workspace');
  brandId = await createBrand(workspaceId, 'Reel Brand');
});

beforeEach(() => {
  meta = new FakeMeta();
  rupload = new FakeRupload();
});

async function makeAccount(platform: 'instagram' | 'facebook') {
  counter += 1;
  const connectionId = crypto.randomUUID();
  const ciphertext = await encryptToken(LOGIN_TOKEN, SECRET, connectionId);
  const handle = platform === 'instagram' ? `reel_ig_${counter}` : `Reel Page ${counter}`;
  const platformAccountId = `${platform === 'instagram' ? '1784' : '2090'}00000${counter}`;
  const accountId = await withDb((db) => {
    db.insert(schema.metaConnections)
      .values({
        id: connectionId,
        organisationId,
        tokenCiphertext: ciphertext,
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      })
      .run();
    return db
      .insert(schema.socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform,
        handle,
        connectionStatus: 'connected',
        platformAccountId,
        metaConnectionId: connectionId,
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
  });
  return { accountId, handle, platformAccountId, connectionId };
}

type Account = Awaited<ReturnType<typeof makeAccount>>;

const VIDEO: PublishVideo = {
  id: 'video-asset',
  url: 'https://app.test/media/ws/clip.mp4',
  publiclyReachable: true,
  storageKey: 'ws/clip.mp4',
  filename: 'clip.mp4',
  mimeType: 'video/mp4',
  fileSize: 5_000_000,
  width: 1080,
  height: 1920,
  durationMs: 20_000,
  cover: {
    id: 'cover-asset',
    url: 'https://app.test/media/ws/cover.jpg',
    publiclyReachable: true,
    width: 1080,
    height: 1920,
  },
};

function instagram(db: Database): SocialProvider {
  return createInstagramProvider({
    db,
    appSecret: SECRET,
    graph: createGraphClient({ fetch: meta.fetch }),
    logger: silentLogger,
    now: () => NOW,
    sleep: () => Promise.resolve(),
    maxPolls: 2,
    reelRetryAfterMs: 60_000,
  });
}

function facebook(db: Database): SocialProvider {
  return createFacebookProvider({
    db,
    appSecret: SECRET,
    graph: createGraphClient({ fetch: meta.fetch }),
    fetch: rupload.fetch,
    logger: silentLogger,
    now: () => NOW,
    sleep: () => Promise.resolve(),
    maxPolls: 2,
    pollIntervalMs: 1,
    reelRetryAfterMs: 60_000,
  });
}

interface Run {
  readonly outcome: PublishOutcome;
  readonly checkpoints: Checkpoint[];
}

function publishVia(
  build: (db: Database) => SocialProvider,
  platform: 'instagram' | 'facebook',
  account: Account,
  options: { checkpoint?: Checkpoint | null; video?: PublishVideo } = {},
): Promise<Run> {
  const checkpoints: Checkpoint[] = [];
  return withDb(async (db) => {
    const outcome = await build(db).publish({
      variantId: 'variant-reel',
      account: {
        id: account.accountId,
        platform,
        handle: account.handle,
        connectionStatus: 'connected',
      },
      caption: CAPTION,
      image: null,
      images: [],
      video: options.video ?? VIDEO,
      checkpoint: options.checkpoint ?? null,
      saveCheckpoint: (checkpoint) => {
        checkpoints.push({ ...checkpoint });
        return Promise.resolve();
      },
    });
    return { outcome, checkpoints };
  });
}

const referenceOf = (platform: 'instagram' | 'facebook', account: Account, id: string) => ({
  variantId: 'variant-reel',
  account: {
    id: account.accountId,
    platform,
    handle: account.handle,
    connectionStatus: 'connected' as const,
  },
  externalPostId: id,
  checkpoint: { stage: 'processing', kind: 'reel' },
});

// ======================================================================
// Instagram
// ======================================================================

function igReel(account: Account, statuses: readonly string[] = ['FINISHED']): void {
  const ig = account.platformAccountId;
  meta
    .on('GET', `${ig}/content_publishing_limit`, {
      body: { data: [{ quota_usage: 1, config: { quota_total: 100 } }] },
    })
    .on('POST', `${ig}/media`, { body: { id: 'container-1' } })
    .onSequence(
      'GET',
      'container-1',
      statuses.map((status_code) => ({ body: { status_code } })),
    )
    .on('POST', `${ig}/media_publish`, { body: { id: 'media-9' } })
    .on('GET', 'media-9', { body: { permalink: 'https://www.instagram.com/reel/abc/' } });
}

describe('the Instagram provider sending a video', () => {
  it('sends a reel from the public video and cover addresses, and reports it published', async () => {
    const account = await makeAccount('instagram');
    igReel(account);
    const { outcome, checkpoints } = await publishVia(instagram, 'instagram', account);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: 'media-9',
      permalink: 'https://www.instagram.com/reel/abc/',
    });
    const create = meta.callsTo('POST', `${account.platformAccountId}/media`)[0];
    expect(create?.params.get('media_type')).toBe('REELS');
    expect(create?.params.get('video_url')).toBe(VIDEO.url);
    expect(create?.params.get('cover_url')).toBe(VIDEO.cover?.url);
    expect(create?.params.get('caption')).toBe(CAPTION);
    expect(checkpoints.map((c) => c['stage'])).toEqual(['creating', 'container', 'publishing']);
    expect(checkpoints.every((c) => c['kind'] === 'reel')).toBe(true);
  });

  it('answers in_progress, keeping the container, and a later call publishes without making another', async () => {
    const account = await makeAccount('instagram');
    igReel(account, ['IN_PROGRESS', 'IN_PROGRESS', 'FINISHED']);
    const first = await publishVia(instagram, 'instagram', account);
    expect(first.outcome).toEqual({
      kind: 'in_progress',
      message: 'Instagram is still processing the video.',
      retryAfterMs: 60_000,
      mayPublish: false,
    });
    expect(meta.callsTo('POST', `${account.platformAccountId}/media_publish`)).toHaveLength(0);
    const saved = first.checkpoints.at(-1) ?? null;
    expect(saved).toMatchObject({ stage: 'container', containerId: 'container-1' });

    const second = await publishVia(instagram, 'instagram', account, { checkpoint: saved });
    expect(second.outcome.kind).toBe('published');
    expect(meta.callsTo('POST', `${account.platformAccountId}/media`)).toHaveLength(1);
    expect(meta.callsTo('POST', `${account.platformAccountId}/media_publish`)).toHaveLength(1);
  });

  it('sends no cover address when the video has none, and refuses an address Instagram cannot reach', async () => {
    const account = await makeAccount('instagram');
    igReel(account);
    await publishVia(instagram, 'instagram', account, { video: { ...VIDEO, cover: null } });
    const create = meta.callsTo('POST', `${account.platformAccountId}/media`)[0];
    expect(create?.params.has('cover_url')).toBe(false);

    const refused = await publishVia(instagram, 'instagram', account, {
      video: { ...VIDEO, publiclyReachable: false },
    });
    expect(refused.outcome).toMatchObject({ kind: 'rejected' });
    expect(JSON.stringify(refused.outcome)).toContain('PUBLIC_ORIGIN');
  });

  it('marks the connection as needing attention when Instagram says the login is bad', async () => {
    const account = await makeAccount('instagram');
    meta
      .on('GET', `${account.platformAccountId}/content_publishing_limit`, {
        body: { data: [{ quota_usage: 1, config: { quota_total: 100 } }] },
      })
      .on(
        'POST',
        `${account.platformAccountId}/media`,
        graphError(190, 'Invalid OAuth access token.', { status: 401 }),
      );
    const { outcome } = await publishVia(instagram, 'instagram', account);
    expect(outcome.kind).toBe('not_connected');
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.metaConnections)
        .where(eq(schema.metaConnections.id, account.connectionId))
        .get(),
    );
    expect(row?.status).not.toBe('connected');
  });

  it('maps a refusal of the video to a rejection and a temporary error to a retry', async () => {
    const account = await makeAccount('instagram');
    const ig = account.platformAccountId;
    meta
      .on('GET', `${ig}/content_publishing_limit`, {
        body: { data: [{ quota_usage: 1, config: { quota_total: 100 } }] },
      })
      .on('POST', `${ig}/media`, graphError(100, 'Invalid parameter', { status: 400 }));
    expect((await publishVia(instagram, 'instagram', account)).outcome.kind).toBe('rejected');
    meta.on(
      'POST',
      `${ig}/media`,
      graphError(2, 'Service temporarily unavailable', {
        status: 500,
        transient: true,
      }),
    );
    expect((await publishVia(instagram, 'instagram', account)).outcome.kind).toBe('retry');
  });

  it('never publishes again after an interruption at the publish step, and asks Instagram instead', async () => {
    const account = await makeAccount('instagram');
    const ig = account.platformAccountId;
    meta.on('GET', 'container-1', { body: { status_code: 'PUBLISHED' } }).on('GET', `${ig}/media`, {
      body: {
        data: [
          {
            id: 'media-77',
            caption: CAPTION,
            permalink: 'https://www.instagram.com/reel/xyz/',
            timestamp: new Date(NOW.getTime() + 1000).toISOString(),
          },
        ],
      },
    });
    const checkpoint = {
      stage: 'publishing',
      kind: 'reel',
      containerId: 'container-1',
      startedAt: String(NOW.getTime()),
    };
    const recovered: RecoveryOutcome = await withDb((db) =>
      instagram(db).recover({
        variantId: 'variant-reel',
        account: {
          id: account.accountId,
          platform: 'instagram',
          handle: account.handle,
          connectionStatus: 'connected',
        },
        caption: CAPTION,
        image: null,
        images: [],
        video: VIDEO,
        checkpoint,
      }),
    );
    expect(recovered).toMatchObject({ kind: 'published', externalPostId: 'media-77' });
    expect(meta.callsTo('POST', `${ig}/media_publish`)).toHaveLength(0);
  });

  it('recovers an interruption while processing as still processing, and one before the container as not published', async () => {
    const account = await makeAccount('instagram');
    const base = {
      variantId: 'variant-reel',
      account: {
        id: account.accountId,
        platform: 'instagram' as const,
        handle: account.handle,
        connectionStatus: 'connected' as const,
      },
      caption: CAPTION,
      image: null,
      images: [],
      video: VIDEO,
    };
    const recover = (checkpoint: Checkpoint | null) =>
      withDb((db) => instagram(db).recover({ ...base, checkpoint }));
    expect(await recover({ stage: 'creating', kind: 'reel', startedAt: '1' })).toEqual({
      kind: 'not_published',
    });
    expect(
      await recover({ stage: 'container', kind: 'reel', startedAt: '1', containerId: 'c' }),
    ).toMatchObject({ kind: 'in_progress', mayPublish: false });
  });

  it('checks that a published reel still exists, and has no way to delete it', async () => {
    const account = await makeAccount('instagram');
    meta.on('GET', 'media-9', { body: { id: 'media-9' } });
    const provider = await withDb((db) => instagram(db));
    expect(provider.remove).toBeUndefined();
    const exists = await withDb((db) =>
      instagram(db).exists?.(referenceOf('instagram', account, 'media-9')),
    );
    expect(exists).toEqual({ kind: 'exists' });
    meta.on('GET', 'media-9', graphError(100, 'Unsupported get request', { subcode: 33 }));
    const gone = await withDb((db) =>
      instagram(db).exists?.(referenceOf('instagram', account, 'media-9')),
    );
    expect(gone).toEqual({ kind: 'gone' });
  });
});

// ======================================================================
// Facebook
// ======================================================================

const status = (parts: {
  video?: string;
  upload?: string;
  processing?: string;
  publishing?: string;
  publish?: string;
}) => ({
  body: {
    id: 'video-1',
    status: {
      video_status: parts.video ?? 'processing',
      uploading_phase: { status: parts.upload ?? 'complete' },
      processing_phase: { status: parts.processing ?? 'not_started' },
      publishing_phase: {
        status: parts.publishing ?? 'not_started',
        ...(parts.publish === undefined ? {} : { publish_status: parts.publish }),
      },
    },
  },
});

function fbReel(account: Account, statuses: ReturnType<typeof status>[]): void {
  meta
    .on('GET', account.platformAccountId, { body: { access_token: PAGE_TOKEN, id: 'page' } })
    .onSequence('POST', `${account.platformAccountId}/video_reels`, [
      {
        body: {
          video_id: 'video-1',
          upload_url: 'https://rupload.facebook.com/video-upload/video-1',
        },
      },
      { body: { success: true } },
    ])
    .onSequence('GET', 'video-1', statuses);
}

const published = status({
  upload: 'complete',
  processing: 'complete',
  publishing: 'complete',
  publish: 'published',
  video: 'ready',
});

describe('the Facebook provider sending a video', () => {
  it('sends a Page reel from the public video address, with the Page token', async () => {
    const account = await makeAccount('facebook');
    fbReel(account, [status({ video: 'upload_complete' }), published]);
    const { outcome, checkpoints } = await publishVia(facebook, 'facebook', account);
    expect(outcome).toMatchObject({ kind: 'published', externalPostId: 'video-1' });
    expect(rupload.calls).toHaveLength(1);
    expect(rupload.calls[0]?.headers.get('file_url')).toBe(VIDEO.url);
    expect(rupload.calls[0]?.headers.get('Authorization')).toBe(`OAuth ${PAGE_TOKEN}`);
    const finish = meta
      .callsTo('POST', `${account.platformAccountId}/video_reels`)
      .find((call) => call.params.get('upload_phase') === 'finish');
    expect(finish?.params.get('description')).toBe(CAPTION);
    expect(finish?.params.get('video_state')).toBe('PUBLISHED');
    expect(checkpoints.every((c) => c['kind'] === 'reel')).toBe(true);
    expect(checkpoints.map((c) => c['stage'])).toContain('finishing');
  });

  it('answers in_progress while the reel is processing, and a later call only reads the status', async () => {
    const account = await makeAccount('facebook');
    fbReel(account, [
      status({ video: 'upload_complete' }),
      status({ processing: 'in_progress' }),
      status({ processing: 'in_progress' }),
      status({ processing: 'in_progress' }),
      published,
    ]);
    const first = await publishVia(facebook, 'facebook', account);
    expect(first.outcome).toMatchObject({ kind: 'in_progress', mayPublish: true });
    const second = await publishVia(facebook, 'facebook', account, {
      checkpoint: first.checkpoints.at(-1) ?? null,
    });
    expect(second.outcome.kind).toBe('published');
    const reels = meta.callsTo('POST', `${account.platformAccountId}/video_reels`);
    expect(reels.filter((call) => call.params.get('upload_phase') === 'start')).toHaveLength(1);
    expect(reels.filter((call) => call.params.get('upload_phase') === 'finish')).toHaveLength(1);
    expect(rupload.calls).toHaveLength(1);
  });

  it('maps a missing permission to a failure that marks only this account', async () => {
    const account = await makeAccount('facebook');
    meta
      .on('GET', account.platformAccountId, { body: { access_token: PAGE_TOKEN, id: 'page' } })
      .on(
        'POST',
        `${account.platformAccountId}/video_reels`,
        graphError(200, 'Requires pages_manage_posts permission', { status: 403 }),
      );
    const { outcome } = await publishVia(facebook, 'facebook', account);
    expect(outcome.kind).toBe('not_connected');
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.socialAccounts)
        .where(eq(schema.socialAccounts.id, account.accountId))
        .get(),
    );
    expect(row?.connectionStatus).toBe('needs_attention');
  });

  it('maps Meta refusing the video to a rejection with its reason', async () => {
    const account = await makeAccount('facebook');
    meta
      .on('GET', account.platformAccountId, { body: { access_token: PAGE_TOKEN, id: 'page' } })
      .onSequence('POST', `${account.platformAccountId}/video_reels`, [
        {
          body: {
            video_id: 'video-1',
            upload_url: 'https://rupload.facebook.com/video-upload/video-1',
          },
        },
      ])
      .on('GET', 'video-1', {
        body: {
          status: {
            video_status: 'error',
            uploading_phase: {
              status: 'error',
              error: { message: 'Unsupported aspect ratio (1363040)' },
            },
          },
        },
      });
    const { outcome } = await publishVia(facebook, 'facebook', account);
    expect(outcome).toMatchObject({ kind: 'rejected' });
    expect(JSON.stringify(outcome)).toContain('1363040');
  });

  it('recovers an interrupted attempt by reading the video status, never by sending again', async () => {
    const account = await makeAccount('facebook');
    meta
      .on('GET', account.platformAccountId, { body: { access_token: PAGE_TOKEN, id: 'page' } })
      .on('GET', 'video-1', (call) =>
        call.params.get('fields') === 'permalink_url' ? { body: {} } : published,
      );
    const recovered = await withDb((db) =>
      facebook(db).recover({
        variantId: 'variant-reel',
        account: {
          id: account.accountId,
          platform: 'facebook',
          handle: account.handle,
          connectionStatus: 'connected',
        },
        caption: CAPTION,
        image: null,
        images: [],
        video: VIDEO,
        checkpoint: { stage: 'finishing', kind: 'reel', videoId: 'video-1', startedAt: '1' },
      }),
    );
    expect(recovered).toMatchObject({ kind: 'published', externalPostId: 'video-1' });
    expect(meta.callsTo('POST', `${account.platformAccountId}/video_reels`)).toHaveLength(0);
    expect(rupload.calls).toHaveLength(0);
  });

  it('checks and deletes a reel through the video, not the feed post', async () => {
    const account = await makeAccount('facebook');
    meta
      .on('GET', account.platformAccountId, { body: { access_token: PAGE_TOKEN, id: 'page' } })
      .on('GET', 'video-1', { body: { id: 'video-1' } })
      .on('DELETE', 'video-1', { body: { success: true } });
    const reference = referenceOf('facebook', account, 'video-1');
    const exists = await withDb((db) => facebook(db).exists?.(reference));
    expect(exists).toEqual({ kind: 'exists' });
    const removed = await withDb((db) => facebook(db).remove?.(reference));
    expect(removed).toEqual({ kind: 'removed' });
    expect(meta.callsTo('DELETE', 'video-1')).toHaveLength(1);
    meta.on('DELETE', 'video-1', graphError(100, 'Unsupported delete request', { subcode: 33 }));
    expect(await withDb((db) => facebook(db).remove?.(reference))).toEqual({
      kind: 'already_gone',
    });
  });
});
