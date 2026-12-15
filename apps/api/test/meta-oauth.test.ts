import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { requireUser } from '../src/auth/middleware.js';
import type { AppEnv } from '../src/auth/middleware.js';
import { schema } from '../src/db/index.js';
import { toErrorResponse } from '../src/http/errors.js';
import { silentLogger } from '../src/logger.js';
import { metaAccountRoutes } from '../src/meta/meta-routes.js';
import type { InstagramAccountDto, MetaOverviewDto } from '@sp/contracts';
import type { MetaConfig } from '../src/meta/config.js';
import { createGraphClient } from '../src/meta/graph.js';
import { metaOAuthRoutes, STATE_LIFETIME_MS } from '../src/meta/oauth-routes.js';
import { decryptToken } from '../src/meta/token-crypto.js';
import { FakeMeta, graphError } from './fake-meta.js';
import {
  ORIGIN,
  addWorkspaceMember,
  anonymous,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';

const SECRET = 'test-meta-app-secret-not-real';
const CONFIG: MetaConfig = { appId: '111', configId: '222', appSecret: SECRET };
const FIXED_NOW = new Date('2026-12-14T12:00:00.000Z');

interface Result {
  readonly status: number;
  readonly body: string;
  readonly location: string | null;
}

/** Mounts the Meta routes inside the Durable Object with a fake Meta and a chosen user. */
class MetaTestClient {
  constructor(
    private readonly meta: FakeMeta,
    private userId: string | undefined,
    private config: MetaConfig = CONFIG,
    private now: Date = FIXED_NOW,
  ) {}

  as(userId: string | undefined): this {
    this.userId = userId;
    return this;
  }
  withConfig(config: MetaConfig): this {
    this.config = config;
    return this;
  }
  at(now: Date): this {
    this.now = now;
    return this;
  }

  request(method: string, path: string, body?: unknown): Promise<Result> {
    const { userId, config, now, meta } = this;
    return inApp(async (app) => {
      const user =
        userId === undefined
          ? undefined
          : app.db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
      const api = new Hono<AppEnv>();
      api.use(async (c, next) => {
        if (user !== undefined) c.set('user', user);
        await next();
      });
      api.route(
        '/',
        metaOAuthRoutes({
          db: app.db,
          logger: silentLogger,
          config,
          graph: createGraphClient({ fetch: meta.fetch }),
          now: () => now,
        }),
      );
      api.use(requireUser);
      api.route(
        '/',
        metaAccountRoutes({
          db: app.db,
          logger: silentLogger,
          appSecret: config.appSecret,
          graph: createGraphClient({ fetch: meta.fetch }),
          now: () => now,
        }),
      );
      const root = new Hono<AppEnv>();
      root.route('/api/v1', api);
      root.onError((error, c) => toErrorResponse(error, c, silentLogger));
      const response = await root.fetch(
        new Request(`${ORIGIN}${path}`, {
          method,
          ...(body === undefined
            ? {}
            : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
        }),
      );
      return {
        status: response.status,
        body: await response.text(),
        location: response.headers.get('location'),
      };
    });
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown) => this.request('POST', path, body);
  put = (path: string, body: unknown) => this.request('PUT', path, body);
  delete = (path: string) => this.request('DELETE', path);
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

let orgId: string;
let ownerId: string;
let adminId: string;
let memberId: string;
let workspaceAdminId: string;
let outsiderId: string;
let workspaceId: string;
let secondWorkspaceId: string;
let otherOrgWorkspaceId: string;
let otherOrgBrandId: string;
let brandId: string;
let secondBrandId: string;
let thirdBrandId: string;
let meta: FakeMeta;

beforeAll(async () => {
  orgId = await createOrganisation('Meta Org');
  ownerId = (await createUser('meta-owner', { organisationId: orgId, role: 'owner' })).id;
  adminId = (await createUser('meta-admin', { organisationId: orgId, role: 'admin' })).id;
  memberId = (await createUser('meta-member', { organisationId: orgId, role: 'member' })).id;
  workspaceAdminId = (await createUser('meta-ws-admin', { organisationId: orgId, role: 'member' }))
    .id;
  outsiderId = (await createUser('meta-outsider')).id;
  workspaceId = await createWorkspace(orgId, 'Meta Workspace');
  secondWorkspaceId = await createWorkspace(orgId, 'Second Workspace');
  const otherOrg = await createOrganisation('Other Org');
  otherOrgWorkspaceId = await createWorkspace(otherOrg, 'Other Workspace');
  otherOrgBrandId = await createBrand(otherOrgWorkspaceId, 'Other Brand');
  brandId = await createBrand(workspaceId, 'Meta Brand');
  secondBrandId = await createBrand(workspaceId, 'Second Brand');
  thirdBrandId = await createBrand(secondWorkspaceId, 'Third Brand');
  await addWorkspaceMember(workspaceId, memberId, 'editor');
  await addWorkspaceMember(workspaceId, workspaceAdminId, 'admin');
});

beforeEach(async () => {
  meta = new FakeMeta();
  await withDb((db) => {
    db.delete(schema.metaOauthStates).run();
    db.delete(schema.publicationVariants).run();
    db.delete(schema.posts).run();
    db.delete(schema.socialAccounts).run();
    db.delete(schema.metaConnections).run();
  });
});

/** Signed in as the owner unless told otherwise; `null` is signed out. */
const client = (userId: string | null = ownerId) => new MetaTestClient(meta, userId ?? undefined);

const START = '/api/v1/oauth/meta/start';
const CALLBACK = '/api/v1/oauth/meta/callback';
const RESULT = '/accounts/meta?meta=';
const base = (): string => `/api/v1/organisations/${orgId}/instagram`;

/** Starts a login and returns the state Meta would send back. */
async function startLogin(c: MetaTestClient = client()): Promise<string> {
  const started = await c.get(START);
  const state = new URL(started.location ?? '', ORIGIN).searchParams.get('state');
  expect(state).toBeTruthy();
  return state ?? '';
}

function metaGrants(accounts: Array<{ id: string; username: string }>, expiresIn = 5183944) {
  meta.on('GET', 'oauth/access_token', {
    body: { access_token: 'LONG-TOKEN-VALUE', expires_in: expiresIn },
  });
  meta.on('GET', 'me/assigned_instagram_accounts', { body: { data: accounts } });
}

/** A whole login: start, callback. Returns the callback's result. */
async function connect(
  accounts: Array<{ id: string; username: string }>,
  c: MetaTestClient = client(),
  expiresIn?: number,
): Promise<Result> {
  metaGrants(accounts, expiresIn);
  const state = await startLogin(c);
  return c.get(`${CALLBACK}?code=CODE&state=${state}`);
}

async function overview(c: MetaTestClient = client()): Promise<MetaOverviewDto> {
  const response = await c.get(base());
  expect(response.status).toBe(200);
  return (JSON.parse(response.body) as { overview: MetaOverviewDto }).overview;
}

/** The page's ID for an account Meta returned, found by its username. */
async function rowId(username: string): Promise<string> {
  const found = (await overview()).accounts.find((account) => account.username === username);
  expect(found).toBeDefined();
  return found?.id ?? '';
}

const assignmentPath = (id: string): string => `${base()}/accounts/${id}/assignment`;

async function assign(
  username: string,
  target: { workspaceId: string; brandId: string } = { workspaceId, brandId },
  c: MetaTestClient = client(),
): Promise<Result> {
  return c.put(assignmentPath(await rowId(username)), target);
}

function addAccount(handle: string, brand = brandId, workspace = workspaceId): Promise<string> {
  return withDb(
    (db) =>
      db
        .insert(schema.socialAccounts)
        .values({ workspaceId: workspace, brandId: brand, platform: 'instagram', handle })
        .returning({ id: schema.socialAccounts.id })
        .get().id,
  );
}

/** A post with one variant for the account, in the given state. */
function addVariant(
  accountId: string,
  status: 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed',
  brand = brandId,
  workspace = workspaceId,
): Promise<void> {
  return withDb((db) => {
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId: workspace, brandId: brand })
      .returning({ id: schema.posts.id })
      .get().id;
    db.insert(schema.publicationVariants)
      .values({
        workspaceId: workspace,
        postId,
        socialAccountId: accountId,
        status,
        scheduledAt: status === 'draft' ? null : new Date('2027-01-01T09:00:00.000Z'),
      })
      .run();
  });
}

const accountRow = (accountId: string) =>
  withDb((db) =>
    db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, accountId)).get(),
  );

