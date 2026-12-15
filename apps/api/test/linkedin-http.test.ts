import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  LINKEDIN_RECONNECT_MESSAGE,
  PLATFORM_RULES,
  variantPublishMode,
  variantRemoval,
} from '@sp/contracts';
import type { LinkedinOverviewDto, PostDto, SocialAccountDto } from '@sp/contracts';
import {
  linkSelection,
  variantIsAutomatic,
  variantIsManual,
  variantModeOf,
} from '../src/accounts/publish-mode.js';
import type { AppEnv } from '../src/auth/middleware.js';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { createLinkedinAccess } from '../src/linkedin/access.js';
import { createLinkedInClient } from '../src/linkedin/client.js';
import { MOCK_LINKEDIN_CLIENT_SECRET } from '../src/linkedin/config.js';
import { createMockLinkedin } from '../src/linkedin/mock-linkedin.js';
import type { MockLinkedin } from '../src/linkedin/mock-linkedin.js';
import { linkedinOAuthRoutes } from '../src/linkedin/oauth-routes.js';
import { decryptLinkedinToken } from '../src/linkedin/token-crypto.js';
import { silentLogger } from '../src/logger.js';
import { createR2VideoStorage } from '../src/media/video-storage.js';
import { publishVariant } from '../src/publishing/engine.js';
import type { PublishResult } from '../src/publishing/engine.js';
import { createLinkedInProvider } from '../src/publishing/linkedin-provider.js';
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

const FUTURE = '2099-05-01T09:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;

const ids = { org: '', ws: '', brand: '', otherOrg: '', otherWs: '', otherBrand: '' };
let alice: Client;
let editor: Client;
let outsider: Client;
let olga: Client;

beforeAll(async () => {
  ids.org = await createOrganisation('LinkedIn http org');
  ids.ws = await createWorkspace(ids.org, 'linkedin http ws');
  ids.brand = await createBrand(ids.ws, 'LinkedIn http brand');
  const a = await createUser('lih-alice', { organisationId: ids.org, role: 'owner' });
  const e = await createUser('lih-editor', { organisationId: ids.org, role: 'member' });
  await addWorkspaceMember(ids.ws, e.id, 'admin');
  ids.otherOrg = await createOrganisation('LinkedIn other org');
  ids.otherWs = await createWorkspace(ids.otherOrg, 'linkedin other ws');
  ids.otherBrand = await createBrand(ids.otherWs, 'LinkedIn other brand');
  const o = await createUser('lih-olga', { organisationId: ids.otherOrg, role: 'owner' });
  alice = await new Client().signIn(a.email);
  editor = await new Client().signIn(e.email);
  outsider = await new Client().signIn(o.email);
  olga = outsider;
});

const base = (organisationId = ids.org) => `/api/v1/organisations/${organisationId}/linkedin`;

async function newAccount(
  handle: string,
  profileUrl?: string,
  brandId = ids.brand,
  client = alice,
): Promise<string> {
  const response = await client.post(`/api/v1/brands/${brandId}/accounts`, {
    platform: 'linkedin',
    handle,
    ...(profileUrl === undefined ? {} : { profileUrl }),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return (response.body.account as SocialAccountDto).id;
}

const pathOf = (location: string | null): string => {
  const url = new URL(location ?? '', ORIGIN);
  return `${url.pathname}${url.search}`;
};

/** Starts the login and follows it to the callback, as a browser would. Returns where it ends. */
async function connect(
  client: Client = alice,
  mockCode = 'mock-code',
  organisationId = ids.org,
): Promise<string> {
  const start = await client.getRedirect(
    `/api/v1/oauth/linkedin/start?organisationId=${organisationId}&mockCode=${encodeURIComponent(mockCode)}`,
  );
  expect(start.status).toBe(302);
  const location = start.headers.get('location') ?? '';
  if (!location.includes('/oauth/linkedin/callback')) return location;
  const end = await client.getRedirect(pathOf(location));
  expect(end.status).toBe(302);
  return end.headers.get('location') ?? '';
}

async function overview(client: Client = alice): Promise<LinkedinOverviewDto> {
  const response = await client.get(base());
  expect(response.status).toBe(200);
  return response.body.overview as LinkedinOverviewDto;
}

async function accountOf(accountId: string): Promise<SocialAccountDto> {
  const list = await alice.get(`/api/v1/accounts`);
  const found = (list.body.accounts as SocialAccountDto[]).find((item) => item.id === accountId);
  if (found === undefined) throw new Error('No such account.');
  return found;
}

const pageId = (view: LinkedinOverviewDto, vanity: string): string =>
  view.pages.find((page) => page.vanityName === vanity)?.id ?? '';

/** The start route mounted with a real (not stand-in) configuration, to read the address it builds. */
async function realStart(config: {
  clientId: string | undefined;
  clientSecret: string | undefined;
}): Promise<string | null> {
  return inApp(async (app) => {
    const user = app.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, 'lih-alice@example.test'))
      .get();
    const api = new Hono<AppEnv>();
    api.use(async (c, next) => {
      if (user !== undefined) c.set('user', user);
      await next();
    });
    api.route(
      '/',
      linkedinOAuthRoutes({
        db: app.db,
        logger: silentLogger,
        config,
        client: createLinkedInClient({ fetch: createMockLinkedin().fetch }),
        mock: false,
      }),
    );
    const root = new Hono<AppEnv>();
    root.route('/api/v1', api);
    const response = await root.fetch(
      new Request(`${ORIGIN}/api/v1/oauth/linkedin/start?organisationId=${ids.org}`),
    );
    return response.headers.get('location');
  });
}

