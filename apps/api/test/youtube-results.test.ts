import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { YOUTUBE_SCOPE } from '@sp/contracts';
import type { ResultsDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createYoutubeResults, videoIdOf } from '../src/results/youtube.js';
import { createYoutubeAccess } from '../src/youtube/access.js';
import { createYoutubeClient } from '../src/youtube/client.js';
import type { YoutubeClient } from '../src/youtube/client.js';
import { createdConnection } from '../src/youtube/connect.js';
import { createMockYoutube } from '../src/youtube/mock-youtube.js';
import { ContentClient } from './content-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';

const DAY_MS = 86_400_000;
const NOW = new Date();
const YOUTUBE = { clientId: 'test-client-id', clientSecret: 'test-youtube-client-secret' };
const mock = createMockYoutube();
const ids = { ws: '', brand: '', user: '' };
let owner: ContentClient;
let viewer: ContentClient;
let counter = 0;

/** A connected channel of its own. */
async function connect(code = 'mock-code'): Promise<string> {
  counter += 1;
  const channel = `results${counter}`;
  return inApp(async (app) => {
    const account = app.db
      .insert(schema.socialAccounts)
      .values({ workspaceId: ids.ws, brandId: ids.brand, platform: 'youtube', handle: channel })
      .returning()
      .get();
    const result = await createdConnection({
      db: app.db,
      client: createYoutubeClient({ fetch: mock.fetch }),
      youtube: YOUTUBE,
      logger: silentLogger,
      now: NOW,
      account,
      userId: ids.user,
      code: `${code}@${channel}`,
      redirectUri: 'https://app.test/api/v1/oauth/youtube/callback',
    });
    expect(result).toBe('connected');
    return account.id;
  });
}

const addVideo = (
  accountId: string,
  daysAgo: number,
  where: { externalPostId?: string; externalUrl?: string },
): Promise<string> =>
  withDb((db) => {
    const post = db
      .insert(schema.posts)
      .values({ workspaceId: ids.ws, brandId: ids.brand, title: 'Video' })
      .returning()
      .get();
    return db
      .insert(schema.publicationVariants)
      .values({
        workspaceId: ids.ws,
        postId: post.id,
        socialAccountId: accountId,
        status: 'published',
        publishedAt: new Date(NOW.getTime() - daysAgo * DAY_MS),
        ...where,
      })
      .returning()
      .get().id;
  });

const readingsOf = (variantId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.postResults)
      .where(eq(schema.postResults.variantId, variantId))
      .orderBy(schema.postResults.readAt)
      .all(),
  );

/** Runs the collector once per time, with YouTube's answers made up. */
const collect = (videoResults: YoutubeClient['videoResults'], ...times: readonly Date[]) =>
  inApp(async (app) => {
    const client = { ...createYoutubeClient({ fetch: mock.fetch }), videoResults };
    const access = createYoutubeAccess({
      db: app.db,
      client,
      youtube: () => YOUTUBE,
      logger: silentLogger,
    });
    let now = NOW;
    const results = createYoutubeResults({
      db: app.db,
      client,
      access,
      logger: silentLogger,
      now: () => now,
    });
    const saved: number[] = [];
    for (const time of times) {
      now = time;
      saved.push(await results.collect());
    }
    return saved;
  });

type Query = Parameters<YoutubeClient['videoResults']>[1];

/** Answers every video asked for, and keeps what was asked. */
function answering(): { asked: Query[]; videoResults: YoutubeClient['videoResults'] } {
  const asked: Query[] = [];
  return {
    asked,
    videoResults: (_token, query) => {
      asked.push(query);
      return Promise.resolve({
        ok: true,
        data: query.videoIds.map((videoId) => ({
          videoId,
          views: 1200,
          averageViewPercentage: 104.26,
        })),
      });
    },
  };
}

beforeAll(async () => {
  const organisation = await createOrganisation('YouTube results org');
  const user = await createUser('yt_results', { organisationId: organisation, role: 'owner' });
  const looker = await createUser('yt_results_viewer', {
    organisationId: organisation,
    role: 'member',
  });
  ids.user = user.id;
  ids.ws = await createWorkspace(organisation, 'youtube results');
  ids.brand = await createBrand(ids.ws, 'Channel');
  await addWorkspaceMember(ids.ws, looker.id, 'viewer');
  owner = new ContentClient().as(user.id);
  viewer = new ContentClient().as(looker.id);
});