describe('starting a login', () => {
  it('redirects to Meta with the configuration ID and a stored, hashed state bound to the user', async () => {
    const started = await client().get(START);
    expect(started.status).toBe(302);
    const target = new URL(started.location ?? '');
    expect(target.origin + target.pathname).toBe('https://www.facebook.com/dialog/oauth');
    expect(target.searchParams.get('client_id')).toBe('111');
    expect(target.searchParams.get('config_id')).toBe('222');
    expect(target.searchParams.get('response_type')).toBe('code');
    expect(target.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/oauth/meta/callback`);
    const state = target.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThanOrEqual(40);
    const rows = await withDb((db) => db.select().from(schema.metaOauthStates).all());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(sha256(state));
    expect(rows[0]?.id).not.toBe(state);
    expect(rows[0]?.userId).toBe(ownerId);
    expect(rows[0]?.organisationId).toBe(orgId);
    expect(rows[0]?.expiresAt.getTime()).toBe(FIXED_NOW.getTime() + STATE_LIFETIME_MS);
  });

  it('works for an organisation admin and takes no workspace', async () => {
    const started = await client(adminId).get(`${START}?workspaceId=${workspaceId}`);
    expect(started.location).toContain('https://www.facebook.com/dialog/oauth');
    const [row] = await withDb((db) => db.select().from(schema.metaOauthStates).all());
    expect(row?.userId).toBe(adminId);
    expect(row?.organisationId).toBe(orgId);
  });

  it('sends a signed-out visitor to sign in and stores nothing', async () => {
    const started = await client(null).get(START);
    expect(started.location).toBe('/login');
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('refuses everyone who is not an organisation owner or admin, without saying why', async () => {
    // A workspace admin and a workspace editor can manage or use workspaces, but not the login.
    for (const userId of [memberId, workspaceAdminId, outsiderId]) {
      const started = await client(userId).get(START);
      expect(started.location).toBe('/workspaces');
      expect(started.body).toBe('');
    }
    const foreign = await client().get(`${START}?organisationId=${crypto.randomUUID()}`);
    expect(foreign.location).toBe('/workspaces');
    const named = await client(memberId).get(`${START}?organisationId=${orgId}`);
    expect(named.location).toBe('/workspaces');
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('says the app secret is not configured instead of starting', async () => {
    const started = await client()
      .withConfig({ ...CONFIG, appSecret: undefined })
      .get(START);
    expect(started.location).toBe(`${RESULT}not_configured`);
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });
});

describe('the callback and its state', () => {
  it('stores an encrypted token and every account Meta returned, and shows no token anywhere', async () => {
    const done = await connect([
      { id: '17841000000000001', username: 'Alpha_IG' },
      { id: '17841000000000002', username: 'beta_ig' },
    ]);
    expect(done.status).toBe(302);
    expect(done.location).toBe(`${RESULT}connected`);
    expect(done.body).not.toContain('LONG-TOKEN-VALUE');

    const exchange = meta.callsTo('GET', 'oauth/access_token')[0];
    expect(exchange?.params.get('code')).toBe('CODE');
    expect(exchange?.params.get('client_id')).toBe('111');
    expect(exchange?.params.get('client_secret')).toBe(SECRET);
    expect(exchange?.params.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/oauth/meta/callback`);

    const [row] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(row?.organisationId).toBe(orgId);
    expect(row?.status).toBe('connected');
    expect(row?.tokenCiphertext).not.toContain('LONG-TOKEN-VALUE');
    expect(row?.expiresAt?.getTime()).toBe(FIXED_NOW.getTime() + 5183944 * 1000);
    expect(await decryptToken(row?.tokenCiphertext ?? '', SECRET, row?.id ?? '')).toBe(
      'LONG-TOKEN-VALUE',
    );
    const stored = await withDb((db) => db.select().from(schema.metaInstagramAccounts).all());
    expect(stored.map((a) => [a.username, a.instagramUserId, a.unavailableSince]).sort()).toEqual([
      ['alpha_ig', '17841000000000001', null],
      ['beta_ig', '17841000000000002', null],
    ]);

    const page = await client().get(base());
    expect(page.body).not.toContain('LONG-TOKEN-VALUE');
    expect(page.body).not.toContain(row?.tokenCiphertext ?? 'x');
    // Instagram's own IDs are not shown either.
    expect(page.body).not.toContain('17841');
    const shown = await overview();
    expect(shown.connection).toMatchObject({
      state: 'connected',
      expiresAt: new Date(FIXED_NOW.getTime() + 5183944 * 1000).toISOString(),
    });
    expect(shown.accounts.map((a) => [a.username, a.available, a.assignment])).toEqual([
      ['alpha_ig', true, null],
      ['beta_ig', true, null],
    ]);
  });

  it('cannot be used twice', async () => {
    metaGrants([{ id: '1', username: 'a' }]);
    const state = await startLogin();
    const first = await client().get(`${CALLBACK}?code=C&state=${state}`);
    const second = await client().get(`${CALLBACK}?code=C&state=${state}`);
    expect(first.location).toBe(`${RESULT}connected`);
    expect(second.location).toBe(`${RESULT}state_invalid`);
    expect(meta.callsTo('GET', 'oauth/access_token')).toHaveLength(1);
  });

  it('expires after ten minutes', async () => {
    metaGrants([{ id: '1', username: 'a' }]);
    const state = await startLogin();
    const late = new Date(FIXED_NOW.getTime() + STATE_LIFETIME_MS + 1000);
    const done = await client().at(late).get(`${CALLBACK}?code=C&state=${state}`);
    expect(done.location).toBe(`${RESULT}state_invalid`);
    expect(meta.calls).toHaveLength(0);
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('is refused for another user and is not used up by them', async () => {
    metaGrants([{ id: '1', username: 'a' }]);
    const state = await startLogin();
    const wrong = await client(adminId).get(`${CALLBACK}?code=C&state=${state}`);
    expect(wrong.location).toBe(`${RESULT}state_invalid`);
    expect(meta.calls).toHaveLength(0);
    const right = await client().get(`${CALLBACK}?code=C&state=${state}`);
    expect(right.location).toBe(`${RESULT}connected`);
  });

  it('is refused once the user is no longer an owner or admin', async () => {
    metaGrants([{ id: '1', username: 'a' }]);
    const state = await startLogin(client(adminId));
    await withDb((db) =>
      db
        .update(schema.organisationMemberships)
        .set({ role: 'member' })
        .where(eq(schema.organisationMemberships.userId, adminId))
        .run(),
    );
    try {
      const done = await client(adminId).get(`${CALLBACK}?code=C&state=${state}`);
      expect(done.location).toBe(`${RESULT}state_invalid`);
      expect(meta.calls).toHaveLength(0);
      expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(0);
    } finally {
      await withDb((db) =>
        db
          .update(schema.organisationMemberships)
          .set({ role: 'admin' })
          .where(eq(schema.organisationMemberships.userId, adminId))
          .run(),
      );
    }
  });

  it('rejects a missing or unknown state, and a signed-out caller', async () => {
    expect((await client().get(`${CALLBACK}?code=C`)).location).toBe(`${RESULT}state_invalid`);
    expect((await client().get(`${CALLBACK}?code=C&state=guess`)).location).toBe(
      `${RESULT}state_invalid`,
    );
    const signedOut = await client(null).get(`${CALLBACK}?code=C&state=guess`);
    expect(signedOut.location).toBe('/login');
    expect(signedOut.body).toBe('');
    expect(meta.calls).toHaveLength(0);
  });

  it('handles the user declining, and uses the state up', async () => {
    const state = await startLogin();
    const denied = await client().get(
      `${CALLBACK}?error=access_denied&error_reason=user_denied&error_description=secret+words&state=${state}`,
    );
    expect(denied.location).toBe(`${RESULT}denied`);
    expect(denied.location).not.toContain('secret');
    expect(meta.calls).toHaveLength(0);
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('reports a failed code exchange without storing anything', async () => {
    meta.on('GET', 'oauth/access_token', graphError(100, 'Invalid verification code format.'));
    const state = await startLogin();
    const done = await client().get(`${CALLBACK}?code=BAD&state=${state}`);
    expect(done.location).toBe(`${RESULT}exchange_failed`);
    expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(0);
  });

  it('forgets what it learned about deleting Instagram posts when the login is made again', async () => {
    await connect([{ id: '17841000000000009', username: 'delete_state' }]);
    expect((await overview()).connection?.instagramDeletion).toBe('unknown');
    await withDb((db) => {
      db.update(schema.metaConnections)
        .set({ instagramDeleteState: 'refused', instagramDeleteCheckedAt: new Date() })
        .run();
    });
    expect((await overview()).connection?.instagramDeletion).toBe('refused');
    // A new login may carry the permission, so the answer is no longer known.
    await connect([{ id: '17841000000000009', username: 'delete_state' }]);
    expect((await overview()).connection?.instagramDeletion).toBe('unknown');
  });

  it('reports a login that shared no Instagram accounts, and leaves an existing connection alone', async () => {
    metaGrants([]);
    meta.on('GET', 'me/accounts', { body: { data: [{ id: 'page', name: 'A page' }] } });
    const state = await startLogin();
    const done = await client().get(`${CALLBACK}?code=C&state=${state}`);
    expect(done.location).toBe(`${RESULT}no_accounts`);
    expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(0);

    await connect([{ id: '1', username: 'kept' }]);
    const [before] = await withDb((db) => db.select().from(schema.metaConnections).all());
    metaGrants([]);
    const again = await startLogin();
    await client().get(`${CALLBACK}?code=C&state=${again}`);
    const [after] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(after?.tokenCiphertext).toBe(before?.tokenCiphertext);
    expect((await overview()).accounts.map((a) => a.username)).toEqual(['kept']);
  });

  it('falls back to the pages listing when the assigned-accounts call fails', async () => {
    meta.on('GET', 'oauth/access_token', { body: { access_token: 'T' } });
    meta.on('GET', 'me/assigned_instagram_accounts', graphError(100, 'Unsupported get request.'));
    meta.on('GET', 'me/accounts', {
      body: {
        data: [
          { id: 'p', name: 'Page', instagram_business_account: { id: '55', username: 'beta' } },
        ],
      },
    });
    const state = await startLogin();
    const done = await client().get(`${CALLBACK}?code=C&state=${state}`);
    expect(done.location).toBe(`${RESULT}connected`);
    const [row] = await withDb((db) => db.select().from(schema.metaInstagramAccounts).all());
    expect(row).toMatchObject({ instagramUserId: '55', username: 'beta' });
    const [connection] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(connection?.expiresAt).toBeNull();
  });

  it('upgrades a short-lived token to a long-lived one', async () => {
    meta.on('GET', 'oauth/access_token', (call) =>
      call.params.get('grant_type') === 'fb_exchange_token'
        ? { body: { access_token: 'UPGRADED', expires_in: 5000000 } }
        : { body: { access_token: 'SHORT', expires_in: 3600 } },
    );
    meta.on('GET', 'me/assigned_instagram_accounts', {
      body: { data: [{ id: '9', username: 'x' }] },
    });
    const state = await startLogin();
    await client().get(`${CALLBACK}?code=C&state=${state}`);
    const upgrade = meta.callsTo('GET', 'oauth/access_token')[1];
    expect(upgrade?.params.get('fb_exchange_token')).toBe('SHORT');
    const [row] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(await decryptToken(row?.tokenCiphertext ?? '', SECRET, row?.id ?? '')).toBe('UPGRADED');
    expect(row?.expiresAt?.getTime()).toBe(FIXED_NOW.getTime() + 5000000 * 1000);
  });

  it('reports the secret as not configured at the callback too', async () => {
    const state = await startLogin();
    const done = await client()
      .withConfig({ ...CONFIG, appSecret: undefined })
      .get(`${CALLBACK}?code=C&state=${state}`);
    expect(done.location).toBe(`${RESULT}not_configured`);
  });
});

describe('who may use the Meta accounts page', () => {
  it('lets organisation owners and admins in and keeps everyone else out', async () => {
    await connect([{ id: '1', username: 'a' }]);
    const id = await rowId('a');
    expect((await client(adminId).get(base())).status).toBe(200);
    for (const userId of [memberId, workspaceAdminId]) {
      const c = client(userId);
      expect((await c.get(base())).status).toBe(403);
      expect((await c.put(assignmentPath(id), { workspaceId, brandId })).status).toBe(403);
      expect((await c.delete(assignmentPath(id))).status).toBe(403);
      expect((await c.post(`${base()}/refresh`, {})).status).toBe(403);
      expect((await c.delete(`${base()}/connection`)).status).toBe(403);
    }
    // Someone outside the organisation is told nothing exists.
    const stranger = client(outsiderId);
    expect((await stranger.get(base())).status).toBe(404);
    expect((await stranger.put(assignmentPath(id), { workspaceId, brandId })).status).toBe(404);
    expect((await client(null).get(base())).status).toBe(401);
    // Nothing changed.
    expect((await overview()).accounts[0]?.assignment).toBeNull();
  });

  it('does not reach another organisation through an ID', async () => {
    await connect([{ id: '1', username: 'a' }]);
    const id = await rowId('a');
    const response = await client().put(
      `/api/v1/organisations/${crypto.randomUUID()}/instagram/accounts/${id}/assignment`,
      { workspaceId, brandId },
    );
    expect(response.status).toBe(404);
  });
});

describe('assigning accounts', () => {
  it('creates a new account in the chosen brand, connected, with the login behind it', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const response = await assign('alpha_ig');
    expect(response.status).toBe(200);
    expect(response.body).not.toContain('LONG-TOKEN-VALUE');
    const { account } = JSON.parse(response.body) as { account: InstagramAccountDto };
    expect(account.assignment).toMatchObject({
      workspaceId,
      workspaceName: 'Meta Workspace',
      brandId,
      brandName: 'Meta Brand',
      connectionStatus: 'connected',
    });
    const row = await accountRow(account.assignment?.accountId ?? '');
    expect(row).toMatchObject({
      handle: 'alpha_ig',
      platform: 'instagram',
      platformAccountId: '101',
      connectionStatus: 'connected',
      workspaceId,
      brandId,
    });
    const [connection] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(row?.metaConnectionId).toBe(connection?.id);
  });

  it('links a hand-made account with the same handle instead of duplicating it', async () => {
    const existing = await addAccount('alpha_ig');
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const response = await assign('alpha_ig');
    expect(response.status).toBe(200);
    const rows = await withDb((db) => db.select().from(schema.socialAccounts).all());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: existing, platformAccountId: '101' });
    expect((await overview()).accounts[0]?.assignment?.accountId).toBe(existing);
  });

  it('moves a hand-made account in another brand of the workspace instead of failing on its handle', async () => {
    const existing = await addAccount('alpha_ig', secondBrandId);
    await connect([{ id: '101', username: 'alpha_ig' }]);
    expect((await assign('alpha_ig')).status).toBe(200);
    expect(await accountRow(existing)).toMatchObject({ brandId, platformAccountId: '101' });
  });

  it('moves an assigned account to another brand and workspace', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const first = JSON.parse((await assign('alpha_ig')).body) as { account: InstagramAccountDto };
    const accountId = first.account.assignment?.accountId ?? '';
    const moved = await assign('alpha_ig', {
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
    });
    expect(moved.status).toBe(200);
    expect(await accountRow(accountId)).toMatchObject({
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
      connectionStatus: 'connected',
    });
    expect(await withDb((db) => db.select().from(schema.socialAccounts).all())).toHaveLength(1);
    expect((await overview()).accounts[0]?.assignment).toMatchObject({
      workspaceName: 'Second Workspace',
      brandName: 'Third Brand',
    });
  });

  it('assigning again to the same brand changes nothing', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    await assign('alpha_ig');
    await addVariant((await overview()).accounts[0]?.assignment?.accountId ?? '', 'scheduled');
    expect((await assign('alpha_ig')).status).toBe(200);
    expect(await withDb((db) => db.select().from(schema.socialAccounts).all())).toHaveLength(1);
  });

  it('refuses to move an account with scheduled or publishing posts, and says how many', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const { account } = JSON.parse((await assign('alpha_ig')).body) as {
      account: InstagramAccountDto;
    };
    const accountId = account.assignment?.accountId ?? '';
    await addVariant(accountId, 'scheduled');
    await addVariant(accountId, 'publishing');
    const refused = await assign('alpha_ig', {
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
    });
    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.body)).toMatchObject({
      error: {
        code: 'conflict',
        message: expect.stringContaining('2 posts scheduled or publishing') as string,
      },
    });
    expect(await accountRow(accountId)).toMatchObject({ workspaceId, brandId });
  });

  it('refuses to move an account that drafts or past posts still use', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const { account } = JSON.parse((await assign('alpha_ig')).body) as {
      account: InstagramAccountDto;
    };
    const accountId = account.assignment?.accountId ?? '';
    await addVariant(accountId, 'published');
    const refused = await assign('alpha_ig', {
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('used by 1 post in Meta Workspace');
    expect(await accountRow(accountId)).toMatchObject({ workspaceId, brandId });
  });

  it('refuses a brand that is not in the workspace, or is in another organisation', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    expect((await assign('alpha_ig', { workspaceId, brandId: thirdBrandId })).status).toBe(409);
    expect(
      (await assign('alpha_ig', { workspaceId: otherOrgWorkspaceId, brandId: otherOrgBrandId }))
        .status,
    ).toBe(409);
    expect(await withDb((db) => db.select().from(schema.socialAccounts).all())).toHaveLength(0);
    const bad = await client().put(assignmentPath(await rowId('alpha_ig')), { workspaceId: 'x' });
    expect(bad.status).toBe(400);
  });

  it('refuses a handle that another Instagram account already holds', async () => {
    await withDb((db) =>
      db
        .insert(schema.socialAccounts)
        .values({
          workspaceId,
          brandId,
          platform: 'instagram',
          handle: 'alpha_ig',
          platformAccountId: '999',
        })
        .run(),
    );
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const refused = await assign('alpha_ig');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('different Instagram account');
  });

  it('refuses to assign an account Meta no longer returns', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    metaGrants([{ id: '102', username: 'beta_ig' }]);
    await client().post(`${base()}/refresh`, {});
    const refused = await assign('alpha_ig');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('no longer available from Meta');
  });
});

