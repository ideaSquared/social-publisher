import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { TIKTOK_RECONNECT_MESSAGE } from '@sp/contracts';
import type { PostDto, TiktokPostSettings } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createR2VideoStorage } from '../src/media/video-storage.js';
import {
  MAX_PROCESSING_MS,
  publishVariant,
  recoverInterruptedVariants,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import {
  CHUNK_BYTES,
  chunkRange,
  createTiktokProvider,
  planChunks,
} from '../src/publishing/tiktok-provider.js';
import { createTiktokAccess } from '../src/tiktok/access.js';
import { createTiktokClient } from '../src/tiktok/client.js';
import { createdConnection } from '../src/tiktok/connect.js';
import { createMockTiktok } from '../src/tiktok/mock-tiktok.js';
import type { MockTiktok } from '../src/tiktok/mock-tiktok.js';
import { ContentClient } from './content-helpers.js';
import {
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';
import { storeVideo } from './video-helpers.js';

const SECRET = 'test-tiktok-client-secret';
const TIKTOK = { clientKey: 'test-key', clientSecret: SECRET };
// The stand-in TikTok counts token lifetimes from the real clock, so the tests do too.
const NOW = new Date();
const MINUTE = 60_000;
const SETTINGS: TiktokPostSettings = {
  privacyLevel: 'SELF_ONLY',
  allowComment: true,
  allowDuet: false,
  allowStitch: false,
  commercial: { enabled: false, yourBrand: false, brandedContent: false },
  consentGiven: true,
};

const ids = { org: '', ws: '', brand: '', user: '' };
let alice: ContentClient;
let counter = 0;

/** A TikTok account, connected through the real login code against a fresh stand-in TikTok. */
async function connectedAccount(
  mock: MockTiktok,
  code = 'mock-code',
): Promise<{ accountId: string; userSuffix: string }> {
  counter += 1;
  const handle = `tt_acct_${counter}`;
  const created = await alice.post(`/api/v1/brands/${ids.brand}/accounts`, {
    platform: 'tiktok',
    handle,
  });
  const accountId = created.body.account.id as string;
  const userSuffix = `@u${counter}`;
  const result = await inApp((app) => {
    const account = app.db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.id, accountId))
      .get();
    if (account === undefined) throw new Error('no account');
    return createdConnection({
      db: app.db,
      client: createTiktokClient({ fetch: mock.fetch }),
      tiktok: TIKTOK,
      logger: silentLogger,
      now: NOW,
      account,
      userId: ids.user,
      code: `${code}${userSuffix}`,
      redirectUri: 'https://app.test/api/v1/oauth/tiktok/callback',
    });
  });
  expect(result).toBe('connected');
  return { accountId, userSuffix };
}

interface Due {
  readonly variantId: string;
  readonly videoKey: string;
}

async function dueVideo(
  accountId: string,
  caption: string,
  options: { bytes?: Uint8Array; durationMs?: number; settings?: TiktokPostSettings } = {},
): Promise<Due> {
  const bytes = options.bytes ?? new Uint8Array(1_000_000).fill(7);
  const video = await storeVideo(ids.ws, { bytes, durationMs: options.durationMs ?? 20_000 });
  const created = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
    brandId: ids.brand,
    title: 'TikTok',
    videoAssetId: video.id,
    variants: [
      {
        socialAccountId: accountId,
        caption,
        scheduledAt: '2099-05-01T09:00:00.000Z',
        tiktok: options.settings ?? SETTINGS,
      },
    ],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const variantId = (created.body.post as PostDto).variants[0]?.id ?? '';
  await withDb((db) => {
    db.update(schema.publicationVariants)
      .set({ scheduledAt: new Date(NOW.getTime() - MINUTE) })
      .where(eq(schema.publicationVariants.id, variantId))
      .run();
  });
  return { variantId, videoKey: video.storageKey };
}

const rowOf = (variantId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );

/** Runs engine calls with the real provider, access and client against the stand-in TikTok. */
function engine<T>(
  mock: MockTiktok,
  at: Date,
  run: (deps: EngineDeps, db: Database) => Promise<T>,
): Promise<T> {
  return inApp(async (app) => {
    const client = createTiktokClient({ fetch: mock.fetch });
    const access = createTiktokAccess({
      db: app.db,
      client,
      tiktok: () => TIKTOK,
      logger: silentLogger,
      now: () => at,
    });
    const provider = createTiktokProvider({
      db: app.db,
      client,
      access,
      logger: silentLogger,
      videoStorage: createR2VideoStorage(env.MEDIA),
    });
    return run(
      {
        db: app.db,
        providers: new Map([['tiktok', provider]]),
        logger: silentLogger,
        media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
        now: () => at,
      },
      app.db,
    );
  });
}

const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * MINUTE);

beforeAll(async () => {
  ids.org = await createOrganisation('TikTok org');
  const user = await createUser('tt_alice', { organisationId: ids.org, role: 'owner' });
  ids.user = user.id;
  ids.ws = await createWorkspace(ids.org, 'tiktok ws');
  ids.brand = await createBrand(ids.ws, 'TikTok brand');
  alice = new ContentClient().as(user.id);
});

describe('the chunk plan', () => {
  it('sends a small video whole and a large one in chunks that follow TikTok\u2019s rules', () => {
    expect(planChunks(1_000)).toEqual({ chunkSize: 1_000, count: 1 });
    // Under twice the chunk size: one chunk of at most 20 MiB (TikTok allows a single chunk up to 64 MB).
    expect(planChunks(2 * CHUNK_BYTES - 1)).toEqual({ chunkSize: 2 * CHUNK_BYTES - 1, count: 1 });
    for (const size of [2 * CHUNK_BYTES, 25 * 1024 * 1024 + 123, 500 * 1024 * 1024 + 5]) {
      const plan = planChunks(size);
      // "total_chunk_count must equal video_size divided by chunk_size, rounded down".
      expect(plan.count).toBe(Math.floor(size / plan.chunkSize));
      expect(plan.chunkSize).toBeGreaterThanOrEqual(5 * 1024 * 1024);
      expect(plan.chunkSize).toBeLessThanOrEqual(64 * 1024 * 1024);
      expect(plan.count).toBeLessThanOrEqual(1000);
      let next = 0;
      for (let index = 0; index < plan.count; index += 1) {
        const range = chunkRange(size, plan, index);
        expect(range.first).toBe(next);
        next = range.last + 1;
        // Only the last chunk may be longer than the chunk size, and then by less than one chunk.
        expect(range.last - range.first + 1).toBeLessThan(2 * plan.chunkSize);
      }
      expect(next).toBe(size);
    }
  });
});

