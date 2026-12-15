import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { YOUTUBE_AUDIT_FORM_URL } from '@sp/contracts';
import type { PostDto, YoutubePostSettings } from '@sp/contracts';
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
  MAX_CHUNKS_PER_RUN,
  chunkAt,
  chunkCount,
  createYoutubeProvider,
} from '../src/publishing/youtube-provider.js';
import type { PostReference } from '../src/publishing/provider.js';
import { createYoutubeAccess } from '../src/youtube/access.js';
import { createYoutubeClient } from '../src/youtube/client.js';
import { createdConnection } from '../src/youtube/connect.js';
import { createMockYoutube } from '../src/youtube/mock-youtube.js';
import type { MockYoutube } from '../src/youtube/mock-youtube.js';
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

const SECRET = 'test-youtube-client-secret';
const YOUTUBE = { clientId: 'test-client-id', clientSecret: SECRET };
const NOW = new Date();
const MINUTE = 60_000;
const SETTINGS: YoutubePostSettings = {
  title: 'Wellyboot trailer',
  visibility: 'public',
  madeForKids: false,
  categoryId: '20',
  tags: ['games', 'trailer'],
  notifySubscribers: true,
};

const ids = { org: '', ws: '', brand: '', user: '' };
let alice: ContentClient;
let counter = 0;

async function connectedAccount(
  mock: MockYoutube,
  code = 'mock-code',
): Promise<{ accountId: string }> {
  counter += 1;
  const handle = `yt_acct_${counter}`;
  const created = await alice.post(`/api/v1/brands/${ids.brand}/accounts`, {
    platform: 'youtube',
    handle,
  });
  const accountId = created.body.account.id as string;
  const result = await inApp((app) => {
    const account = app.db
      .select()
      .from(schema.socialAccounts)
      .where(eq(schema.socialAccounts.id, accountId))
      .get();
    if (account === undefined) throw new Error('no account');
    return createdConnection({
      db: app.db,
      client: createYoutubeClient({ fetch: mock.fetch }),
      youtube: YOUTUBE,
      logger: silentLogger,
      now: NOW,
      account,
      userId: ids.user,
      code: `${code}@u${counter}`,
      redirectUri: 'https://app.test/api/v1/oauth/youtube/callback',
    });
  });
  expect(result).toBe('connected');
  return { accountId };
}