describe('unassigning accounts ("Do not use")', () => {
  it('stops using the account but keeps its row, posts and history', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const { account } = JSON.parse((await assign('alpha_ig')).body) as {
      account: InstagramAccountDto;
    };
    const accountId = account.assignment?.accountId ?? '';
    await addVariant(accountId, 'published');
    await addVariant(accountId, 'draft');
    const response = await client().delete(assignmentPath(account.id));
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ account: { assignment: null } });
    expect(await accountRow(accountId)).toMatchObject({
      platformAccountId: null,
      metaConnectionId: null,
      connectionStatus: 'not_connected',
      workspaceId,
      brandId,
    });
    expect(await withDb((db) => db.select().from(schema.publicationVariants).all())).toHaveLength(
      2,
    );
    // The Instagram account is still listed, and can be assigned again.
    expect((await overview()).accounts.map((a) => [a.username, a.assignment])).toEqual([
      ['alpha_ig', null],
    ]);
    expect((await assign('alpha_ig')).status).toBe(200);
    expect(await withDb((db) => db.select().from(schema.socialAccounts).all())).toHaveLength(1);
  });

  it('is refused while posts for it are scheduled or publishing', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const { account } = JSON.parse((await assign('alpha_ig')).body) as {
      account: InstagramAccountDto;
    };
    const accountId = account.assignment?.accountId ?? '';
    await addVariant(accountId, 'scheduled');
    const refused = await client().delete(assignmentPath(account.id));
    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.body)).toMatchObject({
      error: {
        message: expect.stringContaining('has 1 post scheduled or publishing') as string,
      },
    });
    expect(await accountRow(accountId)).toMatchObject({ platformAccountId: '101' });
  });

  it('does nothing for an account that is not assigned', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    expect((await client().delete(assignmentPath(await rowId('alpha_ig')))).status).toBe(200);
  });
});