describe('the YouTube Analytics request', () => {
  const query = { videoIds: ['aaa', 'bbb'], startDate: '2026-12-01', endDate: '2026-12-29' };
  const answer = (body: unknown, status = 200) => {
    const urls: string[] = [];
    const client = createYoutubeClient({
      fetch: (url) => {
        urls.push(String(url));
        return Promise.resolve(Response.json(body, { status }));
      },
    });
    return { urls, reply: () => client.videoResults('token', query) };
  };

  it('asks for the videos of the channel, and finds the columns by name', async () => {
    const { urls, reply } = answer({
      columnHeaders: [{ name: 'video' }, { name: 'averageViewPercentage' }, { name: 'views' }],
      rows: [['aaa', 55.5, 10]],
    });
    expect(await reply()).toEqual({
      ok: true,
      data: [{ videoId: 'aaa', views: 10, averageViewPercentage: 55.5 }],
    });
    const url = new URL(urls[0] ?? '');
    expect(url.origin + url.pathname).toBe('https://youtubeanalytics.googleapis.com/v2/reports');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      ids: 'channel==MINE',
      startDate: '2026-12-01',
      endDate: '2026-12-29',
      dimensions: 'video',
      metrics: 'views,averageViewPercentage',
      filters: 'video==aaa,bbb',
    });
  });

  it('takes an answer without rows as no data, and passes a refusal on', async () => {
    expect(await answer({ columnHeaders: [] }).reply()).toEqual({ ok: true, data: [] });
    const refused = await answer({ error: { code: 403, message: 'No' } }, 403).reply();
    expect(refused).toMatchObject({ ok: false });
  });
});

describe('the video of an address', () => {
  it.each([
    ['https://youtu.be/dQw4w9WgXcQ?si=x', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/@wellybootgames', null],
    ['https://example.com/watch?v=dQw4w9WgXcQ', null],
    [null, null],
  ])('%s', (address, videoId) => {
    expect(videoIdOf(address)).toBe(videoId);
  });
});

describe('collecting results', () => {
  it('reads each post once a week, from a week after it went live', async () => {
    const account = await connect();
    const uploaded = await addVideo(account, 20, { externalPostId: 'uploaded001' });
    const byHand = await addVideo(account, 8, { externalUrl: 'https://youtu.be/byhand00001' });
    const fresh = await addVideo(account, 6, { externalPostId: 'fresh000001' });
    const old = await addVideo(account, 91, { externalPostId: 'old00000001' });
    const { asked, videoResults } = answering();

    const later = (days: number): Date => new Date(NOW.getTime() + days * DAY_MS);
    // The second run is too soon after the first, and on day 3 only the fresh video is due.
    expect(await collect(videoResults, NOW, new Date(NOW.getTime() + 60_000), later(3))).toEqual([
      2, 0, 1,
    ]);
    expect(asked.map((query) => [...query.videoIds].sort())).toEqual([
      ['byhand00001', 'uploaded001'],
      ['fresh000001'],
    ]);
    expect(asked[0]?.startDate).toBe(
      new Date(NOW.getTime() - 21 * DAY_MS).toISOString().slice(0, 10),
    );
    expect(await readingsOf(uploaded)).toMatchObject([
      { views: 1200, watchedPercent: 104.3, automatic: true },
    ]);
    expect(await readingsOf(byHand)).toHaveLength(1);
    expect(await readingsOf(fresh)).toHaveLength(1);
    expect(await readingsOf(old)).toEqual([]);

    await collect(videoResults, later(8));
    expect(await readingsOf(uploaded)).toHaveLength(2);
  });

  it('leaves a login alone that may not read results, and asks for it to be reconnected', async () => {
    const account = await connect('mock-code+noresults');
    const video = await addVideo(account, 10, { externalPostId: 'noscope0001' });
    const { asked, videoResults } = answering();
    await collect(videoResults, NOW);
    expect(asked.flatMap((query) => query.videoIds)).not.toContain('noscope0001');
    expect(await readingsOf(video)).toEqual([]);

    const reconnect = async (client: ContentClient) =>
      ((await client.request('GET', '/api/v1/results')).body as ResultsDto).reconnect;
    expect((await reconnect(owner)).map((entry) => entry.accountId)).toEqual([account]);
    expect(await reconnect(viewer)).toEqual([]);
  });

  it('goes on with the next channel when one fails, and keeps the login', async () => {
    const first = await connect();
    const second = await connect();
    const failing = await addVideo(first, 10, { externalPostId: 'failing0001' });
    const working = await addVideo(second, 10, { externalPostId: 'working0001' });
    const { videoResults } = answering();
    const refusal = createYoutubeClient({
      fetch: () => Promise.resolve(Response.json({ error: { code: 403 } }, { status: 403 })),
    });
    await collect(
      (token, query) =>
        (query.videoIds.includes('failing0001') ? refusal.videoResults : videoResults)(
          token,
          query,
        ),
      NOW,
    );
    expect(await readingsOf(failing)).toEqual([]);
    expect(await readingsOf(working)).toHaveLength(1);
    const statuses = await withDb((db) =>
      db
        .select({ status: schema.youtubeConnections.status })
        .from(schema.youtubeConnections)
        .where(eq(schema.youtubeConnections.socialAccountId, first))
        .all(),
    );
    expect(statuses).toEqual([{ status: 'connected' }]);
  });

  it('still connects a login that only allows posting', async () => {
    const account = await connect('mock-code+noresults');
    const scopes = await withDb((db) =>
      db
        .select({ scopes: schema.youtubeConnections.scopes })
        .from(schema.youtubeConnections)
        .where(eq(schema.youtubeConnections.socialAccountId, account))
        .get(),
    );
    expect(scopes?.scopes).toBe(YOUTUBE_SCOPE);
  });
});
