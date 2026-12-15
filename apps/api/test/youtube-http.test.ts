import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_RULES, variantRemoval } from '@sp/contracts';
import type { PostDto, SocialAccountDto, YoutubePostSettings } from '@sp/contracts';
import {
  variantIsAutomatic,
  variantIsManual,
  variantModeOf,
  linkSelection,
} from '../src/accounts/publish-mode.js';
import type { AppEnv } from '../src/auth/middleware.js';
import { schema } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createYoutubeAccess } from '../src/youtube/access.js';
import { createYoutubeClient } from '../src/youtube/client.js';
import { MOCK_YOUTUBE_CLIENT_SECRET } from '../src/youtube/config.js';
import { youtubeOAuthRoutes, YOUTUBE_STATE_LIFETIME_MS } from '../src/youtube/oauth-routes.js';
import { msUntilQuotaReset } from '../src/youtube/quota.js';
import { decryptYoutubeToken, encryptYoutubeToken } from '../src/youtube/token-crypto.js';
import { createMockYoutube } from '../src/youtube/mock-youtube.js';
import {
  Client,
  ORIGIN,
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';
import { storeVideo } from './video-helpers.js';

const SETTINGS: YoutubePostSettings = {
  title: 'A title',
  visibility: 'public',
  madeForKids: false,
  categoryId: '22',
  tags: [],
  notifySubscribers: true,
};
const FUTURE = '2099-05-01T09:00:00.000Z';

let orgId = '';
let workspaceId = '';
let brandId = '';
let alice: Client;
let editor: Client;
let outsider: Client;
let counter = 0;

beforeAll(async () => {
  orgId = await createOrganisation('YouTube http org');
  workspaceId = await createWorkspace(orgId, 'youtube http ws');
  brandId = await createBrand(workspaceId, 'YouTube http brand');
  const a = await createUser('yth-alice', { organisationId: orgId, role: 'owner' });
  const e = await createUser('yth-editor', { organisationId: orgId, role: 'member' });
  const otherOrg = await createOrganisation('YouTube other org');
  const o = await createUser('yth-olga', { organisationId: otherOrg, role: 'owner' });
  await addWorkspaceMember(workspaceId, e.id, 'editor');
  alice = await new Client().signIn(a.email);
  editor = await new Client().signIn(e.email);
  outsider = await new Client().signIn(o.email);
});

async function newAccount(handle?: string): Promise<string> {
  counter += 1;
  const response = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
    platform: 'youtube',
    handle: handle ?? `yth_${counter}`,
  });
  expect(response.status).toBe(201);
  return (response.body.account as SocialAccountDto).id;
}

/** Starts the login and follows it to the callback, as a browser would. Returns where it ends. */
async function connect(client: Client, accountId: string, mockCode?: string): Promise<string> {
  const code = mockCode ?? 'mock-code';
  const person = code.includes('@')
    ? code
    : `${code}@p${accountId.replaceAll('-', '').slice(0, 12)}`;
  const start = await client.getRedirect(
    `/api/v1/oauth/youtube/start?accountId=${accountId}&mockCode=${encodeURIComponent(person)}`,
  );
  expect(start.status, JSON.stringify([start.body, start.headers.get('location')])).toBe(302);
  const end = await client.getRedirect(pathOf(start.headers.get('location')));
  expect(end.status).toBe(302);
  return end.headers.get('location') ?? '';
}

const pathOf = (location: string | null): string => {
  const url = new URL(location ?? '', ORIGIN);
  return `${url.pathname}${url.search}`;
};

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected a value.');
  return value;
}

const accountOf = async (accountId: string): Promise<SocialAccountDto> => {
  const list = await alice.get(`/api/v1/workspaces/${workspaceId}/accounts`);
  const found = (list.body.accounts as SocialAccountDto[]).find(
    (account) => account.id === accountId,
  );
  if (found === undefined) throw new Error('No such account in the list.');
  return found;
};