describe('reconnecting', () => {
  it('updates the same connection and keeps assignments, matching by Instagram ID', async () => {
    await connect([
      { id: '101', username: 'alpha_ig' },
      { id: '102', username: 'beta_ig' },
    ]);
    await assign('alpha_ig');
    const [first] = await withDb((db) => db.select().from(schema.metaConnections).all());
    const before = await overview();

    // A second login: a new token, and Instagram account 101 has been renamed.
    meta = new FakeMeta();
    meta.on('GET', 'oauth/access_token', {
      body: { access_token: 'SECOND-TOKEN', expires_in: 6000000 },
    });
    meta.on('GET', 'me/assigned_instagram_accounts', {
      body: {
        data: [
          { id: '101', username: 'alpha_renamed' },
          { id: '102', username: 'beta_ig' },
          { id: '103', username: 'gamma_ig' },
        ],
      },
    });
    const state = await startLogin();
    const done = await client().get(`${CALLBACK}?code=C&state=${state}`);
    expect(done.location).toBe(`${RESULT}connected`);

    const connections = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(connections).toHaveLength(1);
    expect(connections[0]?.id).toBe(first?.id);
    expect(await decryptToken(connections[0]?.tokenCiphertext ?? '', SECRET, first?.id ?? '')).toBe(
      'SECOND-TOKEN',
    );
    const after = await overview();
    expect(after.accounts.map((a) => a.username)).toEqual(['alpha_renamed', 'beta_ig', 'gamma_ig']);
    const alpha = after.accounts.find((a) => a.username === 'alpha_renamed');
    expect(alpha?.assignment?.accountId).toBe(
      before.accounts.find((a) => a.username === 'alpha_ig')?.assignment?.accountId,
    );
    expect(alpha?.id).toBe(before.accounts.find((a) => a.username === 'alpha_ig')?.id);
    expect(after.accounts.filter((a) => a.assignment !== null)).toHaveLength(1);
    expect(after.connection?.expiresAt).toBe(
      new Date(FIXED_NOW.getTime() + 6000000 * 1000).toISOString(),
    );
  });

  it('restores an assigned account that needed reconnecting', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const { account } = JSON.parse((await assign('alpha_ig')).body) as {
      account: InstagramAccountDto;
    };
    const accountId = account.assignment?.accountId ?? '';
    await withDb((db) => {
      db.update(schema.metaConnections).set({ status: 'needs_attention' }).run();
      db.update(schema.socialAccounts).set({ connectionStatus: 'needs_attention' }).run();
    });
    expect((await overview()).connection?.state).toBe('needs_attention');
    await connect([{ id: '101', username: 'alpha_ig' }]);
    expect((await overview()).connection?.state).toBe('connected');
    expect(await accountRow(accountId)).toMatchObject({ connectionStatus: 'connected' });
  });

  it('marks an assigned account the new login does not share as needing a reconnect', async () => {
    await connect([
      { id: '101', username: 'alpha_ig' },
      { id: '102', username: 'beta_ig' },
    ]);
    await assign('alpha_ig');
    await connect([{ id: '102', username: 'beta_ig' }]);
    const shown = await overview();
    const alpha = shown.accounts.find((a) => a.username === 'alpha_ig');
    expect(alpha).toMatchObject({
      available: false,
      assignment: { connectionStatus: 'needs_attention' },
    });
    expect(shown.accounts.find((a) => a.username === 'beta_ig')?.available).toBe(true);
  });
});