describe('publishing a video to TikTok', () => {
  it('uploads the video, saves the publish ID before sending it, waits for processing and publishes once', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Happy path #demo');

    const first = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    expect(first.kind).toBe('processing');
    let row = await rowOf(variantId);
    expect(row?.status).toBe('scheduled');
    // The recovery key is kept while TikTok processes the video.
    expect(row?.providerCheckpoint?.['publishId']).toMatch(/^v_pub_file/);
    expect(mock.posts()).toHaveLength(1);
    expect(mock.posts()[0]).toMatchObject({
      title: 'Happy path #demo',
      privacyLevel: 'SELF_ONLY',
      videoSize: 1_000_000,
      chunks: 1,
      received: 1_000_000,
    });

    const second = await engine(mock, at(2), (deps) => publishVariant(deps, variantId));
    expect(second.kind).toBe('published');
    row = await rowOf(variantId);
    expect(row?.status).toBe('published');
    // TikTok's own 64-bit post ID is kept as text, digit for digit.
    expect(row?.externalPostId).toBe('7004000000000000123');
    expect(row?.externalUrl).toMatch(
      /^https:\/\/www\.tiktok\.com\/@mock_u\d+\/video\/7004000000000000123$/,
    );
    expect(mock.initCalls()).toBe(1);

    // Nothing is sent again once it is published.
    const again = await engine(mock, at(5), (deps) => publishVariant(deps, variantId));
    expect(again.kind).toBe('skipped');
    expect(mock.posts()).toHaveLength(1);
  });

  it('sends a large video in several chunks, the last one taking the leftover bytes', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const bytes = new Uint8Array(25 * 1024 * 1024 + 123).fill(3);
    const { variantId } = await dueVideo(accountId, 'Large', { bytes });
    await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    const [post] = mock.posts();
    expect(post?.chunks).toBe(2);
    expect(post?.ranges).toEqual([`0-${CHUNK_BYTES - 1}`, `${CHUNK_BYTES}-${bytes.length - 1}`]);
    expect(post?.received).toBe(bytes.length);
  });

  it('carries on from where TikTok has the upload after an interruption, without a second post', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const bytes = new Uint8Array(35 * 1024 * 1024).fill(5); // three chunks
    const { variantId } = await dueVideo(accountId, 'Interrupted', { bytes });
    // The second chunk fails with a TikTok error after the first was accepted.
    mock.failNextChunk(503, 1);
    const first = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    expect(first.kind).toBe('retry_scheduled');
    let row = await rowOf(variantId);
    expect(row?.providerCheckpoint?.['publishId']).toBeDefined();
    expect(mock.posts()[0]?.ranges).toEqual([`0-${CHUNK_BYTES - 1}`]);

    // Next attempt: TikTok is asked where it is, and only the rest is sent.
    const second = await engine(mock, at(2), (deps) => publishVariant(deps, variantId));
    expect(second.kind).toBe('processing');
    expect(mock.initCalls()).toBe(1);
    expect(mock.posts()).toHaveLength(1);
    expect(mock.posts()[0]?.ranges).toEqual([
      `0-${CHUNK_BYTES - 1}`,
      `${CHUNK_BYTES}-${2 * CHUNK_BYTES - 1}`,
      `${2 * CHUNK_BYTES}-${bytes.length - 1}`,
    ]);
    const third = await engine(mock, at(4), (deps) => publishVariant(deps, variantId));
    expect(third.kind).toBe('published');
    row = await rowOf(variantId);
    expect(row?.status).toBe('published');
    expect(mock.posts()).toHaveLength(1);
  });

  it('settles a restart with the saved publish ID by asking TikTok, never by sending again', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Restarted [tiktok-processing]');
    await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    const publishId = (await rowOf(variantId))?.providerCheckpoint?.['publishId'];
    expect(publishId).toBeDefined();
    // As a restart leaves it: still "publishing", started long ago, checkpoint kept.
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'publishing', publishStartedAt: new Date(NOW.getTime() - 30 * MINUTE) })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    await engine(mock, at(10), (deps) => recoverInterruptedVariants(deps));
    // TikTok said it was still processing, so the variant waits with its checkpoint.
    expect((await rowOf(variantId))?.status).toBe('scheduled');
    expect((await rowOf(variantId))?.providerCheckpoint?.['publishId']).toBe(publishId);
    const waiting = await engine(mock, at(20), (deps) => publishVariant(deps, variantId));
    expect(waiting.kind).toBe('processing');
    const done = await engine(mock, at(30), (deps) => publishVariant(deps, variantId));
    expect(done.kind).toBe('published');
    expect(mock.initCalls()).toBe(1);
    expect(mock.posts()).toHaveLength(1);
  });

  it('publishes at recovery when TikTok says the interrupted post is already live', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Done while down');
    await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'publishing', publishStartedAt: new Date(NOW.getTime() - 30 * MINUTE) })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    await engine(mock, at(10), (deps) => recoverInterruptedVariants(deps));
    expect((await rowOf(variantId))?.status).toBe('published');
    expect(mock.posts()).toHaveLength(1);
    expect(mock.initCalls()).toBe(1);
  });

  it('treats a restart before TikTok made a post as nothing sent, and starts again once', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Before init');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({
          status: 'publishing',
          publishStartedAt: new Date(NOW.getTime() - 30 * MINUTE),
          providerCheckpoint: { stage: 'initialising' },
        })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    await engine(mock, NOW, (deps) => recoverInterruptedVariants(deps));
    const row = await rowOf(variantId);
    expect(row?.status).toBe('scheduled');
    expect(row?.providerCheckpoint).toBeNull();
    await engine(mock, at(3), (deps) => publishVariant(deps, variantId));
    await engine(mock, at(6), (deps) => publishVariant(deps, variantId));
    expect((await rowOf(variantId))?.status).toBe('published');
    expect(mock.posts()).toHaveLength(1);
  });

  it('never sends again when TikTok cannot be asked, and gives up as uncertain', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Stuck [tiktok-stall]');
    let minutes = 0;
    let last = await engine(mock, at(minutes), (deps) => publishVariant(deps, variantId));
    while (last.kind === 'processing' && minutes < MAX_PROCESSING_MS / MINUTE + 10) {
      minutes += 2;
      last = await engine(mock, at(minutes), (deps) => publishVariant(deps, variantId));
    }
    expect(last).toEqual({ kind: 'failed', failureKind: 'uncertain' });
    expect((await rowOf(variantId))?.failureReason).toContain('Check the account');
    expect(mock.initCalls()).toBe(1);
    expect(mock.posts()).toHaveLength(1);
  });

  it('keeps asking when the status call fails, and still posts once', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Status trouble');
    await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    mock.failNextStatus(503);
    const waiting = await engine(mock, at(2), (deps) => publishVariant(deps, variantId));
    expect(waiting.kind).toBe('processing');
    const done = await engine(mock, at(4), (deps) => publishVariant(deps, variantId));
    expect(done.kind).toBe('published');
    expect(mock.posts()).toHaveLength(1);
  });
});

