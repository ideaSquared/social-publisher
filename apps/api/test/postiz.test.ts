import { env } from 'cloudflare:workers';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { POSTIZ_NO_TEST_MESSAGE, POSTIZ_NOT_CONFIGURED_MESSAGE } from '@sp/contracts';
import type {
  PostDto,
  PostizChannelsResponse,
  SocialAccountDto,
  TrendListDto,
} from '@sp/contracts';
import {
  accountIsAutomatic,
  publishModeOf,
  variantIsAutomatic,
  variantIsManual,
  variantModeOf,
} from '../src/accounts/publish-mode.js';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createR2VideoStorage } from '../src/media/video-storage.js';
import type { FetchLike } from '../src/meta/graph.js';
import {
  createPostBody,
  createPostizClient,
  postizErrorText,
  tiktokSettingsBody,
} from '../src/postiz/client.js';
import {
  DEFAULT_POSTIZ_API_URL,
  MOCK_POSTIZ_API_KEY,
  configuredPostiz,
} from '../src/postiz/config.js';
import { explainPostizError, explainPostizFailure } from '../src/postiz/messages.js';
import { createMockPostiz } from '../src/postiz/mock-postiz.js';
import type { MockPostiz } from '../src/postiz/mock-postiz.js';
import { DIRECT_POST_OPTIONS, INBOX_OPTIONS } from '../src/postiz/send.js';
import {
  MAX_PROCESSING_MS,
  publishVariant,
  recoverInterruptedVariants,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import {
  createPostizTiktokProvider,
  createTiktokRouter,
} from '../src/publishing/postiz-provider.js';
import type { PublishOutcome, SocialProvider } from '../src/publishing/provider.js';
import {
  Client,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';
import { storeVideo } from './video-helpers.js';

const POSTIZ = { apiKey: 'test-postiz-key', apiUrl: 'https://postiz.test/public/v1' };
const NOW = new Date('2099-03-01T10:00:00.000Z');
const MINUTE = 60_000;
const FUTURE = '2099-06-01T09:00:00.000Z';
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * MINUTE);

const ids = { org: '', ws: '', brand: '', ig: '' };
let owner: Client;
let counter = 0;

// ---------- Helpers ----------

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

/** A fetch that records each call and answers from a queue. */
function scripted(replies: Array<Response | 'network'>): {
  readonly fetch: FetchLike;
  readonly calls: Call[];
} {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init) => {
    const request = new Request(input, init);
    calls.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    });
    const reply = replies.shift();
    if (reply === undefined) throw new Error('No reply queued');
    if (reply === 'network') throw new TypeError('Network connection lost.');
    return reply;
  };
  return { fetch, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

/** A TikTok account in the test brand, linked to a Postiz channel when one is given. */
async function tiktokAccount(integrationId: string | null): Promise<string> {
  counter += 1;
  return withDb(
    (db) =>
      db
        .insert(schema.socialAccounts)
        .values({
          workspaceId: ids.ws,
          brandId: ids.brand,
          platform: 'tiktok',
          handle: `pz_tiktok_${counter}`,
          ...(integrationId === null
            ? {}
            : {
                postizIntegrationId: integrationId,
                postizChannelName: `Channel ${counter}`,
                connectionStatus: 'connected' as const,
              }),
        })
        .returning({ id: schema.socialAccounts.id })
        .get().id,
  );
}

/** A unique Postiz channel ID for a test that links directly in the database. */
const channelId = (): string => `test-channel-${crypto.randomUUID()}`;

/** A post with one video for one account, created through the API. */
async function videoPost(
  accountId: string,
  caption: string,
  options: { kind?: 'trend'; mimeType?: string; scheduledAt?: string | null } = {},
): Promise<{ post: PostDto; variantId: string }> {
  const bytes = new Uint8Array(300_000).fill(5);
  const video = await storeVideo(ids.ws, {
    bytes,
    ...(options.mimeType === undefined ? {} : { mimeType: options.mimeType }),
  });
  const created = await owner.post(`/api/v1/workspaces/${ids.ws}/posts`, {
    brandId: ids.brand,
    title: 'Postiz video',
    videoAssetId: video.id,
    variants: [
      {
        socialAccountId: accountId,
        caption,
        scheduledAt: options.scheduledAt === undefined ? FUTURE : options.scheduledAt,
      },
    ],
    ...(options.kind === undefined ? {} : { kind: options.kind }),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const post = created.body.post as PostDto;
  return { post, variantId: post.variants[0]?.id ?? '' };
}

/** Makes a scheduled variant due now. */
const makeDue = (variantId: string) =>
  withDb((db) => {
    db.update(schema.publicationVariants)
      .set({ status: 'scheduled', scheduledAt: new Date(NOW.getTime() - MINUTE) })
      .where(eq(schema.publicationVariants.id, variantId))
      .run();
  });

const rowOf = (variantId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );

/** A direct TikTok provider that must never be called: the account posts through Postiz. */
const unusedDirect: SocialProvider = {
  platform: 'tiktok',
  publish: () => Promise.reject(new Error('The direct TikTok provider was called')),
  recover: () => Promise.reject(new Error('The direct TikTok provider was called')),
};

/** Runs engine calls with the real Postiz provider and client against a stand-in Postiz. */
function engine<T>(
  mock: MockPostiz,
  when: Date,
  run: (deps: EngineDeps, db: Database) => Promise<T>,
  configured = true,
): Promise<T> {
  return inApp(async (app) => {
    const postiz = createPostizTiktokProvider({
      db: app.db,
      client: createPostizClient({ fetch: mock.fetch }),
      postiz: () => (configured ? configuredPostiz(POSTIZ) : undefined),
      videoStorage: createR2VideoStorage(env.MEDIA),
      logger: silentLogger,
      now: () => when,
    });
    const router = createTiktokRouter({
      direct: unusedDirect,
      postiz,
      linkedToPostiz: (accountId) =>
        app.db
          .select({ id: schema.socialAccounts.postizIntegrationId })
          .from(schema.socialAccounts)
          .where(eq(schema.socialAccounts.id, accountId))
          .get()?.id != null,
    });
    return run(
      {
        db: app.db,
        providers: new Map([['tiktok', router]]),
        logger: silentLogger,
        media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
        now: () => when,
      },
      app.db,
    );
  });
}

/** The mock's channel IDs. Linking in the database lets each test use its own account. */
const mockChannel = 'mock-postiz-tiktok-1';

/** Sets the Postiz key of the running app (undefined switches Postiz off). */
const setAppKey = (apiKey: string | undefined) =>
  inApp((app) => {
    app.postizConfig = { apiKey, apiUrl: undefined };
  });

beforeAll(async () => {
  ids.org = await createOrganisation('Postiz org');
  await createUser('pz_owner', { organisationId: ids.org, role: 'owner' });
  ids.ws = await createWorkspace(ids.org, 'Postiz Studio');
  ids.brand = await createBrand(ids.ws, 'Postiz Brand');
  ids.ig = await withDb(
    (db) =>
      db
        .insert(schema.socialAccounts)
        .values({ workspaceId: ids.ws, brandId: ids.brand, platform: 'instagram', handle: 'pz_ig' })
        .returning({ id: schema.socialAccounts.id })
        .get().id,
  );
  owner = await new Client().signIn('pz_owner@example.test');
});

// ---------- Config ----------

describe('the Postiz settings', () => {
  it('are off without a key, default to Postiz’s cloud and refuse an address that is not https', () => {
    expect(configuredPostiz({ apiKey: undefined, apiUrl: undefined })).toBeUndefined();
    expect(configuredPostiz({ apiKey: '  ', apiUrl: undefined })).toBeUndefined();
    expect(configuredPostiz({ apiKey: 'k', apiUrl: '' })).toEqual({
      apiKey: 'k',
      apiUrl: DEFAULT_POSTIZ_API_URL,
    });
    expect(
      configuredPostiz({ apiKey: 'k', apiUrl: 'https://postiz.example/api/public/v1/' }),
    ).toEqual({ apiKey: 'k', apiUrl: 'https://postiz.example/api/public/v1' });
    expect(configuredPostiz({ apiKey: 'k', apiUrl: 'http://postiz.example' })).toBeUndefined();
    expect(configuredPostiz({ apiKey: 'k', apiUrl: 'not an address' })).toBeUndefined();
  });
});

// ---------- Client ----------

describe('the Postiz client', () => {
  const postiz = configuredPostiz(POSTIZ);
  if (postiz === undefined) throw new Error('Test settings are not valid');

  it('sends the key as the whole Authorization header and reads the channels', async () => {
    const { fetch, calls } = scripted([
      json(200, [
        {
          id: 'c1',
          name: 'Wellyboot',
          identifier: 'tiktok',
          picture: 'https://uploads.postiz.com/a.jpg',
          disabled: false,
          profile: 'wellyboot',
          customer: { id: 'x', name: 'y' },
        },
        { id: '', name: 'Broken' },
        { id: 'c2', identifier: 'x' },
      ]),
    ]);
    const reply = await createPostizClient({ fetch }).listIntegrations(postiz);
    expect(calls[0]?.url).toBe('https://postiz.test/public/v1/integrations');
    // No "Bearer": https://docs.postiz.com/public-api
    expect(calls[0]?.headers.get('Authorization')).toBe('test-postiz-key');
    expect(reply).toEqual({
      ok: true,
      data: [
        {
          id: 'c1',
          name: 'Wellyboot',
          identifier: 'tiktok',
          picture: 'https://uploads.postiz.com/a.jpg',
          profile: 'wellyboot',
          disabled: false,
        },
        { id: 'c2', name: '', identifier: 'x', picture: null, profile: null, disabled: false },
      ],
    });
  });

  it('streams a file as multipart form data with the field "file"', async () => {
    const { fetch, calls } = scripted([
      json(200, { id: 'm1', name: 'clip.mp4', path: 'https://uploads.postiz.com/clip.mp4' }),
    ]);
    const bytes = new TextEncoder().encode('video-bytes');
    const reply = await createPostizClient({ fetch }).upload(postiz, {
      filename: 'my clip (final).mp4',
      contentType: 'video/mp4',
      size: bytes.length,
      open: () =>
        Promise.resolve(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
        ),
    });
    expect(reply).toEqual({
      ok: true,
      data: { id: 'm1', path: 'https://uploads.postiz.com/clip.mp4' },
    });
    const call = calls[0];
    expect(call?.url).toBe('https://postiz.test/public/v1/upload');
    expect(call?.headers.get('Content-Type')).toMatch(/^multipart\/form-data; boundary=/);
    expect(Number(call?.headers.get('Content-Length'))).toBe(
      new TextEncoder().encode(call?.body).length,
    );
    expect(call?.body).toContain('name="file"; filename="my_clip_final_.mp4"');
    expect(call?.body).toContain('Content-Type: video/mp4\r\n\r\nvideo-bytes\r\n--');
  });

  it('creates a TikTok post with every setting Postiz requires', async () => {
    const { fetch, calls } = scripted([json(200, [{ postId: 'p1', integration: 'c1' }])]);
    const reply = await createPostizClient({ fetch }).createTiktokPost(postiz, {
      integrationId: 'c1',
      content: 'Caption #farm',
      media: { id: 'm1', path: 'https://uploads.postiz.com/clip.mp4' },
      options: DIRECT_POST_OPTIONS,
      date: NOW,
    });
    expect(reply).toEqual({ ok: true, data: { postId: 'p1' } });
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      type: 'now',
      date: NOW.toISOString(),
      shortLink: false,
      tags: [],
      posts: [
        {
          integration: { id: 'c1' },
          value: [
            {
              content: 'Caption #farm',
              image: [{ id: 'm1', path: 'https://uploads.postiz.com/clip.mp4' }],
            },
          ],
          settings: {
            __type: 'tiktok',
            privacy_level: 'PUBLIC_TO_EVERYONE',
            duet: false,
            stitch: false,
            comment: true,
            autoAddMusic: 'no',
            brand_content_toggle: false,
            brand_organic_toggle: false,
            content_posting_method: 'DIRECT_POST',
          },
        },
      ],
    });
    expect(tiktokSettingsBody(INBOX_OPTIONS)['content_posting_method']).toBe('UPLOAD');
    expect(
      createPostBody({
        integrationId: 'c1',
        content: '',
        media: { id: 'm', path: 'p' },
        options: INBOX_OPTIONS,
        date: NOW,
      })['type'],
    ).toBe('now');
  });

  it('reads post states, addresses and errors from the list', async () => {
    const { fetch, calls } = scripted([
      json(200, {
        posts: [
          {
            id: 'p1',
            state: 'PUBLISHED',
            releaseURL: 'https://www.tiktok.com/@a/video/1',
            integration: { id: 'c1' },
          },
          { id: 'p2', state: 'ERROR', error: 'Account banned from posting', releaseURL: '' },
          { id: 'p3', state: 'QUEUE' },
          { id: 'p4', state: 'SOMETHING_NEW' },
          { nope: true },
        ],
      }),
    ]);
    const reply = await createPostizClient({ fetch }).listPosts(postiz, {
      start: NOW,
      end: at(60),
    });
    const url = new URL(calls[0]?.url ?? '');
    expect(url.pathname).toBe('/public/v1/posts');
    expect(url.searchParams.get('startDate')).toBe(NOW.toISOString());
    expect(url.searchParams.get('endDate')).toBe(at(60).toISOString());
    expect(reply).toEqual({
      ok: true,
      data: [
        {
          id: 'p1',
          state: 'PUBLISHED',
          releaseUrl: 'https://www.tiktok.com/@a/video/1',
          error: null,
          integrationId: 'c1',
        },
        {
          id: 'p2',
          state: 'ERROR',
          releaseUrl: null,
          error: 'Account banned from posting',
          integrationId: null,
        },
        { id: 'p3', state: 'QUEUE', releaseUrl: null, error: null, integrationId: null },
        { id: 'p4', state: 'other', releaseUrl: null, error: null, integrationId: null },
      ],
    });
  });

  it('reports errors, the wait after a 429, and no answer', async () => {
    const { fetch } = scripted([
      json(401, { statusCode: 401, message: 'Invalid API key', error: 'Unauthorized' }),
      json(429, { message: 'Too many' }, { 'Retry-After': '120' }),
      json(400, { statusCode: 400, message: ['posts.0.settings.duet must be a boolean'] }),
      'network',
      json(200, { unexpected: true }),
    ]);
    const client = createPostizClient({ fetch });
    expect(await client.listIntegrations(postiz)).toEqual({
      ok: false,
      failure: { kind: 'api', httpStatus: 401, message: 'Invalid API key' },
    });
    expect(await client.listIntegrations(postiz)).toEqual({
      ok: false,
      failure: { kind: 'api', httpStatus: 429, message: 'Too many', retryAfterMs: 120_000 },
    });
    expect(await client.listIntegrations(postiz)).toEqual({
      ok: false,
      failure: {
        kind: 'api',
        httpStatus: 400,
        message: 'posts.0.settings.duet must be a boolean',
      },
    });
    expect(await client.listIntegrations(postiz)).toEqual({
      ok: false,
      failure: { kind: 'unreachable' },
    });
    expect(await client.listIntegrations(postiz)).toEqual({
      ok: false,
      failure: { kind: 'unexpected', httpStatus: 200 },
    });
    expect(postizErrorText('  ')).toBeUndefined();
    expect(postizErrorText({ error: 'Bad Request' })).toBe('Bad Request');
  });

  it('explains each failure in plain words, without the key', () => {
    const unauthorised = explainPostizFailure(
      { kind: 'api', httpStatus: 401, message: 'Invalid API key' },
      'post',
    );
    expect(unauthorised.disposition).toBe('not_connected');
    expect(unauthorised.message).toContain('POSTIZ_API_KEY');
    expect(unauthorised.message).not.toContain('test-postiz-key');
    expect(
      explainPostizFailure({ kind: 'api', httpStatus: 429, message: 'x' }, 'post'),
    ).toMatchObject({ disposition: 'retry', retryAfterMs: 15 * MINUTE });
    expect(
      explainPostizFailure({ kind: 'api', httpStatus: 503, message: 'HTTP 503' }, 'upload'),
    ).toEqual({
      disposition: 'retry',
      message: 'Postiz had a temporary problem when asked to take the video.',
    });
    expect(
      explainPostizFailure({ kind: 'api', httpStatus: 400, message: 'Bad settings' }, 'post'),
    ).toEqual({
      disposition: 'rejected',
      message:
        'Postiz refused to create the post (HTTP 400). Nothing was posted. Postiz said: Bad settings',
    });
    expect(
      explainPostizFailure({ kind: 'api', httpStatus: 404, message: 'x' }, 'post').disposition,
    ).toBe('not_connected');
    expect(explainPostizFailure({ kind: 'unreachable' }, 'channels').message).toBe(
      'Postiz could not be reached to list the channels.',
    );
    expect(explainPostizError('Video too long')).toBe(
      'Postiz could not publish the video to TikTok. Postiz said: Video too long',
    );
    expect(explainPostizError(null)).toContain('gave no reason');
  });
});

// ---------- Linking ----------

describe('linking a TikTok account to Postiz', () => {
  it('lists only the TikTok channels and says whether Postiz is set up', async () => {
    const status = await owner.get('/api/v1/postiz');
    expect(status.body).toEqual({ configured: true, mock: true });
    const channels = await owner.get('/api/v1/postiz/channels');
    expect(channels.status).toBe(200);
    const body = channels.body as PostizChannelsResponse;
    expect(body.channels.map((channel) => channel.id)).toEqual([
      'mock-postiz-tiktok-1',
      'mock-postiz-tiktok-2',
      'mock-postiz-tiktok-off',
    ]);
    expect(body.channels[0]).toEqual({
      id: 'mock-postiz-tiktok-1',
      name: 'TikTok channel one',
      profile: 'tiktok_one',
      picture: 'https://uploads.postiz.test/one.png',
      disabled: false,
    });
  });

  it('links, makes the account automatic, refuses a second account, and unlinks', async () => {
    const first = await tiktokAccount(null);
    const second = await tiktokAccount(null);
    const before = (await owner.get(`/api/v1/accounts?workspaceId=${ids.ws}`)).body.accounts.find(
      (account: SocialAccountDto) => account.id === first,
    ) as SocialAccountDto;
    expect(before.publishMode).toBe('manual');
    expect(before.postiz).toBeNull();

    const linked = await owner.put(`/api/v1/accounts/${first}/postiz`, {
      integrationId: 'mock-postiz-tiktok-2',
    });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    const account = linked.body.account as SocialAccountDto;
    expect(account.postiz).toEqual({
      integrationId: 'mock-postiz-tiktok-2',
      channelName: 'TikTok channel two',
    });
    expect(account.publishMode).toBe('automatic');
    expect(account.connectionStatus).toBe('connected');
    expect(account.tiktok).toBeNull();

    const taken = await owner.put(`/api/v1/accounts/${second}/postiz`, {
      integrationId: 'mock-postiz-tiktok-2',
    });
    expect(taken.status).toBe(409);
    expect(taken.body.error.message).toBe(
      'The Postiz channel TikTok channel two is already linked to another account. Unlink it there first.',
    );

    const unlinked = await owner.delete(`/api/v1/accounts/${first}/postiz`);
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.account.postiz).toBeNull();
    expect(unlinked.body.account.publishMode).toBe('manual');
    expect(unlinked.body.account.connectionStatus).toBe('not_connected');
  });

  it('refuses a channel that is switched off, unknown, or of another platform, and non-TikTok accounts', async () => {
    const account = await tiktokAccount(null);
    const off = await owner.put(`/api/v1/accounts/${account}/postiz`, {
      integrationId: 'mock-postiz-tiktok-off',
    });
    expect(off.status).toBe(409);
    expect(off.body.error.message).toContain('is switched off in Postiz');
    for (const integrationId of ['mock-postiz-x-1', 'nothing-like-this']) {
      const refused = await owner.put(`/api/v1/accounts/${account}/postiz`, { integrationId });
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toBe(
        'Postiz has no TikTok channel with that ID. Choose one from the list.',
      );
    }
    const instagram = await owner.put(`/api/v1/accounts/${ids.ig}/postiz`, {
      integrationId: 'mock-postiz-tiktok-1',
    });
    expect(instagram.status).toBe(409);
    expect(instagram.body.error.message).toBe(
      'Only TikTok accounts can be linked to a Postiz channel.',
    );
  });

  it('refuses unlinking while a post is scheduled to the account', async () => {
    const account = await tiktokAccount(channelId());
    await videoPost(account, 'Scheduled');
    const refused = await owner.delete(`/api/v1/accounts/${account}/postiz`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('scheduled or publishing');
  });

  it('is switched off without the key: nothing can be listed or linked, but a link can be removed', async () => {
    const linked = await tiktokAccount(channelId());
    const free = await tiktokAccount(null);
    await setAppKey(undefined);
    try {
      expect((await owner.get('/api/v1/postiz')).body).toEqual({ configured: false, mock: true });
      const channels = await owner.get('/api/v1/postiz/channels');
      expect(channels.status).toBe(409);
      expect(channels.body.error.message).toBe(POSTIZ_NOT_CONFIGURED_MESSAGE);
      const link = await owner.put(`/api/v1/accounts/${free}/postiz`, {
        integrationId: 'mock-postiz-tiktok-1',
      });
      expect(link.status).toBe(409);
      const unlink = await owner.delete(`/api/v1/accounts/${linked}/postiz`);
      expect(unlink.status).toBe(200);
      expect(unlink.body.account.postiz).toBeNull();
    } finally {
      await setAppKey(MOCK_POSTIZ_API_KEY);
    }
  });

  it('says in words when Postiz refuses the key', async () => {
    await setAppKey('a-key-postiz-does-not-know');
    try {
      const channels = await owner.get('/api/v1/postiz/channels');
      expect(channels.status).toBe(409);
      expect(channels.body.error.message).toContain('Postiz refused the API key');
      expect(JSON.stringify(channels.body)).not.toContain('a-key-postiz-does-not-know');
    } finally {
      await setAppKey(MOCK_POSTIZ_API_KEY);
    }
  });

  it('is not tested from the app: a test video would be public', async () => {
    const account = await tiktokAccount(channelId());
    const response = await owner.post('/api/v1/account-tests', { accountIds: [account] });
    expect(response.status).toBe(201);
    expect(response.body.tests).toEqual([]);
    expect(response.body.refused).toEqual([
      { accountId: account, message: POSTIZ_NO_TEST_MESSAGE },
    ]);
  });
});

// ---------- Publish mode ----------

describe('the publish mode of an account linked to Postiz', () => {
  it('is automatic in code and in SQL, with no TikTok login of its own', async () => {
    const linked = await tiktokAccount(channelId());
    const unlinked = await tiktokAccount(null);
    const linkedPost = await videoPost(linked, 'Linked');
    const unlinkedPost = await videoPost(unlinked, 'Unlinked');
    const imagePostVariant = await withDb((db) => {
      // A post with no video stays by hand on TikTok, through Postiz too.
      const post = db
        .insert(schema.posts)
        .values({ workspaceId: ids.ws, brandId: ids.brand, title: 'Text only' })
        .returning({ id: schema.posts.id })
        .get();
      return db
        .insert(schema.publicationVariants)
        .values({ workspaceId: ids.ws, postId: post.id, socialAccountId: linked, status: 'draft' })
        .returning({ id: schema.publicationVariants.id })
        .get().id;
    });

    await withDb((db) => {
      const accounts = new Map(
        db
          .select()
          .from(schema.socialAccounts)
          .all()
          .map((account) => [account.id, account]),
      );
      const linkedAccount = accounts.get(linked);
      const unlinkedAccount = accounts.get(unlinked);
      if (linkedAccount === undefined || unlinkedAccount === undefined) throw new Error('missing');
      expect(publishModeOf(linkedAccount)).toBe('automatic');
      expect(publishModeOf(unlinkedAccount)).toBe('manual');
      expect(variantModeOf(linkedAccount, null, 0, null, true)).toBe('automatic');
      expect(variantModeOf(linkedAccount, null, 0, null, false)).toBe('manual');
      expect(variantModeOf(unlinkedAccount, null, 0, null, true)).toBe('manual');

      const automaticAccounts = db
        .select({ id: schema.socialAccounts.id })
        .from(schema.socialAccounts)
        .where(accountIsAutomatic())
        .all()
        .map((row) => row.id);
      expect(automaticAccounts).toContain(linked);
      expect(automaticAccounts).not.toContain(unlinked);

      const isAutomatic = (variantId: string): boolean =>
        db
          .select({ id: schema.publicationVariants.id })
          .from(schema.publicationVariants)
          .where(and(eq(schema.publicationVariants.id, variantId), variantIsAutomatic(db)))
          .get() !== undefined;
      const isManual = (variantId: string): boolean =>
        db
          .select({ id: schema.publicationVariants.id })
          .from(schema.publicationVariants)
          .where(and(eq(schema.publicationVariants.id, variantId), variantIsManual(db)))
          .get() !== undefined;
      expect(isAutomatic(linkedPost.variantId)).toBe(true);
      expect(isManual(linkedPost.variantId)).toBe(false);
      expect(isAutomatic(unlinkedPost.variantId)).toBe(false);
      expect(isManual(unlinkedPost.variantId)).toBe(true);
      expect(isAutomatic(imagePostVariant)).toBe(false);
      expect(isManual(imagePostVariant)).toBe(true);
    });
    expect(linkedPost.post.variants[0]?.publishMode).toBe('automatic');
    expect(unlinkedPost.post.variants[0]?.publishMode).toBe('manual');
  });

  it('is scheduled without TikTok’s own settings, but only with an MP4', async () => {
    const account = await tiktokAccount(channelId());
    // No `tiktok` settings in the request: Postiz posts are public with fixed settings.
    const { post } = await videoPost(account, 'No settings needed');
    expect(post.variants[0]?.status).toBe('scheduled');

    const mov = await storeVideo(ids.ws, { mimeType: 'video/quicktime', filename: 'clip.mov' });
    const refused = await owner.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      brandId: ids.brand,
      title: 'A MOV',
      videoAssetId: mov.id,
      variants: [{ socialAccountId: account, caption: 'MOV', scheduledAt: FUTURE }],
    });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('which accepts only MP4 videos');
  });
});