describe('refreshing accounts', () => {
  async function connectAndAssignBoth(): Promise<{ alpha: string; beta: string }> {
    await connect([
      { id: '101', username: 'alpha_ig' },
      { id: '102', username: 'beta_ig' },
    ]);
    const alpha = JSON.parse((await assign('alpha_ig')).body) as { account: InstagramAccountDto };
    const beta = JSON.parse((await assign('beta_ig')).body) as { account: InstagramAccountDto };
    return {
      alpha: alpha.account.assignment?.accountId ?? '',
      beta: beta.account.assignment?.accountId ?? '',
    };
  }

  it('adds new accounts, marks missing ones unavailable and keeps their history', async () => {
    const { alpha, beta } = await connectAndAssignBoth();
    await addVariant(alpha, 'published');
    meta.on('GET', 'me/assigned_instagram_accounts', {
      body: {
        data: [
          { id: '102', username: 'beta_ig' },
          { id: '103', username: 'gamma_ig' },
        ],
      },
    });
    const refreshed = await client().post(`${base()}/refresh`, {});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).not.toContain('LONG-TOKEN-VALUE');
    // It was called with the stored token.
    expect(
      meta.callsTo('GET', 'me/assigned_instagram_accounts')[0]?.params.get('access_token'),
    ).toBe('LONG-TOKEN-VALUE');

    const { overview: shown } = JSON.parse(refreshed.body) as { overview: MetaOverviewDto };
    const byName = new Map(shown.accounts.map((a) => [a.username, a]));
    expect(byName.get('gamma_ig')).toMatchObject({ available: true, assignment: null });
    expect(byName.get('beta_ig')).toMatchObject({
      available: true,
      assignment: { connectionStatus: 'connected' },
    });
    expect(byName.get('alpha_ig')).toMatchObject({
      available: false,
      unavailableSince: FIXED_NOW.toISOString(),
      assignment: { accountId: alpha, connectionStatus: 'needs_attention' },
    });
    expect(shown.connection?.refreshedAt).toBe(FIXED_NOW.toISOString());
    // Nothing was deleted.
    expect(await accountRow(alpha)).toMatchObject({
      platformAccountId: '101',
      connectionStatus: 'needs_attention',
    });
    expect(await accountRow(beta)).toMatchObject({ connectionStatus: 'connected' });
    expect(await withDb((db) => db.select().from(schema.publicationVariants).all())).toHaveLength(
      1,
    );

    // Meta returns it again: it is available and connected again.
    meta.on('GET', 'me/assigned_instagram_accounts', {
      body: {
        data: [
          { id: '101', username: 'alpha_ig' },
          { id: '102', username: 'beta_ig' },
        ],
      },
    });
    await client().post(`${base()}/refresh`, {});
    expect((await overview()).accounts.find((a) => a.username === 'alpha_ig')).toMatchObject({
      available: true,
      unavailableSince: null,
      assignment: { connectionStatus: 'connected' },
    });
  });

  it('reports a token Meta rejects as needing a reconnect', async () => {
    const { alpha } = await connectAndAssignBoth();
    meta.on(
      'GET',
      'me/assigned_instagram_accounts',
      graphError(190, 'Error validating access token: Session has expired.'),
    );
    const refused = await client().post(`${base()}/refresh`, {});
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('Reconnect Meta');
    const shown = await overview();
    expect(shown.connection?.state).toBe('needs_attention');
    expect(await accountRow(alpha)).toMatchObject({ connectionStatus: 'needs_attention' });
    // Nothing is refreshed while a reconnect is needed.
    const again = await client().post(`${base()}/refresh`, {});
    expect(again.status).toBe(409);
  });

  it('keeps everything as it was when Meta cannot be reached', async () => {
    await connectAndAssignBoth();
    meta.on('GET', 'me/assigned_instagram_accounts', { throws: 'network' });
    meta.on('GET', 'me/accounts', { throws: 'network' });
    const failed = await client().post(`${base()}/refresh`, {});
    expect(failed.status).toBe(409);
    const shown = await overview();
    expect(shown.connection?.state).toBe('connected');
    expect(shown.accounts.every((a) => a.available)).toBe(true);
  });

  it('needs a connection, a secret, and a token that can be read', async () => {
    expect((await client().post(`${base()}/refresh`, {})).status).toBe(404);
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const noSecret = await client()
      .withConfig({ ...CONFIG, appSecret: undefined })
      .post(`${base()}/refresh`, {});
    expect(noSecret.status).toBe(409);
    const wrongSecret = await client()
      .withConfig({ ...CONFIG, appSecret: 'a-different-secret' })
      .post(`${base()}/refresh`, {});
    expect(wrongSecret.status).toBe(409);
    expect((await overview()).connection?.state).toBe('needs_attention');
  });
});

describe('disconnecting', () => {
  it('deletes the token and stops every account, but keeps assignments for next time', async () => {
    await connect([{ id: '101', username: 'alpha_ig' }]);
    const { account } = JSON.parse((await assign('alpha_ig')).body) as {
      account: InstagramAccountDto;
    };
    const accountId = account.assignment?.accountId ?? '';
    const response = await client().delete(`${base()}/connection`);
    expect(response.status).toBe(200);
    const { overview: shown } = JSON.parse(response.body) as { overview: MetaOverviewDto };
    expect(shown.connection).toMatchObject({ state: 'not_connected', expiresAt: null });
    expect(shown.accounts[0]?.assignment).toMatchObject({
      accountId,
      connectionStatus: 'not_connected',
    });
    const [row] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(row?.tokenCiphertext).toBeNull();
    expect(await accountRow(accountId)).toMatchObject({
      connectionStatus: 'not_connected',
      platformAccountId: '101',
    });

    // Nothing to refresh with, and connecting again restores the account.
    expect((await client().post(`${base()}/refresh`, {})).status).toBe(409);
    await connect([{ id: '101', username: 'alpha_ig' }]);
    expect((await overview()).connection?.state).toBe('connected');
    expect(await accountRow(accountId)).toMatchObject({ connectionStatus: 'connected' });
    expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(1);
  });

  it('answers 404 when there is nothing to disconnect', async () => {
    expect((await client().delete(`${base()}/connection`)).status).toBe(404);
    expect((await overview()).connection).toBeNull();
  });
});