describe('before LinkedIn approves the app', () => {
  it('posts every LinkedIn account by hand, and lists them as not linked', async () => {
    const accountId = await newAccount('beforeapproval');
    const dto = await accountOf(accountId);
    expect(dto.publishMode).toBe('manual');
    expect(dto.linkedin).toBeNull();
    expect(PLATFORM_RULES.linkedin.publishMode).toBe('either');
  });

  it('says LinkedIn is not configured, literally, when the client ID or secret is missing', async () => {
    for (const config of [
      { clientId: '', clientSecret: 'secret' },
      { clientId: 'id', clientSecret: undefined },
    ]) {
      expect(await realStart(config)).toBe('/accounts/linkedin?linkedin=not_configured');
    }
  });

  it('builds the address LinkedIn documents: the three scopes, the exact callback, a state', async () => {
    const location = await realStart({ clientId: 'the-id', clientSecret: 'secret' });
    const url = new URL(location ?? '');
    expect(`${url.origin}${url.pathname}`).toBe('https://www.linkedin.com/oauth/v2/authorization');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('the-id');
    expect(url.searchParams.get('scope')).toBe(
      'w_organization_social r_organization_social rw_organization_admin',
    );
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/oauth/linkedin/callback`);
    expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  });
});

describe('connecting LinkedIn', () => {
  it('stores the login encrypted, lists the pages and links accounts by their page name', async () => {
    const creatr = await newAccount('creatrgrid');
    const adopt = await newAccount(
      'adopt-dont-shop',
      'https://www.linkedin.com/showcase/adoptdontshopapp/',
    );
    const loose = await newAccount('somethingelse');
    expect(await connect()).toBe('/accounts/linkedin?linkedin=connected');

    const view = await overview();
    expect(view.connection).toMatchObject({ state: 'connected', refreshable: false });
    expect(view.pages.map((page) => [page.vanityName, page.kind])).toEqual([
      ['ideasquared', 'company'],
      ['adoptdontshopapp', 'showcase'],
      ['creatrgrid', 'showcase'],
      ['wellybootgames', 'showcase'],
    ]);
    expect(view.pages.find((page) => page.vanityName === 'creatrgrid')).toMatchObject({
      address: 'https://www.linkedin.com/showcase/creatrgrid/',
      assignment: { accountId: creatr },
    });
    expect(view.accounts.find((item) => item.accountId === loose)?.pageId).toBeNull();

    const linked = await accountOf(creatr);
    expect(linked.publishMode).toBe('automatic');
    expect(linked.connectionStatus).toBe('connected');
    expect(linked.linkedin).toMatchObject({
      state: 'connected',
      pageName: 'CreatrGrid',
      kind: 'showcase',
    });
    expect(linked.profileUrl).toBe('https://www.linkedin.com/showcase/creatrgrid/');
    expect((await accountOf(adopt)).linkedin?.pageName).toBe('Adopt Dont Shop');
    expect((await accountOf(loose)).publishMode).toBe('manual');

    const stored = await withDb((db) =>
      db
        .select()
        .from(schema.linkedinConnections)
        .where(eq(schema.linkedinConnections.organisationId, ids.org))
        .get(),
    );
    expect(stored?.accessTokenCiphertext).toMatch(/^v1\./);
    expect(stored?.accessTokenCiphertext).not.toContain('mock-li-access');
    expect(stored?.refreshTokenCiphertext).toBeNull();
    const plain = await decryptLinkedinToken(
      stored?.accessTokenCiphertext ?? '',
      MOCK_LINKEDIN_CLIENT_SECRET,
      stored?.id ?? '',
      'access',
    );
    expect(plain).toMatch(/^mock-li-access-/);
    expect(JSON.stringify(view)).not.toContain('mock-li-access');
    expect(JSON.stringify(linked)).not.toContain('mock-li-access');
  });

  it('uses each state once, and refuses another person’s', async () => {
    const start = await alice.getRedirect(`/api/v1/oauth/linkedin/start?organisationId=${ids.org}`);
    const callback = pathOf(start.headers.get('location'));
    const stolen = await outsider.getRedirect(callback);
    expect(stolen.headers.get('location')).toBe('/accounts/linkedin?linkedin=state_invalid');
    expect((await alice.getRedirect(callback)).headers.get('location')).toBe(
      '/accounts/linkedin?linkedin=connected',
    );
    expect((await alice.getRedirect(callback)).headers.get('location')).toBe(
      '/accounts/linkedin?linkedin=state_invalid',
    );
    const states = await withDb((db) => db.select().from(schema.linkedinOauthStates).all());
    const state = new URL(callback, ORIGIN).searchParams.get('state');
    expect(states.some((row) => row.id === state)).toBe(false);
  });

  it('answers with a fixed word for each way the login can end, keeping the earlier login', async () => {
    expect(await connect(alice, 'mock-code+badcode')).toBe(
      '/accounts/linkedin?linkedin=exchange_failed',
    );
    expect(await connect(alice, 'mock-code+noscope')).toBe(
      '/accounts/linkedin?linkedin=scope_missing',
    );
    expect(await connect(alice, 'mock-code+nopages')).toBe('/accounts/linkedin?linkedin=no_pages');
    const start = await alice.getRedirect(`/api/v1/oauth/linkedin/start?organisationId=${ids.org}`);
    const state = new URL(start.headers.get('location') ?? '', ORIGIN).searchParams.get('state');
    const denied = await alice.getRedirect(
      `/api/v1/oauth/linkedin/callback?error=user_cancelled_login&state=${state}`,
    );
    expect(denied.headers.get('location')).toBe('/accounts/linkedin?linkedin=denied');
    expect((await overview()).connection?.state).toBe('connected');
  });

  it('lets only an organisation owner or admin connect, see or change it', async () => {
    const start = await editor.getRedirect(
      `/api/v1/oauth/linkedin/start?organisationId=${ids.org}`,
    );
    expect(start.headers.get('location')).toBe('/accounts');
    expect((await editor.get(base())).status).toBe(403);
    expect((await outsider.get(base())).status).toBe(404);
    expect((await new Client().get(base())).status).toBe(401);
  });
});

describe('linking pages', () => {
  it('links and unlinks a page, refusing a page another account uses', async () => {
    const first = await newAccount('linkone');
    const second = await newAccount('linktwo');
    await connect();
    const wellyboot = pageId(await overview(), 'wellybootgames');
    const linked = await alice.put(`${base()}/pages/${wellyboot}`, { accountId: first });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect((await accountOf(first)).publishMode).toBe('automatic');
    const taken = await alice.put(`${base()}/pages/${wellyboot}`, { accountId: second });
    expect(taken.status).toBe(409);
    expect(taken.body.error.message).toBe(
      'Welly Boot Games is already linked to @linkone. Unlink it there first.',
    );
    const unlinked = await alice.put(`${base()}/pages/${wellyboot}`, { accountId: null });
    expect(unlinked.status).toBe(200);
    expect((await accountOf(first)).publishMode).toBe('manual');
    expect((await accountOf(first)).linkedin).toBeNull();
    // A reconnect never undoes what was unlinked by hand.
    expect(await connect()).toBe('/accounts/linkedin?linkedin=connected');
    expect((await accountOf(first)).linkedin).toBeNull();
  });

  it('refuses an account of another organisation, and unlinking while posts are scheduled', async () => {
    const theirs = await newAccount('theirs', undefined, ids.otherBrand, olga);
    await connect();
    const welly = pageId(await overview(), 'wellybootgames');
    expect((await alice.put(`${base()}/pages/${welly}`, { accountId: theirs })).status).toBe(409);
    const mine = await newAccount('scheduledone');
    const linkMine = await alice.put(`${base()}/pages/${welly}`, { accountId: mine });
    expect(linkMine.status, JSON.stringify(linkMine.body)).toBe(200);
    const saved = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      brandId: ids.brand,
      title: 'Waiting',
      mediaAssetIds: [],
      variants: [{ socialAccountId: mine, caption: 'Soon', scheduledAt: FUTURE }],
    });
    expect(saved.status).toBe(201);
    expect((saved.body.post as PostDto).variants[0]?.publishMode).toBe('automatic');
    const refused = await alice.put(`${base()}/pages/${welly}`, { accountId: null });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('scheduled or publishing');
    const disconnect = await alice.delete(base());
    expect(disconnect.status).toBe(409);
    await alice.post(`/api/v1/variants/${(saved.body.post as PostDto).variants[0]?.id}/cancel`);
    expect((await alice.put(`${base()}/pages/${welly}`, { accountId: null })).status).toBe(200);
  });
});

describe('the login’s end', () => {
  it('warns seven days before it ends, and needs reconnection once it has', async () => {
    const accountId = await newAccount('ending');
    await connect(alice, 'mock-code+soon');
    const welly = pageId(await overview(), 'wellybootgames');
    await alice.put(`${base()}/pages/${welly}`, { accountId });
    const attention = await alice.get(`/api/v1/attention?workspaceId=${ids.ws}`);
    expect(attention.body.linkedinLoginEndsAt).not.toBeNull();
    expect((await accountOf(accountId)).connectionStatus).toBe('connected');

    await withDb((db) => {
      db.update(schema.linkedinConnections)
        .set({ accessExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.linkedinConnections.organisationId, ids.org))
        .run();
    });
    const ended = await accountOf(accountId);
    expect(ended.connectionStatus).toBe('needs_attention');
    expect(ended.linkedin?.state).toBe('needs_attention');
    const after = await alice.get(`/api/v1/attention?workspaceId=${ids.ws}`);
    expect(after.body.linkedinLoginEndsAt).toBeNull();
    expect(
      (after.body.accountsNeedingReconnection as Array<{ accountId: string }>).some(
        (item) => item.accountId === accountId,
      ),
    ).toBe(true);
    // Reconnecting puts it right, and keeps the link.
    expect(await connect()).toBe('/accounts/linkedin?linkedin=connected');
    expect((await accountOf(accountId)).connectionStatus).toBe('connected');
    expect((await alice.put(`${base()}/pages/${welly}`, { accountId: null })).status).toBe(200);
  });

  it('refreshes a login that has a refresh token, and marks one LinkedIn refuses', async () => {
    await connect(alice, 'mock-code+refresh');
    expect((await overview()).connection?.refreshable).toBe(true);
    const due = new Date(Date.now() + 2 * DAY);
    const result = await inApp(async (app) => {
      app.db
        .update(schema.linkedinConnections)
        .set({ accessExpiresAt: due })
        .where(eq(schema.linkedinConnections.organisationId, ids.org))
        .run();
      const mock = app.mockLinkedin;
      if (mock === undefined) throw new Error('no mock');
      const access = createLinkedinAccess({
        db: app.db,
        client: createLinkedInClient({ fetch: mock.fetch }),
        linkedin: () => ({ clientId: 'id', clientSecret: MOCK_LINKEDIN_CLIENT_SECRET }),
        logger: silentLogger,
      });
      return access.housekeeping();
    });
    expect(result.refreshed).toBeGreaterThanOrEqual(1);
    const fresh = await withDb((db) =>
      db
        .select()
        .from(schema.linkedinConnections)
        .where(eq(schema.linkedinConnections.organisationId, ids.org))
        .get(),
    );
    expect(fresh?.accessExpiresAt.getTime()).toBeGreaterThan(due.getTime() + 30 * DAY);

    await connect(alice, 'mock-code+refreshfails');
    const marked = await inApp(async (app) => {
      app.db
        .update(schema.linkedinConnections)
        .set({ accessExpiresAt: due })
        .where(eq(schema.linkedinConnections.organisationId, ids.org))
        .run();
      const mock = app.mockLinkedin;
      if (mock === undefined) throw new Error('no mock');
      const access = createLinkedinAccess({
        db: app.db,
        client: createLinkedInClient({ fetch: mock.fetch }),
        linkedin: () => ({ clientId: 'id', clientSecret: MOCK_LINKEDIN_CLIENT_SECRET }),
        logger: silentLogger,
      });
      return access.housekeeping();
    });
    expect(marked.ended).toBe(1);
    const view = await overview();
    expect(view.connection).toMatchObject({
      state: 'needs_attention',
      message: LINKEDIN_RECONNECT_MESSAGE,
    });
    await connect();
  });
});

// ---------- Publishing through the engine, with the stand-in LinkedIn ----------

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 1, 2, 3, 4, 0xff, 0xd9]);

async function storeImage(): Promise<string> {
  const storageKey = `${ids.ws}/${crypto.randomUUID()}.jpg`;
  await env.MEDIA.put(storageKey, JPEG, { httpMetadata: { contentType: 'image/jpeg' } });
  return withDb(
    (db) =>
      db
        .insert(schema.mediaAssets)
        .values({
          workspaceId: ids.ws,
          filename: 'image.jpg',
          storageKey,
          mimeType: 'image/jpeg',
          fileSize: JPEG.byteLength,
          width: 1200,
          height: 1200,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id,
  );
}

async function duePost(body: Record<string, unknown>, accountId: string): Promise<string> {
  const created = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
    brandId: ids.brand,
    title: 'LinkedIn',
    ...body,
    variants: [{ socialAccountId: accountId, caption: 'A post for the page', scheduledAt: FUTURE }],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const variant = (created.body.post as PostDto).variants[0];
  expect(variant?.publishMode).toBe('automatic');
  const variantId = variant?.id ?? '';
  await withDb((db) => {
    db.update(schema.publicationVariants)
      .set({ scheduledAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.publicationVariants.id, variantId))
      .run();
  });
  return variantId;
}

function engine(variantId: string, at: Date = new Date()): Promise<PublishResult> {
  return inApp(async (app) => {
    const mock: MockLinkedin | undefined = app.mockLinkedin;
    if (mock === undefined) throw new Error('no mock');
    const client = createLinkedInClient({ fetch: mock.fetch });
    const access = createLinkedinAccess({
      db: app.db,
      client,
      linkedin: () => ({ clientId: 'id', clientSecret: MOCK_LINKEDIN_CLIENT_SECRET }),
      logger: silentLogger,
    });
    const provider = createLinkedInProvider({
      client,
      credentials: (accountId) => access.credentials(accountId),
      reportProblem: (accountId, problem) => access.reportProblem(accountId, problem),
      media: createR2VideoStorage(env.MEDIA),
      logger: silentLogger,
      sleep: () => Promise.resolve(),
    });
    return publishVariant(
      {
        db: app.db,
        providers: new Map([['linkedin', provider]]),
        logger: silentLogger,
        media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
        now: () => at,
      },
      variantId,
    );
  });
}

const rowOf = (variantId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );

describe('publishing to a linked page', () => {
  let accountId = '';

  beforeAll(async () => {
    accountId = await newAccount('ideasquared', 'https://www.linkedin.com/company/ideasquared/');
    await connect();
    // Linked by hand: only a first connection links accounts by name.
    const page = pageId(await overview(), 'ideasquared');
    expect((await alice.put(`${base()}/pages/${page}`, { accountId })).status).toBe(200);
    expect((await accountOf(accountId)).publishMode).toBe('automatic');
  });

  it('posts several images as one multi-image post, then deletes it', async () => {
    const images = [await storeImage(), await storeImage(), await storeImage()];
    const variantId = await duePost({ mediaAssetIds: images, format: 'carousel' }, accountId);
    const result = await engine(variantId);
    expect(result.kind).toBe('published');
    const row = await rowOf(variantId);
    expect(row?.externalPostId).toMatch(/^urn:li:share:/);
    expect(row?.externalUrl).toBe(`https://www.linkedin.com/feed/update/${row?.externalPostId}/`);
    const made = await inApp((app) =>
      app.mockLinkedin?.posts().find((post) => post.id === row?.externalPostId),
    );
    expect(made?.author).toBe('urn:li:organization:1001');
    expect(made?.mediaUrns).toHaveLength(3);
    expect(made?.content).toMatchObject({ multiImage: { images: [{}, {}, {}] } });
    expect(variantRemoval('linkedin', 'automatic', row?.externalPostId ?? null)).toBe('api');

    const removed = await alice.post(`/api/v1/variants/${variantId}/delete-from-platform`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.outcome).toBe('removed');
    expect(
      await inApp(
        (app) => app.mockLinkedin?.posts().find((post) => post.id === row?.externalPostId)?.deleted,
      ),
    ).toBe(true);
  });

  it('posts a video, sending it in parts and waiting for LinkedIn to process it', async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024 + 300_000).fill(5);
    const video = await storeVideo(ids.ws, { bytes, durationMs: 20_000 });
    const variantId = await duePost({ videoAssetId: video.id }, accountId);
    const before = await inApp((app) => app.mockLinkedin?.partsReceived() ?? 0);
    const result = await engine(variantId);
    expect(result.kind).toBe('published');
    expect(await inApp((app) => app.mockLinkedin?.partsReceived() ?? 0)).toBe(before + 2);
    const row = await rowOf(variantId);
    const made = await inApp((app) =>
      app.mockLinkedin?.posts().find((post) => post.id === row?.externalPostId),
    );
    expect(made?.mediaUrns[0]).toMatch(/^urn:li:video:/);
  });

  it('never posts twice when the answer to the post is lost', async () => {
    const variantId = await duePost({ mediaAssetIds: [] }, accountId);
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ caption: 'Lost answer [li-lost]' })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    const before = await inApp((app) => app.mockLinkedin?.createCalls() ?? 0);
    const result = await engine(variantId);
    expect(result.kind).toBe('published');
    expect(await inApp((app) => app.mockLinkedin?.createCalls() ?? 0)).toBe(before + 1);
  });

  it('says LinkedIn refused a post in LinkedIn’s own words', async () => {
    const variantId = await duePost({ mediaAssetIds: [] }, accountId);
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ caption: 'Refuse me [li-reject]' })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    await engine(variantId);
    const row = await rowOf(variantId);
    expect(row?.status).toBe('failed');
    expect(row?.failureReason).toContain('LinkedIn refused this post: UNPROCESSABLE_ENTITY');
  });

  it('marks the login when LinkedIn no longer accepts the token', async () => {
    const variantId = await duePost({ mediaAssetIds: [] }, accountId);
    await inApp((app) => app.mockLinkedin?.invalidateAccessTokens());
    await engine(variantId);
    expect((await rowOf(variantId))?.failureReason).toContain('Reconnect LinkedIn');
    expect((await accountOf(accountId)).connectionStatus).toBe('needs_attention');
    expect(await connect()).toBe('/accounts/linkedin?linkedin=connected');
    expect((await accountOf(accountId)).connectionStatus).toBe('connected');
  });
});

