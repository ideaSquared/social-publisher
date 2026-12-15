import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_RULES, variantRemoval } from '@sp/contracts';
import type { PostDto, SocialAccountDto, TiktokPostSettings } from '@sp/contracts';
import {
  variantIsAutomatic,
  variantIsManual,
  variantModeOf,
  linkSelection,
} from '../src/accounts/publish-mode.js';
import type { AppEnv } from '../src/auth/middleware.js';
import { schema } from '../src/db/index.js';
import { toErrorResponse } from '../src/http/errors.js';
import { silentLogger } from '../src/logger.js';
import { createTiktokClient } from '../src/tiktok/client.js';
import { MOCK_TIKTOK_CLIENT_SECRET } from '../src/tiktok/config.js';
import { tiktokOAuthRoutes, TIKTOK_STATE_LIFETIME_MS } from '../src/tiktok/oauth-routes.js';
import { decryptTiktokToken, encryptTiktokToken } from '../src/tiktok/token-crypto.js';
import { createMockTiktok } from '../src/tiktok/mock-tiktok.js';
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

const SETTINGS: TiktokPostSettings = {
  privacyLevel: 'SELF_ONLY',
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercial: { enabled: false, yourBrand: false, brandedContent: false },
  consentGiven: true,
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
  orgId = await createOrganisation('TikTok http org');
  workspaceId = await createWorkspace(orgId, 'tiktok http ws');
  brandId = await createBrand(workspaceId, 'TikTok http brand');
  const a = await createUser('tth-alice', { organisationId: orgId, role: 'owner' });
  const e = await createUser('tth-editor', { organisationId: orgId, role: 'member' });
  const otherOrg = await createOrganisation('TikTok other org');
  const o = await createUser('tth-olga', { organisationId: otherOrg, role: 'owner' });
  await addWorkspaceMember(workspaceId, e.id, 'editor');
  alice = await new Client().signIn(a.email);
  editor = await new Client().signIn(e.email);
  outsider = await new Client().signIn(o.email);
});

async function newAccount(): Promise<string> {
  counter += 1;
  const response = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
    platform: 'tiktok',
    handle: `tth_${counter}`,
  });
  expect(response.status).toBe(201);
  return (response.body.account as SocialAccountDto).id;
}

/** Starts the login and follows it to the callback, as a browser would. Returns where it ends. */
async function connect(client: Client, accountId: string, mockCode?: string): Promise<string> {
  // Each account gets its own TikTok person unless the test names one with "@".
  const code = mockCode ?? 'mock-code';
  const person = code.includes('@')
    ? code
    : `${code}@p${accountId.replaceAll('-', '').slice(0, 12)}`;
  const query = `&mockCode=${encodeURIComponent(person)}`;
  const start = await client.getRedirect(
    `/api/v1/oauth/tiktok/start?accountId=${accountId}${query}`,
  );
  expect(start.status, JSON.stringify([start.body, start.headers.get('location')])).toBe(302);
  const callback = pathOf(start.headers.get('location'));
  const end = await client.getRedirect(callback);
  expect(end.status).toBe(302);
  return end.headers.get('location') ?? '';
}

/** The path and query of an address the app redirected to, for the next request. */
const pathOf = (location: string | null): string => {
  const url = new URL(location ?? '', ORIGIN);
  return `${url.pathname}${url.search}`;
};

/** The value, or a failed test when there is none. */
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