describe('connection state', () => {
  it('shows an expired login as needing to be connected again, everywhere', async () => {
    await connect([{ id: '701', username: 'iota_ig' }], client(), 60);
    const { account } = JSON.parse((await assign('iota_ig')).body) as {
      account: InstagramAccountDto;
    };
    const later = new Date(FIXED_NOW.getTime() + 61_000);
    const shown = await client().at(later).get(base());
    const parsed = (JSON.parse(shown.body) as { overview: MetaOverviewDto }).overview;
    expect(parsed.connection?.state).toBe('needs_attention');
    expect(parsed.accounts[0]?.assignment?.connectionStatus).toBe('needs_attention');
    expect((await client().at(later).post(`${base()}/refresh`, {})).status).toBe(409);

    // Account lists use the real clock, so move the expiry into the past.
    await withDb((db) =>
      db
        .update(schema.metaConnections)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .run(),
    );
    const { listAccountDtos } = await import('../src/accounts/routes.js');
    const dtos = await withDb((db) => listAccountDtos(db, workspaceId));
    expect(dtos.find((a) => a.id === account.assignment?.accountId)?.connectionStatus).toBe(
      'needs_attention',
    );
  });

  it('is not connected when no login has been made', async () => {
    const shown = await overview();
    expect(shown.connection).toBeNull();
    expect(shown.accounts).toEqual([]);
    expect(shown.workspaces.map((w) => [w.name, w.brands.map((b) => b.name)])).toEqual([
      ['Meta Workspace', ['Meta Brand', 'Second Brand']],
      ['Second Workspace', ['Third Brand']],
    ]);
  });
});

describe('through the whole app', () => {
  it('needs the session itself, because Access does not cover the login routes', async () => {
    const signedOut = anonymous();
    const start = await signedOut.getRedirect(START);
    expect(start.status).toBe(302);
    expect(start.headers.get('location')).toBe('/login');
    const callback = await signedOut.getRedirect(`${CALLBACK}?code=C&state=guess`);
    expect(callback.headers.get('location')).toBe('/login');
    expect((await signedOut.get(base())).status).toBe(401);
    expect((await signedOut.delete(`${base()}/connection`)).status).toBe(401);
  });

  it('lets a signed-in owner reach the page and keeps a member out', async () => {
    const owner = await anonymous().signIn('meta-owner@example.test');
    const page = await owner.get(base());
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ overview: { organisationId: orgId, connection: null } });
    const member = await anonymous().signIn('meta-member@example.test');
    expect((await member.get(base())).status).toBe(403);
    const started = await member.getRedirect(START);
    expect(started.headers.get('location')).toBe('/workspaces');
  });
});

// ---------- Facebook Pages ----------

interface FakePage {
  readonly id: string;
  readonly name: string;
  readonly link?: string;
  readonly username?: string;
}

const PAGES_PERMISSION_MESSAGE = '(#200) Requires pages_show_list permission to manage the object';
const pagesBase = (): string => `/api/v1/organisations/${orgId}/facebook/pages`;
const pageAssignmentPath = (id: string): string => `${pagesBase()}/${id}/assignment`;

const PAGE_ONE: FakePage = {
  id: '5001',
  name: 'Adopt Dont Shop',
  link: 'https://www.facebook.com/adoptdontshop',
  username: 'adoptdontshop',
};
const PAGE_TWO: FakePage = { id: '5002', name: 'Second Page' };

/** A whole login that also lists Pages, `perPage` at a time. */
async function connectWithPages(
  pages: readonly FakePage[],
  accounts: Array<{ id: string; username: string }> = [{ id: '101', username: 'alpha_ig' }],
  perPage = 100,
): Promise<Result> {
  meta.onPaged('me/accounts', pages, perPage);
  return connect(accounts);
}

async function pageRowId(name: string): Promise<string> {
  const found = (await overview()).facebook.pages.find((page) => page.name === name);
  expect(found, name).toBeDefined();
  return found?.id ?? '';
}

async function assignPage(
  name: string,
  target: { workspaceId: string; brandId: string } = { workspaceId, brandId },
  c: MetaTestClient = client(),
): Promise<Result> {
  return c.put(pageAssignmentPath(await pageRowId(name)), target);
}

function addFacebookAccount(
  handle: string,
  brand = brandId,
  workspace = workspaceId,
  extra: { profileUrl?: string } = {},
): Promise<string> {
  return withDb(
    (db) =>
      db
        .insert(schema.socialAccounts)
        .values({
          workspaceId: workspace,
          brandId: brand,
          platform: 'facebook',
          handle,
          ...extra,
        })
        .returning({ id: schema.socialAccounts.id })
        .get().id,
  );
}