async function dueVideo(
  accountId: string,
  caption: string,
  options: { bytes?: Uint8Array; settings?: YoutubePostSettings } = {},
): Promise<{ variantId: string }> {
  const bytes = options.bytes ?? new Uint8Array(1_000_000).fill(7);
  const video = await storeVideo(ids.ws, { bytes, durationMs: 20_000 });
  const created = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
    brandId: ids.brand,
    title: 'YouTube',
    videoAssetId: video.id,
    variants: [
      {
        socialAccountId: accountId,
        caption,
        scheduledAt: '2099-05-01T09:00:00.000Z',
        youtube: options.settings ?? SETTINGS,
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
  return { variantId };
}

const rowOf = (variantId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );

function engine<T>(
  mock: MockYoutube,
  at: Date,
  run: (deps: EngineDeps, db: Database) => Promise<T>,
  options: { maxChunksPerRun?: number } = {},
): Promise<T> {
  return inApp(async (app) => {
    const client = createYoutubeClient({ fetch: mock.fetch });
    const access = createYoutubeAccess({
      db: app.db,
      client,
      youtube: () => YOUTUBE,
      logger: silentLogger,
      now: () => at,
    });
    const provider = createYoutubeProvider({
      db: app.db,
      client,
      access,
      logger: silentLogger,
      videoStorage: createR2VideoStorage(env.MEDIA),
      ...options,
    });
    return run(
      {
        db: app.db,
        providers: new Map([['youtube', provider]]),
        logger: silentLogger,
        media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
        now: () => at,
      },
      app.db,
    );
  });
}

const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * MINUTE);
const run = (mock: MockYoutube, minutes: number, variantId: string, options = {}) =>
  engine(mock, at(minutes), (deps) => publishVariant(deps, variantId), options);

beforeAll(async () => {
  ids.org = await createOrganisation('YouTube org');
  const user = await createUser('yt_alice', { organisationId: ids.org, role: 'owner' });
  ids.user = user.id;
  ids.ws = await createWorkspace(ids.org, 'youtube ws');
  ids.brand = await createBrand(ids.ws, 'YouTube brand');
  alice = new ContentClient().as(user.id);
});

describe('the chunk plan', () => {
  it('uses chunks that are a multiple of 256 KiB and puts the rest in the last one', () => {
    expect(CHUNK_BYTES % (256 * 1024)).toBe(0);
    expect(chunkCount(1)).toBe(1);
    expect(chunkCount(CHUNK_BYTES)).toBe(1);
    expect(chunkCount(CHUNK_BYTES + 1)).toBe(2);
    expect(chunkAt(20_000_000, 0)).toEqual({ first: 0, last: CHUNK_BYTES - 1 });
    expect(chunkAt(20_000_000, 2 * CHUNK_BYTES)).toEqual({
      first: 2 * CHUNK_BYTES,
      last: 19_999_999,
    });
  });

  it('keeps the largest accepted video (500 MiB) within the subrequests of a few runs', () => {
    const chunks = chunkCount(500 * 1024 * 1024);
    expect(chunks).toBe(63);
    expect(Math.ceil(chunks / MAX_CHUNKS_PER_RUN)).toBe(4);
    // Per run: an R2 read and a YouTube call per chunk, plus a handful of other calls.
    expect(MAX_CHUNKS_PER_RUN * 2 + 10).toBeLessThan(50);
  });
});

describe('publishing a video to YouTube', () => {
  it('saves the session before sending, uploads, reads the status back and publishes once', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'The trailer for the game.');
    const result = await run(mock, 0, variantId);
    expect(result.kind).toBe('published');
    const row = await rowOf(variantId);
    expect(row?.status).toBe('published');
    expect(row?.externalPostId).toMatch(/^mockvid/);
    expect(row?.externalUrl).toBe(`https://www.youtube.com/watch?v=${row?.externalPostId}`);
    // What YouTube was asked for.
    expect(mock.videos()).toHaveLength(1);
    expect(mock.videos()[0]).toMatchObject({
      title: 'Wellyboot trailer',
      description: 'The trailer for the game.',
      tags: ['games', 'trailer'],
      categoryId: '20',
      requestedPrivacy: 'public',
      privacyStatus: 'public',
      madeForKids: false,
      notifySubscribers: true,
      size: 1_000_000,
    });
    // The visibility is read back and written down, never assumed.
    expect(row?.publishNote).toBe('YouTube reports this video as public.');
    expect(mock.initCalls()).toBe(1);
    const again = await run(mock, 5, variantId);
    expect(again.kind).toBe('skipped');
    expect(mock.videos()).toHaveLength(1);
  });

  it('sends a large video in chunks of a multiple of 256 KiB, the last taking the rest', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const bytes = new Uint8Array(2 * CHUNK_BYTES + 123).fill(3);
    const { variantId } = await dueVideo(accountId, 'Large', { bytes });
    await run(mock, 0, variantId);
    expect(mock.sessions()[0]?.ranges).toEqual([
      `0-${CHUNK_BYTES - 1}`,
      `${CHUNK_BYTES}-${2 * CHUNK_BYTES - 1}`,
      `${2 * CHUNK_BYTES}-${bytes.length - 1}`,
    ]);
    expect((await rowOf(variantId))?.status).toBe('published');
  });

  it('carries on over several runs when a run sends its share of chunks', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const bytes = new Uint8Array(3 * CHUNK_BYTES).fill(4);
    const { variantId } = await dueVideo(accountId, 'Runs', { bytes });
    const first = await run(mock, 0, variantId, { maxChunksPerRun: 1 });
    expect(first.kind).toBe('processing');
    expect((await rowOf(variantId))?.providerCheckpoint?.['sessionUri']).toBeDefined();
    expect(mock.sessions()[0]?.ranges).toHaveLength(1);
    await run(mock, 1, variantId, { maxChunksPerRun: 1 });
    expect(mock.sessions()[0]?.ranges).toHaveLength(2);
    const last = await run(mock, 2, variantId, { maxChunksPerRun: 1 });
    expect(last.kind).toBe('published');
    expect(mock.initCalls()).toBe(1);
    expect(mock.videos()).toHaveLength(1);
  });

  it('resumes the session after an interrupted chunk, without a second upload', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const bytes = new Uint8Array(3 * CHUNK_BYTES).fill(5);
    const { variantId } = await dueVideo(accountId, 'Interrupted', { bytes });
    mock.failNextChunk(503, 1);
    const first = await run(mock, 0, variantId);
    expect(first.kind).toBe('retry_scheduled');
    const row = await rowOf(variantId);
    expect(row?.providerCheckpoint?.['sessionUri']).toBeDefined();
    expect(mock.sessions()[0]?.ranges).toEqual([`0-${CHUNK_BYTES - 1}`]);
    const second = await run(mock, 2, variantId);
    expect(second.kind).toBe('published');
    expect(mock.initCalls()).toBe(1);
    expect(mock.videos()).toHaveLength(1);
    expect(mock.sessions()[0]?.ranges).toHaveLength(3);
  });

  it('settles a lost final answer by asking the session, and never uploads twice', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Lost answer');
    mock.loseFinalAnswer();
    const first = await run(mock, 0, variantId);
    // The video exists on YouTube but the answer never came: the variant waits and asks.
    expect(first.kind).toBe('processing');
    expect((await rowOf(variantId))?.providerCheckpoint?.['stage']).toBe('finalising');
    const second = await run(mock, 2, variantId);
    expect(second.kind).toBe('published');
    expect(mock.videos()).toHaveLength(1);
    expect(mock.initCalls()).toBe(1);
  });

  it('finds the video among the latest uploads when the session is gone after the last chunk', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Gone but there');
    mock.loseFinalAnswer();
    await run(mock, 0, variantId);
    mock.expireSessions();
    const second = await run(mock, 2, variantId);
    expect(second.kind).toBe('processing');
    expect((await rowOf(variantId))?.providerCheckpoint?.['videoId']).toBeDefined();
    const third = await run(mock, 4, variantId);
    expect(third.kind).toBe('published');
    expect(mock.videos()).toHaveLength(1);
    expect(mock.initCalls()).toBe(1);
  });

  it('is uncertain, and uploads nothing more, when the session is gone after the last chunk and no video is found', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Vanished');
    mock.loseFinalAnswer();
    await run(mock, 0, variantId);
    mock.expireSessions();
    mock.deleteInStudio(mock.videos()[0]?.id ?? '');
    const second = await run(mock, 2, variantId);
    expect(second).toEqual({ kind: 'failed', failureKind: 'uncertain' });
    expect((await rowOf(variantId))?.failureReason).toContain('YouTube Studio');
    expect(mock.initCalls()).toBe(1);
  });

  it('starts again once when the session expired before the last chunk', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const bytes = new Uint8Array(2 * CHUNK_BYTES).fill(6);
    const { variantId } = await dueVideo(accountId, 'Expired early', { bytes });
    mock.failNextChunk(503, 0);
    await run(mock, 0, variantId);
    mock.expireSessions();
    const second = await run(mock, 2, variantId);
    expect(second.kind).toBe('retry_scheduled');
    expect((await rowOf(variantId))?.providerCheckpoint).toBeNull();
    const third = await run(mock, 70, variantId);
    expect(third.kind).toBe('published');
    expect(mock.initCalls()).toBe(2);
    expect(mock.videos()).toHaveLength(1);
  });

  it('treats a restart after the video exists as a question for YouTube, not a new upload', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Restarted [yt-processing]');
    await run(mock, 0, variantId);
    const videoId = (await rowOf(variantId))?.providerCheckpoint?.['videoId'];
    expect(videoId).toBeDefined();
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'publishing', publishStartedAt: new Date(NOW.getTime() - 30 * MINUTE) })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    await engine(mock, at(10), (deps) => recoverInterruptedVariants(deps));
    expect((await rowOf(variantId))?.status).toBe('scheduled');
    expect((await rowOf(variantId))?.providerCheckpoint?.['videoId']).toBe(videoId);
    const done = await run(mock, 20, variantId);
    expect(done.kind).toBe('published');
    expect(mock.videos()).toHaveLength(1);
    expect(mock.initCalls()).toBe(1);
  });

  it('treats a restart before any session as nothing sent', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Before the session');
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
    expect((await rowOf(variantId))?.status).toBe('scheduled');
    expect((await rowOf(variantId))?.providerCheckpoint).toBeNull();
    await run(mock, 3, variantId);
    expect((await rowOf(variantId))?.status).toBe('published');
    expect(mock.videos()).toHaveLength(1);
  });

  it('waits while YouTube processes, and gives up as uncertain without uploading again', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Stuck [yt-stall]');
    let minutes = 0;
    let last = await run(mock, minutes, variantId);
    expect(last.kind).toBe('processing');
    while (last.kind === 'processing' && minutes < MAX_PROCESSING_MS / MINUTE + 10) {
      minutes += 2;
      last = await run(mock, minutes, variantId);
    }
    expect(last).toEqual({ kind: 'failed', failureKind: 'uncertain' });
    expect(mock.initCalls()).toBe(1);
    expect(mock.videos()).toHaveLength(1);
  });

  it('shows a video that takes a few looks as processing, then publishes', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Slow [yt-processing]');
    expect((await run(mock, 0, variantId)).kind).toBe('processing');
    expect((await run(mock, 2, variantId)).kind).toBe('processing');
    expect((await run(mock, 4, variantId)).kind).toBe('published');
    expect(mock.videos()).toHaveLength(1);
  });
});