/** The start route, mounted with a real (not stand-in) configuration, to read the address it builds. */
async function realStart(
  accountId: string,
  config: { clientId: string | undefined; clientSecret: string | undefined },
): Promise<string | null> {
  return inApp(async (app) => {
    const user = app.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, 'yth-alice@example.test'))
      .get();
    const api = new Hono<AppEnv>();
    api.use(async (c, next) => {
      if (user !== undefined) c.set('user', user);
      await next();
    });
    api.route(
      '/',
      youtubeOAuthRoutes({
        db: app.db,
        logger: silentLogger,
        config,
        client: createYoutubeClient({ fetch: createMockYoutube().fetch }),
        mock: false,
      }),
    );
    const root = new Hono<AppEnv>();
    root.route('/api/v1', api);
    const response = await root.fetch(
      new Request(`${ORIGIN}/api/v1/oauth/youtube/start?accountId=${accountId}`),
    );
    return response.headers.get('location');
  });
}

describe('connecting a YouTube account', () => {
  it('stores the login encrypted and names the channel', async () => {
    const accountId = await newAccount();
    expect((await accountOf(accountId)).publishMode).toBe('manual');
    const end = await connect(alice, accountId, 'mock-code@u1');
    expect(end).toBe(`/accounts?account=${accountId}&youtube=connected`);

    const dto = await accountOf(accountId);
    expect(dto.publishMode).toBe('automatic');
    expect(dto.connectionStatus).toBe('connected');
    expect(dto.youtube).toMatchObject({
      state: 'connected',
      channelTitle: 'Mock Channel',
      channelHandle: 'mockchannel',
      message: null,
    });
    expect(JSON.stringify(dto)).not.toContain('mock-access');
    expect(JSON.stringify(dto)).not.toContain('mock-refresh');
    expect(dto.profileUrl).toBe('https://www.youtube.com/@mockchannel');

    const stored = await withDb((db) =>
      db
        .select()
        .from(schema.youtubeConnections)
        .where(eq(schema.youtubeConnections.socialAccountId, accountId))
        .get(),
    );
    expect(stored?.accessTokenCiphertext).toMatch(/^v1\./);
    expect(stored?.accessTokenCiphertext).not.toContain('mock-access');
    expect(stored?.refreshTokenCiphertext).not.toContain('mock-refresh');
    expect(stored?.scopes).toBe('https://www.googleapis.com/auth/youtube.force-ssl');
    const plain = await decryptYoutubeToken(
      must(stored).refreshTokenCiphertext,
      MOCK_YOUTUBE_CLIENT_SECRET,
      must(stored).id,
      'refresh',
    );
    expect(plain).toMatch(/^mock-refresh-/);
    await expect(
      decryptYoutubeToken(
        must(stored).refreshTokenCiphertext,
        MOCK_YOUTUBE_CLIENT_SECRET,
        must(stored).id,
        'access',
      ),
    ).rejects.toThrow();
  });

  it('builds the address Google documents: offline access, consent, the one scope, the exact callback', async () => {
    const accountId = await newAccount();
    const location = await realStart(accountId, { clientId: 'the-id', clientSecret: 'secret' });
    const url = new URL(location ?? '');
    expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('the-id');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/youtube.force-ssl');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent select_account');
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/oauth/youtube/callback`);
    expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(url.searchParams.has('include_granted_scopes')).toBe(false);
  });

  it('says YouTube is not configured, literally, when the client ID or secret is missing', async () => {
    const accountId = await newAccount();
    for (const config of [
      { clientId: '', clientSecret: 'secret' },
      { clientId: 'id', clientSecret: undefined },
    ]) {
      expect(await realStart(accountId, config)).toBe(
        `/accounts?account=${accountId}&youtube=not_configured`,
      );
    }
  });

  it('uses each state once, and refuses a stale or another person’s', async () => {
    const accountId = await newAccount();
    const start = await alice.getRedirect(
      `/api/v1/oauth/youtube/start?accountId=${accountId}&mockCode=mock-code@states`,
    );
    const callback = pathOf(start.headers.get('location'));
    const stolen = await outsider.getRedirect(callback);
    expect(stolen.headers.get('location')).toBe('/accounts?youtube=state_invalid');
    const used = await alice.getRedirect(callback);
    expect(used.headers.get('location')).toBe(`/accounts?account=${accountId}&youtube=connected`);
    const again = await alice.getRedirect(callback);
    expect(again.headers.get('location')).toBe('/accounts?youtube=state_invalid');

    const second = await alice.getRedirect(`/api/v1/oauth/youtube/start?accountId=${accountId}`);
    await withDb((db) => {
      db.update(schema.youtubeOauthStates)
        .set({ expiresAt: new Date(Date.now() - YOUTUBE_STATE_LIFETIME_MS) })
        .run();
    });
    const late = await alice.getRedirect(pathOf(second.headers.get('location')));
    expect(late.headers.get('location')).toBe('/accounts?youtube=state_invalid');
    expect(
      (await alice.getRedirect('/api/v1/oauth/youtube/callback?code=x')).headers.get('location'),
    ).toBe('/accounts?youtube=state_invalid');
  });

  it('stores only the hash of the state', async () => {
    const accountId = await newAccount();
    const start = await alice.getRedirect(`/api/v1/oauth/youtube/start?accountId=${accountId}`);
    const state = new URL(start.headers.get('location') ?? '', ORIGIN).searchParams.get('state');
    const rows = await withDb((db) => db.select().from(schema.youtubeOauthStates).all());
    expect(rows.some((row) => row.id === state)).toBe(false);
    expect(rows.length).toBeGreaterThan(0);
  });

  it('answers with a fixed word for each way the login can end, never text from Google', async () => {
    const a = await newAccount();
    expect(await connect(alice, a, 'mock-code+badcode')).toBe(
      `/accounts?account=${a}&youtube=exchange_failed`,
    );
    expect(await connect(alice, a, 'mock-code+noscope')).toBe(
      `/accounts?account=${a}&youtube=scope_missing`,
    );
    expect(await connect(alice, a, 'mock-code+norefresh')).toBe(
      `/accounts?account=${a}&youtube=no_refresh_token`,
    );
    expect(await connect(alice, a, 'mock-code+nochannel')).toBe(
      `/accounts?account=${a}&youtube=no_channel`,
    );
    expect(await connect(alice, a, 'mock-code+twochannels')).toBe(
      `/accounts?account=${a}&youtube=several_channels`,
    );
    const start = await alice.getRedirect(`/api/v1/oauth/youtube/start?accountId=${a}`);
    const state = new URL(start.headers.get('location') ?? '', ORIGIN).searchParams.get('state');
    const denied = await alice.getRedirect(
      `/api/v1/oauth/youtube/callback?error=access_denied&state=${state}`,
    );
    expect(denied.headers.get('location')).toBe(`/accounts?account=${a}&youtube=denied`);
    expect((await accountOf(a)).youtube).toBeNull();
  });

  it('picks the channel whose handle is the account’s own when the login has several', async () => {
    const accountId = await newAccount('mockother');
    expect(await connect(alice, accountId, 'mock-code+twochannels@many')).toBe(
      `/accounts?account=${accountId}&youtube=connected`,
    );
    expect((await accountOf(accountId)).youtube?.channelHandle).toBe('mockother');
  });

  it('connects one channel to one account only', async () => {
    const first = await newAccount();
    const second = await newAccount();
    expect(await connect(alice, first, 'mock-code@shared')).toContain('youtube=connected');
    expect(await connect(alice, second, 'mock-code@shared')).toBe(
      `/accounts?account=${second}&youtube=already_used`,
    );
    expect((await accountOf(second)).youtube).toBeNull();
    expect(await connect(alice, first, 'mock-code@shared')).toContain('youtube=connected');
  });

  it('lets only a person who manages the account connect or disconnect it', async () => {
    const accountId = await newAccount();
    const start = await editor.getRedirect(`/api/v1/oauth/youtube/start?accountId=${accountId}`);
    expect(start.headers.get('location')).toBe('/accounts');
    const stranger = await outsider.getRedirect(
      `/api/v1/oauth/youtube/start?accountId=${accountId}`,
    );
    expect(stranger.headers.get('location')).toBe('/accounts');
    await connect(alice, accountId);
    expect((await editor.delete(`/api/v1/accounts/${accountId}/youtube`)).status).toBe(403);
    expect((await outsider.delete(`/api/v1/accounts/${accountId}/youtube`)).status).toBe(404);
    expect((await new Client().get('/api/v1/youtube')).status).toBe(401);
  });

  it('says whether YouTube can be connected', async () => {
    expect((await alice.get('/api/v1/youtube')).body).toEqual({ configured: true, mock: true });
  });
});

describe('encrypting the tokens', () => {
  it('round-trips, and refuses a value moved to another row, another kind or another secret', async () => {
    const cipher = await encryptYoutubeToken('the-token', 'secret-a', 'conn-1', 'access');
    expect(cipher).toMatch(/^v1\.[\w-]+\.[\w-]+$/);
    expect(cipher).not.toContain('the-token');
    expect(await decryptYoutubeToken(cipher, 'secret-a', 'conn-1', 'access')).toBe('the-token');
    await expect(decryptYoutubeToken(cipher, 'secret-a', 'conn-2', 'access')).rejects.toThrow();
    await expect(decryptYoutubeToken(cipher, 'secret-a', 'conn-1', 'refresh')).rejects.toThrow();
    await expect(decryptYoutubeToken(cipher, 'secret-b', 'conn-1', 'access')).rejects.toThrow();
    expect(await encryptYoutubeToken('the-token', 'secret-a', 'conn-1', 'access')).not.toBe(cipher);
  });
});

describe('keeping the login fresh', () => {
  it('refreshes before the token runs out, one refresh at a time per account', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId, 'mock-code+shorttoken');
    const mock = createMockYoutube();
    // The stand-in held by the app issued the login; a separate one is used to count refreshes
    // here, so the stored tokens are re-issued by it after the app's own are replaced below.
    const counted = await inApp(async (app) => {
      const login = createMockYoutube();
      const client = createYoutubeClient({ fetch: login.fetch });
      const exchanged = await client.exchangeCode(
        { clientId: 'id', clientSecret: MOCK_YOUTUBE_CLIENT_SECRET },
        'mock-code+shorttoken@lock',
        'https://x/callback',
      );
      if (!exchanged.ok || exchanged.data.refreshToken === null) throw new Error('no login');
      const connection = app.db
        .select()
        .from(schema.youtubeConnections)
        .where(eq(schema.youtubeConnections.socialAccountId, accountId))
        .get();
      if (connection === undefined) throw new Error('no connection');
      app.db
        .update(schema.youtubeConnections)
        .set({
          accessTokenCiphertext: await encryptYoutubeToken(
            exchanged.data.accessToken,
            MOCK_YOUTUBE_CLIENT_SECRET,
            connection.id,
            'access',
          ),
          refreshTokenCiphertext: await encryptYoutubeToken(
            exchanged.data.refreshToken,
            MOCK_YOUTUBE_CLIENT_SECRET,
            connection.id,
            'refresh',
          ),
          accessExpiresAt: new Date(Date.now() + 30_000),
        })
        .where(eq(schema.youtubeConnections.id, connection.id))
        .run();
      const access = createYoutubeAccess({
        db: app.db,
        client,
        youtube: () => ({ clientId: 'id', clientSecret: MOCK_YOUTUBE_CLIENT_SECRET }),
        logger: silentLogger,
      });
      // Five calls at once: the token has under five minutes left, so a refresh is due, once.
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          access.withToken(accountId, (token) => client.channels(token)),
        ),
      );
      return {
        refreshes: login.refreshCalls(),
        ok: results.every((r) => r.kind === 'reply' && r.reply.ok),
      };
    });
    expect(mock.refreshCalls()).toBe(0);
    expect(counted).toEqual({ refreshes: 1, ok: true });
  });

  it('marks the account as needing to be connected again when the stored login cannot be read', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    await withDb((db) => {
      db.update(schema.youtubeConnections)
        .set({ accessTokenCiphertext: 'v1.AAAA.BBBB' })
        .where(eq(schema.youtubeConnections.socialAccountId, accountId))
        .run();
    });
    await inApp(async (app) => {
      const access = createYoutubeAccess({
        db: app.db,
        client: createYoutubeClient({ fetch: createMockYoutube().fetch }),
        youtube: () => ({ clientId: 'id', clientSecret: MOCK_YOUTUBE_CLIENT_SECRET }),
        logger: silentLogger,
      });
      const result = await access.withToken(accountId, async () => ({
        ok: true as const,
        data: null,
      }));
      expect(result.kind).toBe('not_connected');
    });
    const dto = await accountOf(accountId);
    expect(dto.connectionStatus).toBe('needs_attention');
    expect(dto.youtube?.state).toBe('needs_attention');
    expect(dto.youtube?.message).toContain('client secret has changed');
    expect(dto.publishMode).toBe('automatic');
  });
});

describe('a refused refresh', () => {
  it.each([
    ['invalid_client', 401, { error: 'invalid_client' }, 'not_connected', 'connected'],
    ['an answer the app cannot read', 200, { nonsense: true }, 'retry', 'connected'],
    ['a server error', 503, { error: { message: 'down' } }, 'retry', 'connected'],
    ['invalid_grant', 400, { error: 'invalid_grant' }, 'not_connected', 'needs_attention'],
  ] as const)(
    'after %s, says %s and leaves the account %s',
    async (_name, status, body, kind, after) => {
      const accountId = await newAccount();
      await connect(alice, accountId);
      await withDb((db) => {
        db.update(schema.youtubeConnections)
          .set({ accessExpiresAt: new Date(Date.now() - 1000) })
          .where(eq(schema.youtubeConnections.socialAccountId, accountId))
          .run();
      });
      const result = await inApp(async (app) => {
        const client = createYoutubeClient({
          fetch: () =>
            Promise.resolve(
              new Response(JSON.stringify(body), {
                status,
                headers: { 'Content-Type': 'application/json' },
              }),
            ),
        });
        const access = createYoutubeAccess({
          db: app.db,
          client,
          youtube: () => ({ clientId: 'id', clientSecret: MOCK_YOUTUBE_CLIENT_SECRET }),
          logger: silentLogger,
        });
        return access.withToken(accountId, (token) => client.channels(token));
      });
      expect(result.kind).toBe(kind);
      if (_name === 'invalid_client' && result.kind === 'not_connected') {
        expect(result.message).toContain('YOUTUBE_CLIENT_SECRET');
      }
      expect((await accountOf(accountId)).connectionStatus).toBe(after);
    },
  );
});

describe('disconnecting', () => {
  it('asks Google to revoke, forgets the login, and goes back to being posted by hand', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const revokedBefore = await inApp((app) => app.mockYoutube?.revokedCount() ?? 0);
    const response = await alice.delete(`/api/v1/accounts/${accountId}/youtube`);
    expect(response.status).toBe(200);
    expect(response.body.account).toMatchObject({
      publishMode: 'manual',
      connectionStatus: 'not_connected',
      youtube: null,
    });
    expect(await inApp((app) => app.mockYoutube?.revokedCount() ?? 0)).toBe(revokedBefore + 1);
    const rows = await withDb((db) =>
      db
        .select()
        .from(schema.youtubeConnections)
        .where(eq(schema.youtubeConnections.socialAccountId, accountId))
        .all(),
    );
    expect(rows).toEqual([]);
    expect((await alice.delete(`/api/v1/accounts/${accountId}/youtube`)).status).toBe(200);
  });

  it('refuses to disconnect while a post is scheduled for the account', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const video = await storeVideo(workspaceId);
    const saved = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'Waiting',
      videoAssetId: video.id,
      variants: [
        { socialAccountId: accountId, caption: 'c', scheduledAt: FUTURE, youtube: SETTINGS },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const refused = await alice.delete(`/api/v1/accounts/${accountId}/youtube`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('scheduled or publishing');
  });
});

describe('posts to a YouTube account', () => {
  it('is sent only videos: text stays by hand, a video is automatic', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const text = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'Words',
      mediaAssetIds: [],
      variants: [{ socialAccountId: accountId, caption: 'Words only', scheduledAt: FUTURE }],
    });
    expect(text.status).toBe(201);
    expect((text.body.post as PostDto).variants[0]?.publishMode).toBe('manual');
    const clip = await storeVideo(workspaceId);
    const withVideo = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'Clip',
      videoAssetId: clip.id,
      variants: [
        { socialAccountId: accountId, caption: 'Clip', scheduledAt: FUTURE, youtube: SETTINGS },
      ],
    });
    expect(withVideo.status, JSON.stringify(withVideo.body)).toBe(201);
    const variant = must((withVideo.body.post as PostDto).variants[0]);
    expect(variant.publishMode).toBe('automatic');
    expect(variant.youtube).toEqual(SETTINGS);
  });

  it('is posted by hand, with no settings asked for, while the account is not connected', async () => {
    const accountId = await newAccount();
    const clip = await storeVideo(workspaceId);
    const saved = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'By hand',
      videoAssetId: clip.id,
      variants: [{ socialAccountId: accountId, caption: 'By hand', scheduledAt: FUTURE }],
    });
    expect(saved.status).toBe(201);
    expect((saved.body.post as PostDto).variants[0]?.publishMode).toBe('manual');
  });

  it('cannot be scheduled without answering made for kids, and each rule is checked', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const clip = await storeVideo(workspaceId);
    const base = { brandId, title: 'Settings', videoAssetId: clip.id };
    const save = (youtube: unknown, caption = 'c', scheduledAt: string | null = FUTURE) =>
      alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
        ...base,
        variants: [
          {
            socialAccountId: accountId,
            caption,
            scheduledAt,
            ...(youtube === undefined ? {} : { youtube }),
          },
        ],
      });
    const none = await save(undefined);
    expect(none.status).toBe(422);
    expect(JSON.stringify(none.body)).toContain('made for kids');
    expect((await save(undefined, 'c', null)).status).toBe(201);
    // Made for kids has no default: it must be true or false.
    expect((await save({ ...SETTINGS, madeForKids: null })).status).toBe(400);
    expect((await save({ ...SETTINGS, title: '' })).status).toBe(400);
    expect((await save({ ...SETTINGS, title: 'x'.repeat(101) })).status).toBe(400);
    expect((await save({ ...SETTINGS, title: 'a < b' })).status).toBe(400);
    expect((await save({ ...SETTINGS, visibility: 'friends' })).status).toBe(400);
    expect((await save({ ...SETTINGS, categoryId: '9999' })).status).toBe(400);
    const tags = await save({
      ...SETTINGS,
      tags: Array.from({ length: 30 }, () => 'x'.repeat(30)),
    });
    expect(tags.status).toBe(422);
    expect(JSON.stringify(tags.body)).toContain('tags add up');
    const angle = await save(SETTINGS, 'a > b');
    expect(angle.status).toBe(422);
    expect(JSON.stringify(angle.body)).toContain('< or >');
    expect((await save(SETTINGS)).status).toBe(201);
  });

  it('keeps the settings when a later save leaves them out, and clears them when told to', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const clip = await storeVideo(workspaceId);
    const first = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'Keep',
      videoAssetId: clip.id,
      variants: [
        { socialAccountId: accountId, caption: 'c', scheduledAt: FUTURE, youtube: SETTINGS },
      ],
    });
    const post = first.body.post as PostDto;
    const resaved = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId,
      title: 'Keep',
      videoAssetId: clip.id,
      variants: [{ socialAccountId: accountId, caption: 'new caption', scheduledAt: FUTURE }],
    });
    expect(resaved.status, JSON.stringify(resaved.body)).toBe(200);
    expect((resaved.body.post as PostDto).variants[0]?.youtube).toEqual(SETTINGS);
    const cleared = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId,
      title: 'Keep',
      videoAssetId: clip.id,
      variants: [{ socialAccountId: accountId, caption: 'c', scheduledAt: null, youtube: null }],
    });
    expect((cleared.body.post as PostDto).variants[0]?.youtube).toBeNull();
  });

  it('can be checked and deleted by the app once published', async () => {
    expect(variantRemoval('youtube', 'automatic', 'any-id')).toBe('api');
    expect(variantRemoval('youtube', 'manual', 'any-id')).toBe('by_hand');
    expect((await accountOf(await newAccount())).appDeletion).toBe('by_hand');
    const accountId = await newAccount();
    await connect(alice, accountId);
    expect((await accountOf(accountId)).appDeletion).toBe('app');
  });
});

describe('the daily quota reset', () => {
  it('is the next midnight in Pacific time, never more than a day away', () => {
    // 2026-12-15 20:00 UTC is 12:00 in Los Angeles: 12 hours to go (plus the margin).
    const noon = new Date('2026-12-15T20:00:00Z');
    expect(msUntilQuotaReset(noon)).toBe(12 * 3600_000 + 2 * 60_000);
    // 08:00 UTC is exactly midnight in winter: a whole day.
    expect(msUntilQuotaReset(new Date('2026-12-15T08:00:00Z'))).toBe(24 * 3600_000 + 2 * 60_000);
    // In summer midnight in Los Angeles is 07:00 UTC, so 06:00 UTC is one hour before it.
    expect(msUntilQuotaReset(new Date('2026-07-15T06:00:00Z'))).toBe(3600_000 + 2 * 60_000);
  });
});

describe('who posts: the predicate and its database twin agree for YouTube', () => {
  it('gives the same answer in code and in SQL for every combination', async () => {
    expect(PLATFORM_RULES.youtube.videoOnly).toBe(true);
    for (const linked of [true, false]) {
      const accountId = await newAccount();
      if (linked) await connect(alice, accountId);
      for (const handled of [false, true])
        for (const content of [
          { name: 'video', video: true, format: null, images: 0 },
          { name: 'video format, none stored', video: false, format: 'video', images: 0 },
          { name: 'text', video: false, format: 'text', images: 0 },
          { name: 'one image', video: false, format: 'card', images: 1 },
          { name: 'three images', video: false, format: 'carousel', images: 3 },
        ] as const) {
          const result = await withDb((db) => {
            const post = db
              .insert(schema.posts)
              .values({
                workspaceId,
                organisationId: orgId,
                brandId,
                title: content.name,
                format: content.format,
              })
              .returning()
              .get();
            const variant = db
              .insert(schema.publicationVariants)
              .values({
                workspaceId,
                postId: post.id,
                socialAccountId: accountId,
                caption: 'c',
                handledOutside: handled,
              })
              .returning()
              .get();
            if (content.video) {
              const asset = db
                .insert(schema.mediaAssets)
                .values({
                  workspaceId,
                  filename: 'v.mp4',
                  storageKey: `${workspaceId}/${crypto.randomUUID()}.mp4`,
                  mimeType: 'video/mp4',
                  fileSize: 10,
                  width: 1080,
                  height: 1920,
                  kind: 'video',
                })
                .returning()
                .get();
              db.insert(schema.postMedia)
                .values({ postId: post.id, mediaAssetId: asset.id, position: 0, role: 'video' })
                .run();
            }
            const account = db
              .select({ platform: schema.socialAccounts.platform, ...linkSelection })
              .from(schema.socialAccounts)
              .where(eq(schema.socialAccounts.id, accountId))
              .get();
            if (account === undefined) throw new Error('No account.');
            const inCode = variantModeOf(
              account,
              content.format,
              content.images,
              null,
              content.video,
              handled,
            );
            const inSqlAutomatic =
              db
                .select({ id: schema.publicationVariants.id })
                .from(schema.publicationVariants)
                .where(eq(schema.publicationVariants.id, variant.id))
                .all().length > 0 &&
              db
                .select({ id: schema.publicationVariants.id })
                .from(schema.publicationVariants)
                .where(variantIsAutomatic(db))
                .all()
                .some((row) => row.id === variant.id);
            const inSqlManual = db
              .select({ id: schema.publicationVariants.id })
              .from(schema.publicationVariants)
              .where(variantIsManual(db))
              .all()
              .some((row) => row.id === variant.id);
            return { inCode, inSqlAutomatic, inSqlManual };
          });
          // A variant recorded as handled outside the app is never published by it.
          const expected = linked && content.video && !handled ? 'automatic' : 'manual';
          const label = `${linked ? 'linked' : 'unlinked'} / ${handled ? 'handled outside' : 'app'} / ${content.name}`;
          expect(result.inCode, label).toBe(expected);
          expect(result.inSqlAutomatic, `sql automatic: ${label}`).toBe(expected === 'automatic');
          expect(result.inSqlManual, `sql manual: ${label}`).toBe(expected === 'manual');
        }
    }
  });
});