describe('discovering Facebook Pages', () => {
  it('lists the Pages at login, with no token or Meta ID in what the page shows', async () => {
    const done = await connectWithPages([PAGE_ONE, PAGE_TWO]);
    expect(done.location).toBe(`${RESULT}connected`);
    const response = await client().get(base());
    expect(response.body).not.toContain('LONG-TOKEN-VALUE');
    expect(response.body).not.toContain('5001');
    const { facebook } = (JSON.parse(response.body) as { overview: MetaOverviewDto }).overview;
    expect(facebook).toMatchObject({ state: 'available', message: null });
    expect(facebook.checkedAt).toBe(FIXED_NOW.toISOString());
    expect(facebook.pages.map((page) => [page.name, page.link, page.username])).toEqual([
      ['Adopt Dont Shop', 'https://www.facebook.com/adoptdontshop', 'adoptdontshop'],
      ['Second Page', null, null],
    ]);
    expect(facebook.pages[0]).toMatchObject({ available: true, assignment: null });
  });

  it('follows the paging cursors and never the address that carries a token', async () => {
    const pages = ['A', 'B', 'C', 'D', 'E'].map((name, index) => ({
      id: String(6000 + index),
      name: `Page ${name}`,
    }));
    await connectWithPages(pages, undefined, 2);
    expect((await overview()).facebook.pages.map((page) => page.name)).toEqual(
      pages.map((page) => page.name),
    );
    const calls = meta.callsTo('GET', 'me/accounts');
    expect(calls.map((call) => call.params.get('after'))).toEqual([null, '2', '4']);
    expect(calls.every((call) => call.params.get('access_token') === 'LONG-TOKEN-VALUE')).toBe(
      true,
    );
    // Page access tokens are never asked for at discovery.
    expect(calls.every((call) => !(call.params.get('fields') ?? '').includes('access_token'))).toBe(
      true,
    );
  });

  it('keeps Instagram working and explains the state when the login lacks the Page permissions', async () => {
    meta.on('GET', 'me/accounts', graphError(200, PAGES_PERMISSION_MESSAGE));
    const done = await connect([{ id: '101', username: 'alpha_ig' }]);
    expect(done.location).toBe(`${RESULT}connected`);
    const shown = await overview();
    expect(shown.connection?.state).toBe('connected');
    expect(shown.accounts.map((account) => account.username)).toEqual(['alpha_ig']);
    expect(shown.facebook).toMatchObject({
      state: 'permission_missing',
      message: PAGES_PERMISSION_MESSAGE,
      pages: [],
    });
    expect(JSON.stringify(shown)).not.toContain('LONG-TOKEN-VALUE');
    // Instagram assignment still works.
    expect((await assign('alpha_ig')).status).toBe(200);
  });

  it('records another failure as a state that does not stop the login', async () => {
    meta.on('GET', 'me/accounts', { throws: 'timeout' });
    expect((await connect([{ id: '101', username: 'alpha_ig' }])).location).toBe(
      `${RESULT}connected`,
    );
    expect((await overview()).facebook).toMatchObject({
      state: 'error',
      message: 'Meta did not answer in time.',
    });
  });

  it('connects with Pages alone, and still refuses a login that shares nothing', async () => {
    meta.on('GET', 'oauth/access_token', { body: { access_token: 'LONG-TOKEN-VALUE' } });
    meta.on('GET', 'me/assigned_instagram_accounts', { body: { data: [] } });
    meta.onPaged('me/accounts', [PAGE_ONE], 100);
    const state = await startLogin();
    const done = await client().get(`${CALLBACK}?code=C&state=${state}`);
    expect(done.location).toBe(`${RESULT}connected`);
    const shown = await overview();
    expect(shown.accounts).toEqual([]);
    expect(shown.facebook.pages).toHaveLength(1);

    await withDb((db) => db.delete(schema.metaConnections).run());
    meta.onPaged('me/accounts', [], 100);
    const nothing = await client().get(`${CALLBACK}?code=C&state=${await startLogin()}`);
    expect(nothing.location).toBe(`${RESULT}no_accounts`);
  });

  it('refresh reads the Pages again, marks a missing Page unavailable and keeps its history', async () => {
    await connectWithPages([PAGE_ONE, PAGE_TWO]);
    await assignPage('Adopt Dont Shop');
    meta.onPaged('me/accounts', [PAGE_TWO, { id: '5003', name: 'Third Page' }], 100);
    const refreshed = await client().post(`${base()}/refresh`, {});
    expect(refreshed.status).toBe(200);
    const { facebook } = (JSON.parse(refreshed.body) as { overview: MetaOverviewDto }).overview;
    expect(facebook.pages.map((page) => [page.name, page.available])).toEqual([
      ['Adopt Dont Shop', false],
      ['Second Page', true],
      ['Third Page', true],
    ]);
    // The account assigned to the vanished Page needs a new login, and is still linked.
    expect(facebook.pages[0]?.assignment?.connectionStatus).toBe('needs_attention');
    const row = await accountRow(facebook.pages[0]?.assignment?.accountId ?? '');
    expect(row?.platformAccountId).toBe('5001');
    expect(row?.metaConnectionId).not.toBeNull();
    // A Page that comes back is available again.
    meta.onPaged('me/accounts', [PAGE_ONE], 100);
    const back = (
      JSON.parse((await client().post(`${base()}/refresh`, {})).body) as {
        overview: MetaOverviewDto;
      }
    ).overview;
    expect(back.facebook.pages.find((page) => page.name === 'Adopt Dont Shop')).toMatchObject({
      available: true,
      assignment: { connectionStatus: 'connected' },
    });
  });

  it('refresh keeps Instagram working and records the state when Page permissions are missing', async () => {
    await connectWithPages([PAGE_ONE]);
    await assignPage('Adopt Dont Shop');
    await assign('alpha_ig');
    meta.on('GET', 'me/accounts', graphError(10, 'Application does not have permission'));
    const refreshed = await client().post(`${base()}/refresh`, {});
    expect(refreshed.status).toBe(200);
    const shown = (JSON.parse(refreshed.body) as { overview: MetaOverviewDto }).overview;
    expect(shown.facebook).toMatchObject({
      state: 'permission_missing',
      message: 'Application does not have permission',
    });
    // The Page already discovered is kept, and its account needs the login made again.
    expect(shown.facebook.pages).toHaveLength(1);
    expect(shown.facebook.pages[0]?.assignment?.connectionStatus).toBe('needs_attention');
    expect(shown.accounts[0]?.assignment?.connectionStatus).toBe('connected');
    expect(shown.connection?.state).toBe('connected');
  });

  it('a failure other than permissions changes no account', async () => {
    await connectWithPages([PAGE_ONE]);
    await assignPage('Adopt Dont Shop');
    meta.on(
      'GET',
      'me/accounts',
      graphError(2, 'Service temporarily unavailable', { status: 503 }),
    );
    const shown = (
      JSON.parse((await client().post(`${base()}/refresh`, {})).body) as {
        overview: MetaOverviewDto;
      }
    ).overview;
    expect(shown.facebook.state).toBe('error');
    expect(shown.facebook.pages[0]?.assignment?.connectionStatus).toBe('connected');
  });

  it('a login made before Pages were supported shows as not checked', async () => {
    await connectWithPages([PAGE_ONE]);
    await withDb((db) =>
      db
        .update(schema.metaConnections)
        .set({ facebookPagesState: 'not_checked', facebookPagesCheckedAt: null })
        .run(),
    );
    expect((await overview()).facebook).toMatchObject({ state: 'not_checked', checkedAt: null });
  });
});