describe('connecting a TikTok account', () => {
  it('sends the person to TikTok with a state, and stores the login encrypted', async () => {
    const accountId = await newAccount();
    expect((await accountOf(accountId)).publishMode).toBe('manual');
    const end = await connect(alice, accountId);
    expect(end).toBe(`/accounts?account=${accountId}&tiktok=connected`);

    const dto = await accountOf(accountId);
    expect(dto.publishMode).toBe('automatic');
    expect(dto.connectionStatus).toBe('connected');
    expect(dto.tiktok).toMatchObject({
      state: 'connected',
      nickname: expect.stringContaining('Mock creator'),
      message: null,
      privateOnly: true,
    });
    // The login's own tokens are in no response.
    expect(JSON.stringify(dto)).not.toContain('mock-access');
    expect(JSON.stringify(dto)).not.toContain('mock-refresh');

    const stored = await withDb((db) =>
      db
        .select()
        .from(schema.tiktokConnections)
        .where(eq(schema.tiktokConnections.socialAccountId, accountId))
        .get(),
    );
    expect(stored?.accessTokenCiphertext).toMatch(/^v1\./);
    expect(stored?.accessTokenCiphertext).not.toContain('mock-access');
    expect(stored?.refreshTokenCiphertext).not.toContain('mock-refresh');
    expect(stored?.scopes).toBe('user.info.basic,video.publish');
    // It decrypts with the client secret, bound to this connection and to the kind of token.
    const plain = await decryptTiktokToken(
      must(stored).accessTokenCiphertext,
      MOCK_TIKTOK_CLIENT_SECRET,
      must(stored).id,
      'access',
    );
    expect(plain).toMatch(/^mock-access-/);
    await expect(
      decryptTiktokToken(
        must(stored).accessTokenCiphertext,
        MOCK_TIKTOK_CLIENT_SECRET,
        must(stored).id,
        'refresh',
      ),
    ).rejects.toThrow();
  });

  it('takes the authorize address from TikTok’s documentation when it is not the stand-in', async () => {
    const accountId = await newAccount();
    const result = await inApp(async (app) => {
      const user = app.db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, 'tth-alice@example.test'))
        .get();
      const api = new Hono<AppEnv>();
      api.use(async (c, next) => {
        if (user !== undefined) c.set('user', user);
        await next();
      });
      api.route(
        '/',
        tiktokOAuthRoutes({
          db: app.db,
          logger: silentLogger,
          config: { clientKey: 'sbawn_key', clientSecret: 'secret' },
          client: createTiktokClient({ fetch: createMockTiktok().fetch }),
          mock: false,
        }),
      );
      const root = new Hono<AppEnv>();
      root.route('/api/v1', api);
      const response = await root.fetch(
        new Request(`${ORIGIN}/api/v1/oauth/tiktok/start?accountId=${accountId}`),
      );
      return response.headers.get('location') ?? '';
    });
    const url = new URL(result);
    expect(`${url.origin}${url.pathname}`).toBe('https://www.tiktok.com/v2/auth/authorize/');
    expect(url.searchParams.get('client_key')).toBe('sbawn_key');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('user.info.basic,video.publish');
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/oauth/tiktok/callback`);
    expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    // No PKCE for web, as TikTok documents it.
    expect(url.searchParams.has('code_challenge')).toBe(false);
  });

  it('says TikTok is not configured, literally, when there is no client secret', async () => {
    const accountId = await newAccount();
    const location = await inApp(async (app) => {
      const user = app.db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, 'tth-alice@example.test'))
        .get();
      const api = new Hono<AppEnv>();
      api.use(async (c, next) => {
        if (user !== undefined) c.set('user', user);
        await next();
      });
      api.route(
        '/',
        tiktokOAuthRoutes({
          db: app.db,
          logger: silentLogger,
          config: { clientKey: 'key', clientSecret: undefined },
          client: createTiktokClient({ fetch: createMockTiktok().fetch }),
          mock: false,
        }),
      );
      const root = new Hono<AppEnv>();
      root.route('/api/v1', api);
      root.onError((error, c) => toErrorResponse(error, c, silentLogger));
      const response = await root.fetch(
        new Request(`${ORIGIN}/api/v1/oauth/tiktok/start?accountId=${accountId}`),
      );
      return response.headers.get('location');
    });
    expect(location).toBe(`/accounts?account=${accountId}&tiktok=not_configured`);
  });

  it('uses each state once, and refuses a stale or another person’s', async () => {
    const accountId = await newAccount();
    const start = await alice.getRedirect(`/api/v1/oauth/tiktok/start?accountId=${accountId}`);
    const callback = pathOf(start.headers.get('location'));
    // Another signed-in person cannot use it up.
    const stolen = await outsider.getRedirect(callback);
    expect(stolen.headers.get('location')).toBe('/accounts?tiktok=state_invalid');
    // The person it was issued to can, once.
    const used = await alice.getRedirect(callback);
    expect(used.headers.get('location')).toBe(`/accounts?account=${accountId}&tiktok=connected`);
    const again = await alice.getRedirect(callback);
    expect(again.headers.get('location')).toBe('/accounts?tiktok=state_invalid');

    // Past its ten minutes.
    const second = await alice.getRedirect(`/api/v1/oauth/tiktok/start?accountId=${accountId}`);
    await withDb((db) => {
      db.update(schema.tiktokOauthStates)
        .set({ expiresAt: new Date(Date.now() - TIKTOK_STATE_LIFETIME_MS) })
        .run();
    });
    const late = await alice.getRedirect(pathOf(second.headers.get('location')));
    expect(late.headers.get('location')).toBe('/accounts?tiktok=state_invalid');
    // Nothing at all, or nonsense.
    expect(
      (await alice.getRedirect('/api/v1/oauth/tiktok/callback?code=x')).headers.get('location'),
    ).toBe('/accounts?tiktok=state_invalid');
    expect(
      (await alice.getRedirect('/api/v1/oauth/tiktok/callback?code=x&state=nonsense')).headers.get(
        'location',
      ),
    ).toBe('/accounts?tiktok=state_invalid');
  });

  it('answers with a fixed word for each way the login can end, never text from TikTok', async () => {
    const a = await newAccount();
    expect(await connect(alice, a, 'mock-code+badcode')).toBe(
      `/accounts?account=${a}&tiktok=exchange_failed`,
    );
    expect(await connect(alice, a, 'mock-code+nopost')).toBe(
      `/accounts?account=${a}&tiktok=scope_missing`,
    );
    // The person says no on TikTok's page.
    const start = await alice.getRedirect(`/api/v1/oauth/tiktok/start?accountId=${a}`);
    const state = new URL(start.headers.get('location') ?? '', ORIGIN).searchParams.get('state');
    const denied = await alice.getRedirect(
      `/api/v1/oauth/tiktok/callback?error=access_denied&error_description=secret%20words&state=${state}`,
    );
    expect(denied.headers.get('location')).toBe(`/accounts?account=${a}&tiktok=denied`);
    // Nothing was stored by any of those.
    expect((await accountOf(a)).tiktok).toBeNull();
  });

  it('connects one TikTok person to one account only', async () => {
    const first = await newAccount();
    const second = await newAccount();
    expect(await connect(alice, first, 'mock-code@shared')).toContain('tiktok=connected');
    expect(await connect(alice, second, 'mock-code@shared')).toBe(
      `/accounts?account=${second}&tiktok=already_used`,
    );
    expect((await accountOf(second)).tiktok).toBeNull();
    // Connecting the same account again is Reconnect, and replaces the login.
    expect(await connect(alice, first, 'mock-code@shared')).toContain('tiktok=connected');
  });

  it('lets only a person who manages the account connect or disconnect it', async () => {
    const accountId = await newAccount();
    const start = await editor.getRedirect(`/api/v1/oauth/tiktok/start?accountId=${accountId}`);
    expect(start.headers.get('location')).toBe('/accounts');
    const stranger = await outsider.getRedirect(
      `/api/v1/oauth/tiktok/start?accountId=${accountId}`,
    );
    expect(stranger.headers.get('location')).toBe('/accounts');
    await connect(alice, accountId);
    expect((await editor.delete(`/api/v1/accounts/${accountId}/tiktok`)).status).toBe(403);
    expect((await outsider.delete(`/api/v1/accounts/${accountId}/tiktok`)).status).toBe(404);
    expect((await anonymousStatus()).status).toBe(401);
  });

  it('says whether TikTok can be connected', async () => {
    const status = await alice.get('/api/v1/tiktok');
    // The test environment uses the stand-in TikTok, which has a made-up secret.
    expect(status.body).toEqual({ configured: true, mock: true });
  });
});

async function anonymousStatus() {
  return new Client().get('/api/v1/tiktok');
}

describe('encrypting the tokens', () => {
  it('round-trips, and refuses a value moved to another row, another kind or another secret', async () => {
    const cipher = await encryptTiktokToken('the-token', 'secret-a', 'conn-1', 'access');
    expect(cipher).toMatch(/^v1\.[\w-]+\.[\w-]+$/);
    expect(cipher).not.toContain('the-token');
    expect(await decryptTiktokToken(cipher, 'secret-a', 'conn-1', 'access')).toBe('the-token');
    await expect(decryptTiktokToken(cipher, 'secret-a', 'conn-2', 'access')).rejects.toThrow();
    await expect(decryptTiktokToken(cipher, 'secret-a', 'conn-1', 'refresh')).rejects.toThrow();
    await expect(decryptTiktokToken(cipher, 'secret-b', 'conn-1', 'access')).rejects.toThrow();
    await expect(decryptTiktokToken('v2.a.b', 'secret-a', 'conn-1', 'access')).rejects.toThrow();
    // A new random value each time.
    expect(await encryptTiktokToken('the-token', 'secret-a', 'conn-1', 'access')).not.toBe(cipher);
  });
});

describe('creator info and disconnecting', () => {
  it('reads who the account is and what it may do, from TikTok, for the composer', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId, 'mock-code+public');
    const response = await alice.get(`/api/v1/accounts/${accountId}/tiktok/creator-info`);
    expect(response.status).toBe(200);
    expect(response.body.creator).toMatchObject({
      privacyOptions: [
        'SELF_ONLY',
        'FOLLOWER_OF_CREATOR',
        'MUTUAL_FOLLOW_FRIENDS',
        'PUBLIC_TO_EVERYONE',
      ],
      privateOnly: false,
      maxVideoDurationSec: 600,
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await accountOf(accountId)).tiktok?.privateOnly).toBe(false);
  });

  it('says so, with TikTok’s reason, when TikTok will not give creator info', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId, 'mock-code+private');
    const response = await alice.get(`/api/v1/accounts/${accountId}/tiktok/creator-info`);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('about 15');
  });

  it('refuses creator info for an account that is not connected, and for another platform', async () => {
    const accountId = await newAccount();
    const response = await alice.get(`/api/v1/accounts/${accountId}/tiktok/creator-info`);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('not connected');
    const instagram = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
      platform: 'instagram',
      handle: 'tth_ig',
    });
    expect(
      (await alice.get(`/api/v1/accounts/${instagram.body.account.id}/tiktok/creator-info`)).status,
    ).toBe(409);
  });

  it('disconnects: asks TikTok to revoke, forgets the login, and goes back to being posted by hand', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const revokedBefore = await inApp((app) => app.mockTiktok?.revokedCount() ?? 0);
    const response = await alice.delete(`/api/v1/accounts/${accountId}/tiktok`);
    expect(response.status).toBe(200);
    expect(response.body.account).toMatchObject({
      publishMode: 'manual',
      connectionStatus: 'not_connected',
      tiktok: null,
    });
    expect(await inApp((app) => app.mockTiktok?.revokedCount() ?? 0)).toBe(revokedBefore + 1);
    const rows = await withDb((db) =>
      db
        .select()
        .from(schema.tiktokConnections)
        .where(eq(schema.tiktokConnections.socialAccountId, accountId))
        .all(),
    );
    expect(rows).toEqual([]);
    // Repeating it is harmless.
    expect((await alice.delete(`/api/v1/accounts/${accountId}/tiktok`)).status).toBe(200);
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
        { socialAccountId: accountId, caption: 'c', scheduledAt: FUTURE, tiktok: SETTINGS },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const refused = await alice.delete(`/api/v1/accounts/${accountId}/tiktok`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('scheduled or publishing');
  });

  it('marks the account as needing to be connected again when the stored login cannot be read', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    // As if the client secret had been swapped: the stored tokens no longer decrypt.
    await withDb((db) => {
      db.update(schema.tiktokConnections)
        .set({ accessTokenCiphertext: 'v1.AAAA.BBBB' })
        .where(eq(schema.tiktokConnections.socialAccountId, accountId))
        .run();
    });
    const response = await alice.get(`/api/v1/accounts/${accountId}/tiktok/creator-info`);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('Connect this account to TikTok again');
    const dto = await accountOf(accountId);
    expect(dto.connectionStatus).toBe('needs_attention');
    expect(dto.tiktok?.state).toBe('needs_attention');
    expect(dto.tiktok?.message).toContain('client secret has changed');
    // The account stays linked: its posts fail as "not connected", not silently by hand.
    expect(dto.publishMode).toBe('automatic');
  });
});

describe('posts to a TikTok account', () => {
  async function video() {
    return storeVideo(workspaceId);
  }

  it('is sent only videos: an image or text post stays by hand, a video is automatic', async () => {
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
    const clip = await video();
    const withVideo = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'Clip',
      videoAssetId: clip.id,
      variants: [
        { socialAccountId: accountId, caption: 'Clip', scheduledAt: FUTURE, tiktok: SETTINGS },
      ],
    });
    expect(withVideo.status, JSON.stringify(withVideo.body)).toBe(201);
    const variant = (withVideo.body.post as PostDto).variants[0];
    if (variant === undefined) throw new Error('No variant.');
    expect(variant.publishMode).toBe('automatic');
    expect(variant.tiktok).toEqual(SETTINGS);
  });

  it('is posted by hand, with no settings asked for, while the account is not connected', async () => {
    const accountId = await newAccount();
    const clip = await video();
    const saved = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'By hand',
      videoAssetId: clip.id,
      variants: [{ socialAccountId: accountId, caption: 'By hand', scheduledAt: FUTURE }],
    });
    expect(saved.status).toBe(201);
    expect((saved.body.post as PostDto).variants[0]?.publishMode).toBe('manual');
  });

  it('cannot be scheduled without the choices TikTok’s guidelines require, and says which', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const clip = await video();
    const base = {
      brandId,
      title: 'Settings',
      videoAssetId: clip.id,
    };
    const none = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      ...base,
      variants: [{ socialAccountId: accountId, caption: 'c', scheduledAt: FUTURE }],
    });
    expect(none.status).toBe(422);
    expect(JSON.stringify(none.body)).toContain('Choose who can view this TikTok post');
    // A draft needs none of it.
    const draft = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      ...base,
      variants: [{ socialAccountId: accountId, caption: 'c', scheduledAt: null }],
    });
    expect(draft.status).toBe(201);
    // Consent must be given.
    const noConsent = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      ...base,
      variants: [
        {
          socialAccountId: accountId,
          caption: 'c',
          scheduledAt: FUTURE,
          tiktok: { ...SETTINGS, consentGiven: false },
        },
      ],
    });
    expect(noConsent.status).toBe(400);
    // Commercial content switched on with nothing chosen, and branded content that is private.
    const commercial = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      ...base,
      variants: [
        {
          socialAccountId: accountId,
          caption: 'c',
          scheduledAt: FUTURE,
          tiktok: {
            ...SETTINGS,
            commercial: { enabled: true, yourBrand: false, brandedContent: false },
          },
        },
      ],
    });
    expect(commercial.status).toBe(422);
    expect(JSON.stringify(commercial.body)).toContain(
      'You need to indicate if your content promotes yourself, a third party, or both.',
    );
    const branded = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      ...base,
      variants: [
        {
          socialAccountId: accountId,
          caption: 'c',
          scheduledAt: FUTURE,
          tiktok: {
            ...SETTINGS,
            commercial: { enabled: true, yourBrand: false, brandedContent: true },
          },
        },
      ],
    });
    expect(branded.status).toBe(422);
    expect(JSON.stringify(branded.body)).toContain(
      'Branded content visibility cannot be set to private.',
    );
  });

  it('keeps the settings when a later save leaves them out, and clears them when told to', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const clip = await video();
    const first = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'Keep',
      videoAssetId: clip.id,
      variants: [
        { socialAccountId: accountId, caption: 'c', scheduledAt: FUTURE, tiktok: SETTINGS },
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
    expect((resaved.body.post as PostDto).variants[0]?.tiktok).toEqual(SETTINGS);
    const cleared = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId,
      title: 'Keep',
      videoAssetId: clip.id,
      variants: [{ socialAccountId: accountId, caption: 'c', scheduledAt: null, tiktok: null }],
    });
    expect((cleared.body.post as PostDto).variants[0]?.tiktok).toBeNull();
  });

  it('cannot be deleted by the app: the person deletes it in TikTok, and the app says so', async () => {
    expect(variantRemoval('tiktok', 'automatic', 'any-id')).toBe('by_hand');
    expect(variantRemoval('instagram', 'automatic', 'any-id')).toBe('api');
    const accountId = await newAccount();
    await connect(alice, accountId);
    const clip = await video();
    const saved = await alice.post(`/api/v1/workspaces/${workspaceId}/posts`, {
      brandId,
      title: 'Delete',
      videoAssetId: clip.id,
      variants: [
        { socialAccountId: accountId, caption: 'c', scheduledAt: FUTURE, tiktok: SETTINGS },
      ],
    });
    const variant = (saved.body.post as PostDto).variants[0];
    if (variant === undefined) throw new Error('No variant.');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', externalPostId: 'pub-1', publishedAt: new Date() })
        .where(eq(schema.publicationVariants.id, variant.id))
        .run();
    });
    const reloaded = await alice.get(`/api/v1/posts/${(saved.body.post as PostDto).id}`);
    expect((reloaded.body.post as PostDto).variants[0]?.removal).toBe('by_hand');
    const check = await alice.post(`/api/v1/variants/${variant.id}/check`);
    expect(check.status).toBe(409);
    expect(check.body.error.message).toContain('cannot see TikTok');
    const del = await alice.post(`/api/v1/variants/${variant.id}/delete-from-platform`);
    expect(del.status).toBe(409);
    expect(del.body.error.message).toContain('TikTok');
  });

  it('is tested by a post-only test: without the person agreeing to delete it by hand and to TikTok’s consent line, it is refused in words', async () => {
    const accountId = await newAccount();
    await connect(alice, accountId);
    const bare = await alice.post('/api/v1/account-tests', { accountIds: [accountId] });
    expect(bare.status).toBe(201);
    expect(bare.body.tests).toEqual([]);
    expect(bare.body.refused).toHaveLength(1);
    expect(bare.body.refused[0].message).toContain('TikTok does not let the app delete posts');
    const noConsent = await alice.post('/api/v1/account-tests', {
      accountIds: [accountId],
      confirmManualDeletion: [accountId],
    });
    expect(noConsent.body.refused[0].message).toContain('Music Usage Confirmation');
    expect((await accountOf(accountId)).appDeletion).toBe('by_hand');
  });
});

describe('who posts: the predicate and its database twin agree for TikTok', () => {
  it('gives the same answer in code and in SQL for every combination', async () => {
    expect(PLATFORM_RULES.tiktok.videoOnly).toBe(true);
    for (const linked of [true, false]) {
      const accountId = await newAccount();
      if (linked) await connect(alice, accountId);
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
            .values({ workspaceId, postId: post.id, socialAccountId: accountId, caption: 'c' })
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
        const expected = linked && content.video ? 'automatic' : 'manual';
        expect(result.inCode, `${linked ? 'linked' : 'unlinked'} / ${content.name}`).toBe(expected);
        expect(result.inSqlAutomatic, `sql automatic: ${content.name}`).toBe(
          expected === 'automatic',
        );
        expect(result.inSqlManual, `sql manual: ${content.name}`).toBe(expected === 'manual');
      }
    }
  });
});