describe('what YouTube says is read back', () => {
  it('says plainly that YouTube reports the video private, and what to do', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Locked [yt-private]');
    expect((await run(mock, 0, variantId)).kind).toBe('published');
    const row = await rowOf(variantId);
    expect(row?.publishNote).toContain(
      'YouTube reports this video as private, although the app asked for public',
    );
    expect(row?.publishNote).toContain('API Compliance Audit');
    expect(row?.publishNote).toContain(YOUTUBE_AUDIT_FORM_URL);
    expect(row?.publishNote).not.toContain('reports this video as public');
  });

  it('reads back unlisted as unlisted', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Unlisted', {
      settings: { ...SETTINGS, visibility: 'unlisted' },
    });
    await run(mock, 0, variantId);
    expect((await rowOf(variantId))?.publishNote).toBe('YouTube reports this video as unlisted.');
  });

  it('rejects a video YouTube refuses or cannot process, with the reason', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const failed = await dueVideo(accountId, 'Bad [yt-fail:codec]');
    expect((await run(mock, 0, failed.variantId)).kind).toBe('failed');
    expect((await rowOf(failed.variantId))?.failureReason).toContain('codec');
    const rejected = await dueVideo(accountId, 'Copied [yt-reject:duplicate]');
    expect((await run(mock, 1, rejected.variantId)).kind).toBe('failed');
    expect((await rowOf(rejected.variantId))?.failureReason).toContain('duplicate');
  });
});