describe('assigning Facebook Pages', () => {
  it('creates a Facebook account named after the Page, linked, with the Page address as profile', async () => {
    await connectWithPages([PAGE_ONE]);
    const response = await assignPage('Adopt Dont Shop');
    expect(response.status).toBe(200);
    expect(response.body).not.toContain('LONG-TOKEN-VALUE');
    const { page } = JSON.parse(response.body) as {
      page: { assignment: { accountId: string } | null };
    };
    const row = await accountRow(page.assignment?.accountId ?? '');
    const [connection] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(row).toMatchObject({
      platform: 'facebook',
      handle: 'Adopt Dont Shop',
      platformAccountId: '5001',
      profileUrl: 'https://www.facebook.com/adoptdontshop',
      connectionStatus: 'connected',
      workspaceId,
      brandId,
      metaConnectionId: connection?.id,
    });
  });

  it('links a hand-made Facebook account with the same name in the brand, ignoring case', async () => {
    const existing = await addFacebookAccount('adopt dont shop');
    await connectWithPages([PAGE_ONE]);
    expect((await assignPage('Adopt Dont Shop')).status).toBe(200);
    const rows = await withDb((db) => db.select().from(schema.socialAccounts).all());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: existing,
      handle: 'adopt dont shop',
      platformAccountId: '5001',
      profileUrl: 'https://www.facebook.com/adoptdontshop',
    });
  });

  it('keeps a profile address it was not given a usable one for', async () => {
    const existing = await addFacebookAccount('Second Page', brandId, workspaceId, {
      profileUrl: 'https://www.facebook.com/typed-by-hand',
    });
    await connectWithPages([
      PAGE_TWO,
      { id: '5009', name: 'Odd Link', link: 'https://evil.test/x' },
    ]);
    await assignPage('Second Page');
    expect((await accountRow(existing))?.profileUrl).toBe('https://www.facebook.com/typed-by-hand');
    const odd = JSON.parse((await assignPage('Odd Link')).body) as {
      page: { assignment: { accountId: string } };
    };
    expect((await accountRow(odd.page.assignment.accountId))?.profileUrl).toBeNull();
  });

  it('does not touch Instagram accounts or confuse an Instagram handle with a Page name', async () => {
    const instagram = await addAccount('second page');
    await connectWithPages([PAGE_TWO]);
    await assignPage('Second Page');
    const rows = await withDb((db) => db.select().from(schema.socialAccounts).all());
    expect(rows.map((row) => row.platform).sort()).toEqual(['facebook', 'instagram']);
    expect((await accountRow(instagram))?.platformAccountId).toBeNull();
  });

  it('moves an unused account to another brand and workspace', async () => {
    await connectWithPages([PAGE_ONE]);
    const first = JSON.parse((await assignPage('Adopt Dont Shop')).body) as {
      page: { assignment: { accountId: string } };
    };
    const moved = await assignPage('Adopt Dont Shop', {
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
    });
    expect(moved.status).toBe(200);
    expect(await accountRow(first.page.assignment.accountId)).toMatchObject({
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
    });
    expect(await withDb((db) => db.select().from(schema.socialAccounts).all())).toHaveLength(1);
  });

  it('refuses to move a Page with scheduled or publishing posts, and says how many', async () => {
    await connectWithPages([PAGE_ONE]);
    const { page } = JSON.parse((await assignPage('Adopt Dont Shop')).body) as {
      page: { assignment: { accountId: string } };
    };
    await addVariant(page.assignment.accountId, 'scheduled');
    await addVariant(page.assignment.accountId, 'publishing');
    const refused = await assignPage('Adopt Dont Shop', {
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('Adopt Dont Shop has 2 posts scheduled or publishing');
    expect(await accountRow(page.assignment.accountId)).toMatchObject({ workspaceId, brandId });
  });

  it('refuses to move a Page that drafts or past posts still use', async () => {
    await connectWithPages([PAGE_ONE]);
    const { page } = JSON.parse((await assignPage('Adopt Dont Shop')).body) as {
      page: { assignment: { accountId: string } };
    };
    await addVariant(page.assignment.accountId, 'draft');
    const refused = await assignPage('Adopt Dont Shop', {
      workspaceId: secondWorkspaceId,
      brandId: thirdBrandId,
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('used by 1 post in Meta Workspace');
  });

  it('refuses a brand outside the workspace, a Page that is already another account, or one Meta dropped', async () => {
    await connectWithPages([PAGE_ONE, PAGE_TWO]);
    expect(
      (await assignPage('Adopt Dont Shop', { workspaceId, brandId: thirdBrandId })).status,
    ).toBe(409);
    await withDb((db) =>
      db
        .insert(schema.socialAccounts)
        .values({
          workspaceId,
          brandId,
          platform: 'facebook',
          handle: 'Second Page',
          platformAccountId: '9999',
        })
        .run(),
    );
    const clash = await assignPage('Second Page');
    expect(clash.status).toBe(409);
    expect(clash.body).toContain('different Facebook Page');
    meta.onPaged('me/accounts', [PAGE_TWO], 100);
    await client().post(`${base()}/refresh`, {});
    const gone = await assignPage('Adopt Dont Shop');
    expect(gone.status).toBe(409);
    expect(gone.body).toContain('no longer available');
  });

  it('only lets an organisation owner or admin assign, unassign or see Pages', async () => {
    await connectWithPages([PAGE_ONE]);
    const id = await pageRowId('Adopt Dont Shop');
    expect((await client(adminId).get(base())).status).toBe(200);
    for (const userId of [memberId, workspaceAdminId]) {
      const c = client(userId);
      expect((await c.put(pageAssignmentPath(id), { workspaceId, brandId })).status).toBe(403);
      expect((await c.delete(pageAssignmentPath(id))).status).toBe(403);
    }
    expect(
      (await client(outsiderId).put(pageAssignmentPath(id), { workspaceId, brandId })).status,
    ).toBe(404);
    expect((await client(null).delete(pageAssignmentPath(id))).status).toBe(401);
    expect((await overview()).facebook.pages[0]?.assignment).toBeNull();
    // An Instagram row ID is not a Page.
    const instagramId = await rowId('alpha_ig');
    expect(
      (await client().put(pageAssignmentPath(instagramId), { workspaceId, brandId })).status,
    ).toBe(404);
  });
});

describe('unassigning Facebook Pages ("Do not use")', () => {
  it('unlinks the account, which goes back to being posted by hand, and keeps its history', async () => {
    await connectWithPages([PAGE_ONE]);
    const { page } = JSON.parse((await assignPage('Adopt Dont Shop')).body) as {
      page: { assignment: { accountId: string } };
    };
    const accountId = page.assignment.accountId;
    await addVariant(accountId, 'published');
    const { listAccountDtos } = await import('../src/accounts/routes.js');
    const modeOf = async () =>
      (await withDb((db) => listAccountDtos(db, workspaceId))).find((a) => a.id === accountId)
        ?.publishMode;
    expect(await modeOf()).toBe('automatic');

    const done = await client().delete(pageAssignmentPath(await pageRowId('Adopt Dont Shop')));
    expect(done.status).toBe(200);
    expect(JSON.parse(done.body)).toMatchObject({ page: { assignment: null } });
    expect(await accountRow(accountId)).toMatchObject({
      platformAccountId: null,
      metaConnectionId: null,
      connectionStatus: 'not_connected',
      handle: 'Adopt Dont Shop',
    });
    expect(await modeOf()).toBe('manual');
    // It can be assigned again.
    expect((await assignPage('Adopt Dont Shop')).status).toBe(200);
    expect(await modeOf()).toBe('automatic');
  });

  it('is refused while posts are scheduled or publishing, and then changes nothing', async () => {
    await connectWithPages([PAGE_ONE]);
    const { page } = JSON.parse((await assignPage('Adopt Dont Shop')).body) as {
      page: { assignment: { accountId: string } };
    };
    await addVariant(page.assignment.accountId, 'scheduled');
    const refused = await client().delete(pageAssignmentPath(await pageRowId('Adopt Dont Shop')));
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('1 post scheduled or publishing');
    expect((await accountRow(page.assignment.accountId))?.platformAccountId).toBe('5001');
  });

  it('does nothing for a Page that is not assigned', async () => {
    await connectWithPages([PAGE_ONE]);
    const done = await client().delete(pageAssignmentPath(await pageRowId('Adopt Dont Shop')));
    expect(done.status).toBe(200);
  });
});

describe('Facebook accounts and the login', () => {
  it('disconnecting stops publishing to a linked Page without unlinking it', async () => {
    await connectWithPages([PAGE_ONE]);
    const { page } = JSON.parse((await assignPage('Adopt Dont Shop')).body) as {
      page: { assignment: { accountId: string } };
    };
    await client().delete(`${base()}/connection`);
    const row = await accountRow(page.assignment.accountId);
    expect(row).toMatchObject({ connectionStatus: 'not_connected', platformAccountId: '5001' });
    expect(row?.metaConnectionId).not.toBeNull();
  });

  it('reconnecting restores a linked Page, and Instagram accounts are not confused with Pages', async () => {
    await connectWithPages([PAGE_ONE]);
    await assign('alpha_ig');
    await assignPage('Adopt Dont Shop');
    await client().delete(`${base()}/connection`);
    await connectWithPages([PAGE_ONE]);
    const shown = await overview();
    expect(shown.facebook.pages[0]?.assignment?.connectionStatus).toBe('connected');
    expect(shown.accounts[0]?.assignment?.connectionStatus).toBe('connected');
  });

  it('a token Meta refuses marks Page accounts as needing a new login, like Instagram accounts', async () => {
    await connectWithPages([PAGE_ONE]);
    await assign('alpha_ig');
    await assignPage('Adopt Dont Shop');
    meta.on(
      'GET',
      'me/assigned_instagram_accounts',
      graphError(190, 'Invalid OAuth access token.'),
    );
    expect((await client().post(`${base()}/refresh`, {})).status).toBe(409);
    const shown = await overview();
    expect(shown.connection?.state).toBe('needs_attention');
    expect(shown.facebook.pages[0]?.assignment?.connectionStatus).toBe('needs_attention');
    expect(shown.accounts[0]?.assignment?.connectionStatus).toBe('needs_attention');
  });
});