describe('the other upload method', () => {
  it('asks TikTok to pull the video from the public address when it is switched on', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId, videoKey } = await dueVideo(accountId, 'Pull it');
    const bodies: unknown[] = [];
    const recording = {
      ...mock,
      fetch: (url: string, init?: RequestInit) => {
        if (url.endsWith('/video/init/') && typeof init?.body === 'string') {
          bodies.push(JSON.parse(init.body));
        }
        return mock.fetch(url, init);
      },
    };
    const result = await inApp(async (app) => {
      const client = createTiktokClient({ fetch: recording.fetch });
      const access = createTiktokAccess({
        db: app.db,
        client,
        tiktok: () => TIKTOK,
        logger: silentLogger,
        now: () => NOW,
      });
      const provider = createTiktokProvider({
        db: app.db,
        client,
        access,
        logger: silentLogger,
        videoStorage: createR2VideoStorage(env.MEDIA),
        uploadMethod: 'PULL_FROM_URL',
      });
      return publishVariant(
        {
          db: app.db,
          providers: new Map([['tiktok', provider]]),
          logger: silentLogger,
          media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
          now: () => NOW,
        },
        variantId,
      );
    });
    expect(bodies).toHaveLength(1);
    expect((bodies[0] as { source_info: unknown }).source_info).toEqual({
      source: 'PULL_FROM_URL',
      video_url: `https://media.test/${videoKey}`,
    });
    // The stand-in only knows the upload method, and refuses, which is reported in words.
    expect(result).toEqual({ kind: 'failed', failureKind: 'rejected' });
    expect((await rowOf(variantId))?.failureReason).toContain('TikTok refused the post details');
  });
});