describe('quota and failures', () => {
  it('says the quota is used up, with the reset time, and tries again after it', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Over [yt-quota]');
    const first = await run(mock, 0, variantId);
    expect(first.kind).toBe('retry_scheduled');
    const row = await rowOf(variantId);
    expect(row?.failureReason).toContain('daily allowance');
    expect(row?.failureReason).toContain('midnight Pacific time');
    // The retry is no sooner than the reset (a few hours at least), not the usual minute.
    expect(row?.nextAttemptAt?.getTime() ?? 0).toBeGreaterThan(NOW.getTime() + 20 * MINUTE);
    expect(row?.providerCheckpoint).toBeNull();
    expect(mock.videos()).toHaveLength(0);
  });

  it('refreshes once when YouTube refuses the token, and carries on', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'Token refused');
    mock.invalidateAccessTokens();
    expect((await run(mock, 0, variantId)).kind).toBe('published');
    expect(mock.refreshCalls()).toBe(1);
  });

  it('marks the account as needing to be connected again when the refresh token is refused', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock, 'mock-code+refreshfails');
    const { variantId } = await dueVideo(accountId, 'Revoked');
    mock.invalidateAccessTokens();
    const result = await run(mock, 0, variantId);
    expect(result).toEqual({ kind: 'failed', failureKind: 'not_connected' });
    const account = await withDb((db) =>
      db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, accountId)).get(),
    );
    expect(account?.connectionStatus).toBe('needs_attention');
    expect(mock.videos()).toHaveLength(0);
  });

  it('refuses a post with no video or no settings without calling YouTube', async () => {
    const mock = createMockYoutube();
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'No settings');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ youtubeSettings: null })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    expect((await run(mock, 0, variantId)).kind).toBe('failed');
    expect((await rowOf(variantId))?.failureReason).toContain('made for kids');
    expect(mock.initCalls()).toBe(0);
  });
});