describe('who posts: the predicate and its database twin agree for LinkedIn', () => {
  it('gives the same answer in code and in SQL for every combination', async () => {
    const linkedAccount = await newAccount('twinlinked');
    const unlinkedAccount = await newAccount('twinunlinked');
    await connect();
    const welly = pageId(await overview(), 'wellybootgames');
    expect((await alice.put(`${base()}/pages/${welly}`, { accountId: linkedAccount })).status).toBe(
      200,
    );
    for (const [linked, accountId] of [
      [true, linkedAccount],
      [false, unlinkedAccount],
    ] as const) {
      for (const handled of [false, true])
        for (const content of [
          { name: 'video', video: true, format: null, images: 0 },
          { name: 'video format, none stored', video: false, format: 'video', images: 0 },
          { name: 'text', video: false, format: 'text', images: 0 },
          { name: 'one image', video: false, format: 'card', images: 1 },
          { name: 'three images', video: false, format: 'carousel', images: 3 },
          { name: 'carousel of one', video: false, format: 'carousel', images: 1 },
        ] as const) {
          const result = await withDb((db: Database) => {
            const post = db
              .insert(schema.posts)
              .values({
                workspaceId: ids.ws,
                organisationId: ids.org,
                brandId: ids.brand,
                title: content.name,
                format: content.format,
              })
              .returning()
              .get();
            const variant = db
              .insert(schema.publicationVariants)
              .values({
                workspaceId: ids.ws,
                postId: post.id,
                socialAccountId: accountId,
                caption: 'c',
                handledOutside: handled,
              })
              .returning()
              .get();
            const mediaCount = content.video ? 1 : content.images;
            for (let i = 0; i < mediaCount; i += 1) {
              const asset = db
                .insert(schema.mediaAssets)
                .values({
                  workspaceId: ids.ws,
                  filename: content.video ? 'v.mp4' : 'i.jpg',
                  storageKey: `${ids.ws}/${crypto.randomUUID()}.${content.video ? 'mp4' : 'jpg'}`,
                  mimeType: content.video ? 'video/mp4' : 'image/jpeg',
                  fileSize: 10,
                  width: 1080,
                  height: 1080,
                  ...(content.video ? { kind: 'video' as const } : {}),
                })
                .returning()
                .get();
              db.insert(schema.postMedia)
                .values({
                  postId: post.id,
                  mediaAssetId: asset.id,
                  position: i,
                  role: content.video ? 'video' : 'image',
                })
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
            const inSqlAutomatic = db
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
          const byHandFormat =
            content.format === 'video' && !content.video
              ? true
              : content.format === 'carousel' && content.images < 2;
          // Handled outside the app is always by hand; otherwise a linked page gets everything
          // the app can send (text, images, several images, a video).
          const expected = linked && !handled && !byHandFormat ? 'automatic' : 'manual';
          expect(
            variantPublishMode(
              linked ? 'automatic' : 'manual',
              content.format,
              'linkedin',
              content.images,
              content.video,
              handled,
            ),
          ).toBe(expected);
          const label = `${linked ? 'linked' : 'unlinked'} / ${handled ? 'handled outside' : 'app'} / ${content.name}`;
          expect(result.inCode, label).toBe(expected);
          expect(result.inSqlAutomatic, `sql automatic: ${label}`).toBe(expected === 'automatic');
          expect(result.inSqlManual, `sql manual: ${label}`).toBe(expected === 'manual');
        }
    }
    expect((await alice.put(`${base()}/pages/${welly}`, { accountId: null })).status).toBe(200);
  });
});

describe('with more than 100 linked accounts', () => {
  it('lists, warns and disconnects without running out of SQL variables', async () => {
    const org = await createOrganisation('LinkedIn many org');
    const ws = await createWorkspace(org, 'linkedin many ws');
    const brand = await createBrand(ws, 'LinkedIn many brand');
    const owner = await createUser('lih-many', { organisationId: org, role: 'owner' });
    const client = await new Client().signIn(owner.email);
    expect(await connect(client, 'mock-code', org)).toBe('/accounts/linkedin?linkedin=connected');
    await withDb((db) => {
      const connection = db
        .select()
        .from(schema.linkedinConnections)
        .where(eq(schema.linkedinConnections.organisationId, org))
        .get();
      for (let i = 0; i < 150; i += 1) {
        db.insert(schema.socialAccounts)
          .values({
            workspaceId: ws,
            brandId: brand,
            platform: 'linkedin',
            handle: `many-page-${i}`,
            platformAccountId: String(900000 + i),
            linkedinConnectionId: connection?.id ?? null,
            connectionStatus: 'connected',
          })
          .run();
      }
    });
    const listed = await client.get(base(org));
    expect(listed.status).toBe(200);
    expect((listed.body.overview as LinkedinOverviewDto).accounts).toHaveLength(150);
    expect((await client.get(`/api/v1/attention`)).status).toBe(200);
    expect((await client.get(`/api/v1/accounts`)).status).toBe(200);
    const gone = await client.delete(base(org));
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    const left = await withDb((db) =>
      db
        .select()
        .from(schema.socialAccounts)
        .where(eq(schema.socialAccounts.workspaceId, ws))
        .all(),
    );
    expect(left.every((row) => row.linkedinConnectionId === null)).toBe(true);
    expect(left.every((row) => row.connectionStatus === 'not_connected')).toBe(true);
    expect((gone.body.overview as LinkedinOverviewDto).connection).toBeNull();
  });
});