describe('each way TikTok can refuse', () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly caption: string;
    readonly kind: 'failed' | 'retry_scheduled';
    readonly failure?: string;
    readonly message: RegExp;
  }> = [
    {
      name: 'the daily posting cap',
      caption: 'x [tiktok-init:spam_risk_too_many_posts]',
      kind: 'failed',
      failure: 'rejected',
      message: /about 15/,
    },
    {
      name: 'an unaudited app posting to a public account',
      caption: 'x [tiktok-init:unaudited_client_can_only_post_to_private_accounts]',
      kind: 'failed',
      failure: 'rejected',
      message: /has not yet audited this app/,
    },
    {
      name: 'a visibility TikTok does not offer',
      caption: 'x [tiktok-init:privacy_level_option_mismatch]',
      kind: 'failed',
      failure: 'rejected',
      message: /does not offer the chosen visibility/,
    },
    {
      name: 'an unverified address',
      caption: 'x [tiktok-init:url_ownership_unverified]',
      kind: 'failed',
      failure: 'rejected',
      message: /not verified ownership/,
    },
    {
      name: 'a banned account',
      caption: 'x [tiktok-init:spam_risk_user_banned_from_posting]',
      kind: 'failed',
      failure: 'rejected',
      message: /banned/,
    },
    {
      name: 'a rate limit',
      caption: 'x [tiktok-init:rate_limit_exceeded]',
      kind: 'retry_scheduled',
      message: /too fast/,
    },
    {
      name: 'a video TikTok cannot read',
      caption: 'x [tiktok-fail:file_format_check_failed]',
      kind: 'failed',
      failure: 'rejected',
      message: /could not read the video/,
    },
    {
      name: 'a post TikTok flags as risky',
      caption: 'x [tiktok-fail:spam_risk]',
      kind: 'failed',
      failure: 'rejected',
      message: /flagged this post as risky/,
    },
    {
      name: 'an internal TikTok failure',
      caption: 'x [tiktok-fail:internal]',
      kind: 'retry_scheduled',
      message: /temporary problem/,
    },
    {
      name: 'the person removing the app\u2019s access during the upload',
      caption: 'x [tiktok-fail:auth_removed]',
      kind: 'failed',
      failure: 'not_connected',
      message: /removed this app/,
    },
  ];
  for (const item of cases) {
    it(`says what happened for ${item.name}`, async () => {
      const mock = createMockTiktok();
      const { accountId } = await connectedAccount(mock);
      const { variantId } = await dueVideo(accountId, item.caption);
      let result = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
      if (result.kind === 'processing') {
        result = await engine(mock, at(2), (deps) => publishVariant(deps, variantId));
      }
      expect(result.kind).toBe(item.kind);
      const row = await rowOf(variantId);
      if (item.kind === 'failed') {
        expect(row?.failureKind).toBe(item.failure);
        expect(row?.failureReason).toMatch(item.message);
      } else {
        expect(row?.failureReason).toMatch(item.message);
      }
      // Nothing is public after any of these.
      expect(row?.externalPostId).toBeNull();
    });
  }

  it('refuses a video longer than the account may post, before anything is sent', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock, 'mock-code+maxdur30');
    // Saving already says so, from what TikTok said when the account was connected.
    const video = await storeVideo(ids.ws, { durationMs: 40_000 });
    const refused = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      brandId: ids.brand,
      title: 'Long',
      videoAssetId: video.id,
      variants: [
        {
          socialAccountId: accountId,
          caption: 'Long',
          scheduledAt: '2099-05-01T09:00:00.000Z',
          tiktok: SETTINGS,
        },
      ],
    });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain(
      'This TikTok account can post videos up to 30 seconds',
    );
    // And the provider checks again when it is sent, in case the account's limit changed.
    const { variantId } = await dueVideo(accountId, 'Fits when saved', { durationMs: 20_000 });
    await withDb((db) => {
      db.update(schema.mediaAssets)
        .set({ durationMs: 40_000 })
        .where(eq(schema.mediaAssets.kind, 'video'))
        .run();
    });
    const result = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    expect(result).toEqual({ kind: 'failed', failureKind: 'rejected' });
    expect((await rowOf(variantId))?.failureReason).toContain('up to 30 seconds');
    expect(mock.initCalls()).toBe(0);
  });

  it('refuses a visibility the account does not offer, and never chooses one for the person', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const video = await storeVideo(ids.ws);
    const refused = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      brandId: ids.brand,
      title: 'Public',
      videoAssetId: video.id,
      variants: [
        {
          socialAccountId: accountId,
          caption: 'Public',
          scheduledAt: '2099-05-01T09:00:00.000Z',
          tiktok: { ...SETTINGS, privacyLevel: 'PUBLIC_TO_EVERYONE' },
        },
      ],
    });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('does not offer');
  });
});