// ---------- Scheduled publishing ----------

describe('publishing a scheduled TikTok video through Postiz', () => {
  it('uploads the video, creates a public post, then reads it until it is published', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount(mockChannel);
    try {
      const { variantId } = await videoPost(account, 'Happy path #farm');
      await makeDue(variantId);

      const first = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
      expect(first.kind).toBe('processing');
      let row = await rowOf(variantId);
      expect(row?.status).toBe('scheduled');
      expect(row?.providerCheckpoint).toMatchObject({
        via: 'postiz',
        stage: 'created',
        postizPostId: mock.posts()[0]?.id,
      });
      expect(mock.uploads()).toHaveLength(1);
      expect(mock.uploads()[0]).toMatchObject({ contentType: 'video/mp4', size: 300_000 });
      const [created] = mock.posts();
      expect(created).toMatchObject({
        integrationId: mockChannel,
        content: 'Happy path #farm',
        type: 'now',
        mediaPath: mock.uploads()[0]?.path,
      });
      expect(created?.settings).toMatchObject({
        privacy_level: 'PUBLIC_TO_EVERYONE',
        content_posting_method: 'DIRECT_POST',
      });

      const second = await engine(mock, at(1), (deps) => publishVariant(deps, variantId));
      expect(second.kind).toBe('published');
      row = await rowOf(variantId);
      expect(row?.status).toBe('published');
      expect(row?.externalPostId).toBe(created?.id);
      expect(row?.externalUrl).toMatch(/^https:\/\/www\.tiktok\.com\/@tiktok_one\/video\/7\d+$/);
      expect(row?.publishNote).toBe('Published through Postiz.');
      expect(mock.createCalls()).toBe(1);

      // Nothing is sent again once it is published.
      expect((await engine(mock, at(3), (deps) => publishVariant(deps, variantId))).kind).toBe(
        'skipped',
      );
      expect(mock.posts()).toHaveLength(1);
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('keeps reading while Postiz is still publishing, without counting attempts', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount('mock-postiz-tiktok-2');
    try {
      const { variantId } = await videoPost(account, 'Slow one [postiz-processing]');
      await makeDue(variantId);
      expect((await engine(mock, NOW, (deps) => publishVariant(deps, variantId))).kind).toBe(
        'processing',
      );
      expect((await engine(mock, at(1), (deps) => publishVariant(deps, variantId))).kind).toBe(
        'processing',
      );
      expect((await engine(mock, at(2), (deps) => publishVariant(deps, variantId))).kind).toBe(
        'processing',
      );
      const row = await rowOf(variantId);
      expect(row?.attemptCount).toBe(0);
      expect(row?.failureReason).toBe('Postiz is publishing the video to TikTok.');
      expect((await engine(mock, at(3), (deps) => publishVariant(deps, variantId))).kind).toBe(
        'published',
      );
      expect(mock.uploads()).toHaveLength(1);
      expect(mock.createCalls()).toBe(1);
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('fails with Postiz’s reason when the post ends in ERROR', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount(mockChannel);
    try {
      const { variantId } = await videoPost(account, 'Bad one [postiz-error:Video is too long]');
      await makeDue(variantId);
      await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
      const result = await engine(mock, at(1), (deps) => publishVariant(deps, variantId));
      expect(result).toEqual({ kind: 'failed', failureKind: 'rejected' });
      const row = await rowOf(variantId);
      expect(row?.status).toBe('failed');
      expect(row?.failureReason).toBe(
        'Postiz could not publish the video to TikTok. Postiz said: Video is too long',
      );
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('gives up as uncertain when Postiz never finishes', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount(mockChannel);
    try {
      const { variantId } = await videoPost(account, 'Stuck [postiz-stall]');
      await makeDue(variantId);
      await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
      await engine(mock, at(1), (deps) => publishVariant(deps, variantId));
      const late = new Date(NOW.getTime() + MAX_PROCESSING_MS + MINUTE);
      const result = await engine(mock, late, (deps) => publishVariant(deps, variantId));
      expect(result).toEqual({ kind: 'failed', failureKind: 'uncertain' });
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('tries again after a failed upload, and never sends twice after an unanswered create', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount(mockChannel);
    try {
      const { variantId } = await videoPost(account, 'Flaky');
      await makeDue(variantId);
      mock.failNext('/upload', 503);
      const first = await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
      expect(first.kind).toBe('retry_scheduled');
      let row = await rowOf(variantId);
      expect(row?.failureReason).toBe(
        'Postiz had a temporary problem when asked to take the video. Postiz said: Mock',
      );
      expect(row?.providerCheckpoint).toBeNull();

      mock.dropNext('/posts');
      const second = await engine(mock, at(2), (deps) => publishVariant(deps, variantId));
      expect(second).toEqual({ kind: 'failed', failureKind: 'uncertain' });
      row = await rowOf(variantId);
      expect(row?.failureReason).toContain('Postiz did not answer');
      expect(row?.providerCheckpoint).toMatchObject({ via: 'postiz', stage: 'creating' });
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('retries after Postiz’s hourly limit and refuses what would fail the same way', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount(mockChannel);
    try {
      const limited = await videoPost(account, 'Limited [postiz-create:429]');
      await makeDue(limited.variantId);
      const result = await engine(mock, NOW, (deps) => publishVariant(deps, limited.variantId));
      expect(result.kind).toBe('retry_scheduled');
      const row = await rowOf(limited.variantId);
      // Postiz's limit is per hour: the wait is longer than the engine's first one minute.
      expect(row?.nextAttemptAt?.getTime()).toBe(NOW.getTime() + 15 * MINUTE);

      const refused = await videoPost(account, 'Refused [postiz-create:400]');
      await makeDue(refused.variantId);
      expect(await engine(mock, NOW, (deps) => publishVariant(deps, refused.variantId))).toEqual({
        kind: 'failed',
        failureKind: 'rejected',
      });
      expect((await rowOf(refused.variantId))?.failureReason).toBe(
        'Postiz refused to create the post (HTTP 400). Nothing was posted. Postiz said: Refused by the mock',
      );
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('fails as not connected when the key has been removed, and sends nothing', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount(channelId());
    const { variantId } = await videoPost(account, 'No key');
    await makeDue(variantId);
    const result = await engine(mock, NOW, (deps) => publishVariant(deps, variantId), false);
    expect(result).toEqual({ kind: 'failed', failureKind: 'not_connected' });
    expect((await rowOf(variantId))?.failureReason).toBe(POSTIZ_NOT_CONFIGURED_MESSAGE);
    expect(mock.uploads()).toHaveLength(0);
  });

  it('asks Postiz after an interrupted attempt instead of sending again', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const account = await tiktokAccount(mockChannel);
    try {
      const { variantId } = await videoPost(account, 'Interrupted');
      await makeDue(variantId);
      await engine(mock, NOW, (deps) => publishVariant(deps, variantId));
      const postId = mock.posts()[0]?.id ?? '';
      // As if the Worker stopped while the attempt was running.
      await withDb((db) => {
        db.update(schema.publicationVariants)
          .set({ status: 'publishing', publishStartedAt: NOW })
          .where(eq(schema.publicationVariants.id, variantId))
          .run();
      });
      mock.setState(postId, 'PUBLISHED');
      const recovered = await engine(mock, at(30), (deps) => recoverInterruptedVariants(deps));
      expect(recovered).toBe(1);
      const row = await rowOf(variantId);
      expect(row?.status).toBe('published');
      expect(row?.externalPostId).toBe(postId);
      expect(mock.createCalls()).toBe(1);
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('refuses a MOV, a post with no video, and a stored video that is gone', async () => {
    const mock = createMockPostiz({ apiKey: POSTIZ.apiKey, now: () => NOW });
    const provider = await inApp((app) =>
      createPostizTiktokProvider({
        db: app.db,
        client: createPostizClient({ fetch: mock.fetch }),
        postiz: () => configuredPostiz(POSTIZ),
        videoStorage: createR2VideoStorage(env.MEDIA),
        logger: silentLogger,
      }),
    );
    const account = await tiktokAccount(channelId());
    const base = {
      variantId: 'v',
      account: {
        id: account,
        platform: 'tiktok' as const,
        handle: 'h',
        connectionStatus: 'connected' as const,
      },
      caption: 'Caption',
      image: null,
      images: [],
      checkpoint: null,
      saveCheckpoint: () => Promise.resolve(),
    };
    const video = {
      id: 'video',
      url: 'https://media.test/v.mp4',
      publiclyReachable: true,
      storageKey: `${ids.ws}/${crypto.randomUUID()}.mp4`,
      filename: 'v.mp4',
      mimeType: 'video/mp4',
      fileSize: 10,
      width: 1080,
      height: 1920,
      durationMs: 1000,
      cover: null,
    };
    const run = (request: Parameters<SocialProvider['publish']>[0]): Promise<PublishOutcome> =>
      inApp(() => provider.publish(request));
    expect(await run({ ...base, video: { ...video, mimeType: 'video/quicktime' } })).toEqual({
      kind: 'rejected',
      message:
        'Postiz accepts only MP4 videos, and this video is not an MP4. Nothing was sent. Export the video as MP4 and add it to the post again.',
    });
    expect(await run({ ...base, video: null })).toEqual({
      kind: 'rejected',
      message: 'The app posts only videos to TikTok, and this post has none.',
    });
    expect(await run({ ...base, video })).toEqual({
      kind: 'rejected',
      message: 'The stored video could not be read, so nothing was sent to Postiz.',
    });
    expect(mock.uploads()).toHaveLength(0);
  });

  it('routes by the link, and keeps an attempt on the route it started on', async () => {
    const seen: string[] = [];
    const fake = (name: string): SocialProvider => ({
      platform: 'tiktok',
      publish: () => {
        seen.push(name);
        return Promise.resolve({ kind: 'rejected', message: name });
      },
      recover: () => {
        seen.push(name);
        return Promise.resolve({ kind: 'not_published' });
      },
    });
    const router = createTiktokRouter({
      direct: fake('direct'),
      postiz: fake('postiz'),
      linkedToPostiz: (accountId) => accountId === 'linked',
    });
    const request = (accountId: string, checkpoint: Record<string, string> | null) => ({
      variantId: 'v',
      account: {
        id: accountId,
        platform: 'tiktok' as const,
        handle: 'h',
        connectionStatus: 'connected' as const,
      },
      caption: '',
      image: null,
      images: [],
      video: null,
      checkpoint,
      saveCheckpoint: () => Promise.resolve(),
    });
    await router.publish(request('linked', null));
    await router.publish(request('other', null));
    await router.publish(request('linked', { publishId: 'v_pub_1' }));
    await router.publish(request('other', { via: 'postiz', postizPostId: 'p' }));
    await router.recover(request('linked', null));
    expect(seen).toEqual(['postiz', 'direct', 'direct', 'postiz', 'postiz']);
  });
});

// ---------- Send to TikTok (trends) ----------

describe('Send to TikTok on the Trends page', () => {
  const trends = async (): Promise<TrendListDto> =>
    (await owner.get(`/api/v1/trends?workspaceId=${ids.ws}`)).body as TrendListDto;

  it('sends the video and caption to the TikTok inbox as a draft and keeps the time', async () => {
    const account = await tiktokAccount(null);
    const linked = await owner.put(`/api/v1/accounts/${account}/postiz`, {
      integrationId: 'mock-postiz-tiktok-1',
    });
    expect(linked.status).toBe(200);
    try {
      const { post, variantId } = await videoPost(account, 'Trend caption #fyp', {
        kind: 'trend',
        scheduledAt: null,
      });
      let row = (await trends()).items
        .find((item) => item.postId === post.id)
        ?.accounts.find((item) => item.variantId === variantId);
      expect(row?.postizChannel).toBe('TikTok channel one');
      expect(row?.sentToInboxAt).toBeNull();

      const before = await inApp((app) => app.mockPostiz?.posts().length ?? 0);
      const sent = await owner.post(`/api/v1/variants/${variantId}/send-to-tiktok`);
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      expect(typeof sent.body.sentAt).toBe('string');

      const made = await inApp((app) => app.mockPostiz?.posts() ?? []);
      expect(made).toHaveLength(before + 1);
      const inbox = made[made.length - 1];
      expect(inbox).toMatchObject({
        integrationId: 'mock-postiz-tiktok-1',
        content: 'Trend caption #fyp',
        type: 'now',
      });
      expect(inbox?.settings['content_posting_method']).toBe('UPLOAD');

      row = (await trends()).items
        .find((item) => item.postId === post.id)
        ?.accounts.find((item) => item.variantId === variantId);
      expect(row?.sentToInboxAt).toBe(sent.body.sentAt);
      // Sending does not post it: the person marks it as posted after finishing it in TikTok.
      expect(row?.posted).toBe(false);
      const stored = await rowOf(variantId);
      expect(stored?.status).toBe('draft');
      expect(stored?.inboxPostizPostId).toBe(inbox?.id);

      // It can be sent again.
      const again = await owner.post(`/api/v1/variants/${variantId}/send-to-tiktok`);
      expect(again.status).toBe(200);

      // Not once it is marked as posted.
      expect((await owner.post(`/api/v1/variants/${variantId}/mark-posted`, {})).status).toBe(200);
      const after = await owner.post(`/api/v1/variants/${variantId}/send-to-tiktok`);
      expect(after.status).toBe(409);
      expect(after.body.error.message).toBe('This account is already marked as posted.');
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });

  it('is refused for a post that is not a trend and for an account not linked to Postiz', async () => {
    const linked = await tiktokAccount(channelId());
    const unlinked = await tiktokAccount(null);
    const standard = await videoPost(linked, 'Standard');
    const notTrend = await owner.post(`/api/v1/variants/${standard.variantId}/send-to-tiktok`);
    expect(notTrend.status).toBe(409);
    expect(notTrend.body.error.message).toBe(
      'Only trend posts are sent to the TikTok inbox. Other posts are scheduled.',
    );

    const trend = await videoPost(unlinked, 'Trend', { kind: 'trend', scheduledAt: null });
    const notLinked = await owner.post(`/api/v1/variants/${trend.variantId}/send-to-tiktok`);
    expect(notLinked.status).toBe(409);
    expect(notLinked.body.error.message).toBe(
      'This account is not linked to a Postiz channel. Link it on the Accounts page first.',
    );
    const row = (await trends()).items
      .find((item) => item.postId === trend.post.id)
      ?.accounts.find((item) => item.variantId === trend.variantId);
    expect(row?.postizChannel).toBeNull();
  });

  it('is not offered, and refused, while Postiz is not set up', async () => {
    const account = await tiktokAccount(channelId());
    const trend = await videoPost(account, 'Trend without key', {
      kind: 'trend',
      scheduledAt: null,
    });
    await setAppKey(undefined);
    try {
      const row = (await trends()).items
        .find((item) => item.postId === trend.post.id)
        ?.accounts.find((item) => item.variantId === trend.variantId);
      expect(row?.postizChannel).toBeNull();
      const refused = await owner.post(`/api/v1/variants/${trend.variantId}/send-to-tiktok`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toBe(POSTIZ_NOT_CONFIGURED_MESSAGE);
    } finally {
      await setAppKey(MOCK_POSTIZ_API_KEY);
    }
  });

  it('says in words when Postiz refuses the post', async () => {
    const account = await tiktokAccount('mock-postiz-tiktok-2');
    try {
      const trend = await videoPost(account, 'Refused [postiz-create:400]', {
        kind: 'trend',
        scheduledAt: null,
      });
      const refused = await owner.post(`/api/v1/variants/${trend.variantId}/send-to-tiktok`);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toBe(
        'Postiz refused to create the post (HTTP 400). Nothing was posted. Postiz said: Refused by the mock',
      );
      expect((await rowOf(trend.variantId))?.inboxSentAt).toBeNull();
    } finally {
      await withDb((db) => {
        db.update(schema.socialAccounts)
          .set({ postizIntegrationId: null })
          .where(eq(schema.socialAccounts.id, account))
          .run();
      });
    }
  });
});