describe('removing and checking a published video', () => {
  async function published(mock: MockYoutube): Promise<PostReference> {
    const { accountId } = await connectedAccount(mock);
    const { variantId } = await dueVideo(accountId, 'To remove');
    await run(mock, 0, variantId);
    const row = await rowOf(variantId);
    return {
      variantId,
      account: { id: accountId, platform: 'youtube', handle: 'x', connectionStatus: 'connected' },
      externalPostId: row?.externalPostId ?? '',
    };
  }
  const provide = <T>(
    mock: MockYoutube,
    call: (p: ReturnType<typeof createYoutubeProvider>) => Promise<T>,
  ) =>
    inApp(async (app) => {
      const client = createYoutubeClient({ fetch: mock.fetch });
      const access = createYoutubeAccess({
        db: app.db,
        client,
        youtube: () => YOUTUBE,
        logger: silentLogger,
      });
      return call(
        createYoutubeProvider({
          db: app.db,
          client,
          access,
          logger: silentLogger,
          videoStorage: createR2VideoStorage(env.MEDIA),
        }),
      );
    });

  it('checks that it exists, deletes it, and then finds it gone', async () => {
    const mock = createMockYoutube();
    const reference = await published(mock);
    expect(
      await provide(mock, (p) => p.exists?.(reference) ?? Promise.resolve({ kind: 'gone' })),
    ).toEqual({ kind: 'exists' });
    expect(
      await provide(
        mock,
        (p) => p.remove?.(reference) ?? Promise.resolve({ kind: 'not_supported' }),
      ),
    ).toEqual({ kind: 'removed' });
    expect(
      await provide(mock, (p) => p.exists?.(reference) ?? Promise.resolve({ kind: 'exists' })),
    ).toEqual({ kind: 'gone' });
    expect(mock.videos()[0]?.deleted).toBe(true);
  });

  it('counts a video that is already gone as removed', async () => {
    const mock = createMockYoutube();
    const reference = await published(mock);
    mock.deleteInStudio(reference.externalPostId);
    expect(
      await provide(
        mock,
        (p) => p.remove?.(reference) ?? Promise.resolve({ kind: 'not_supported' }),
      ),
    ).toEqual({ kind: 'already_gone' });
  });

  it('says it is unknown, not gone, when YouTube cannot be asked', async () => {
    const mock = createMockYoutube();
    const reference = await published(mock);
    mock.setQuotaExceeded(true);
    const result = await provide(
      mock,
      (p) => p.exists?.(reference) ?? Promise.resolve({ kind: 'gone' }),
    );
    expect(result.kind).toBe('unknown');
    const removal = await provide(
      mock,
      (p) => p.remove?.(reference) ?? Promise.resolve({ kind: 'removed' }),
    );
    expect(removal.kind).toBe('retry');
  });
});