describe('the login, refreshed before use', () => {
  it('refreshes an access token that is about to expire, stores the new refresh token, and posts', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock, 'mock-code+shorttoken');
    const before = await withDb((db) =>
      db
        .select()
        .from(schema.tiktokConnections)
        .where(eq(schema.tiktokConnections.socialAccountId, accountId))
        .get(),
    );
    const { variantId } = await dueVideo(accountId, 'Refresh me');
    await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    expect(mock.refreshCalls()).toBeGreaterThanOrEqual(1);
    const after = await withDb((db) =>
      db
        .select()
        .from(schema.tiktokConnections)
        .where(eq(schema.tiktokConnections.socialAccountId, accountId))
        .get(),
    );
    expect(after?.refreshTokenCiphertext).not.toBe(before?.refreshTokenCiphertext);
    expect(after?.accessTokenCiphertext).not.toBe(before?.accessTokenCiphertext);
    expect(mock.posts()).toHaveLength(1);
  });

  it('refreshes once and carries on when TikTok says the token is invalid', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Revoked early');
    mock.invalidateAccessTokens();
    const result = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    expect(result.kind).toBe('processing');
    expect(mock.refreshCalls()).toBe(1);
  });

  it('refreshes once when two calls need it at the same time', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock, 'mock-code+shorttoken');
    await inApp(async (app) => {
      const access = createTiktokAccess({
        db: app.db,
        client: createTiktokClient({ fetch: mock.fetch }),
        tiktok: () => TIKTOK,
        logger: silentLogger,
        now: () => NOW,
      });
      const call = (token: string) => createTiktokClient({ fetch: mock.fetch }).creatorInfo(token);
      const [a, b] = await Promise.all([
        access.withToken(accountId, call),
        access.withToken(accountId, call),
      ]);
      expect(a.kind).toBe('reply');
      expect(b.kind).toBe('reply');
    });
    expect(mock.refreshCalls()).toBe(1);
  });

  it('marks the account as needing to be connected again when TikTok refuses the refresh, and sends nothing', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock, 'mock-code+shorttoken+refreshfails');
    const { variantId } = await dueVideo(accountId, 'Cannot refresh');
    const result = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
    expect(result).toEqual({ kind: 'failed', failureKind: 'not_connected' });
    expect((await rowOf(variantId))?.failureReason).toBe(TIKTOK_RECONNECT_MESSAGE);
    const account = await withDb((db) =>
      db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, accountId)).get(),
    );
    expect(account?.connectionStatus).toBe('needs_attention');
    const connection = await withDb((db) =>
      db
        .select()
        .from(schema.tiktokConnections)
        .where(eq(schema.tiktokConnections.socialAccountId, accountId))
        .get(),
    );
    expect(connection?.status).toBe('needs_attention');
    expect(connection?.statusMessage).toBe(TIKTOK_RECONNECT_MESSAGE);
    expect(mock.initCalls()).toBe(0);
  });

  it('reports a temporary refresh failure as a retry, leaving the login alone', async () => {
    const mock = createMockTiktok();
    const { accountId } = await connectedAccount(mock, 'mock-code+shorttoken');
    const { variantId } = await dueVideo(accountId, 'Network trouble');
    const result = await inApp(async (app) => {
      const client = createTiktokClient({
        fetch: (url, init) =>
          url.includes('/oauth/') ? Promise.reject(new Error('offline')) : mock.fetch(url, init),
      });
      const access = createTiktokAccess({
        db: app.db,
        client,
        tiktok: () => TIKTOK,
        logger: silentLogger,
        now: () => NOW,
      });
      return access.withToken(accountId, () => Promise.resolve({ ok: true as const, data: null }));
    });
    expect(result.kind).toBe('retry');
    expect((await rowOf(variantId))?.status).toBe('scheduled');
    const connection = await withDb((db) =>
      db
        .select()
        .from(schema.tiktokConnections)
        .where(eq(schema.tiktokConnections.socialAccountId, accountId))
        .get(),
    );
    expect(connection?.status).toBe('connected');
  });
});
