import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { requireUser } from '../src/auth/middleware.js';
import type { AppEnv } from '../src/auth/middleware.js';
import { schema } from '../src/db/index.js';
import { toErrorResponse } from '../src/http/errors.js';
import { silentLogger } from '../src/logger.js';
import { metaAccountRoutes } from '../src/meta/account-routes.js';
import type { MetaConfig } from '../src/meta/config.js';
import { createGraphClient } from '../src/meta/graph.js';
import { metaOAuthRoutes, STATE_LIFETIME_MS } from '../src/meta/oauth-routes.js';
import { decryptToken } from '../src/meta/token-crypto.js';
import { FakeMeta, graphError } from './fake-meta.js';
import {
  ORIGIN,
  addWorkspaceMember,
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
        metaAccountRoutes(app.db, () => now),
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
  delete = (path: string) => this.request('DELETE', path);
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

let ownerId: string;
let otherId: string;
let editorId: string;
let workspaceId: string;
let otherWorkspaceId: string;
let brandId: string;
let meta: FakeMeta;

beforeAll(async () => {
  const org = await createOrganisation('Meta Org');
  ownerId = (await createUser('meta-owner', { organisationId: org, role: 'owner' })).id;
  editorId = (await createUser('meta-editor', { organisationId: org, role: 'member' })).id;
  otherId = (await createUser('meta-outsider')).id;
  workspaceId = await createWorkspace(org, 'Meta Workspace');
  otherWorkspaceId = await createWorkspace(
    await createOrganisation('Other Org'),
    'Other Workspace',
  );
  brandId = await createBrand(workspaceId, 'Meta Brand');
  await addWorkspaceMember(workspaceId, editorId, 'editor');
});

beforeEach(async () => {
  meta = new FakeMeta();
  await withDb((db) => {
    db.delete(schema.metaOauthStates).run();
    db.update(schema.socialAccounts).set({ metaConnectionId: null, instagramUserId: null }).run();
    db.delete(schema.metaConnections).run();
    db.delete(schema.socialAccounts).run();
  });
});

/** Signed in as the owner unless told otherwise; `null` is signed out. */
const client = (userId: string | null = ownerId) => new MetaTestClient(meta, userId ?? undefined);

/** Starts a login and returns the state Meta would send back. */
async function startLogin(c: MetaTestClient = client()): Promise<string> {
  const started = await c.get(`/api/v1/oauth/meta/start?workspaceId=${workspaceId}`);
  const state = new URL(started.location ?? '').searchParams.get('state');
  expect(state).toBeTruthy();
  return state ?? '';
}

function metaGrants(accounts: Array<{ id: string; username: string }>, expiresIn = 5183944) {
  meta.on('GET', 'oauth/access_token', {
    body: { access_token: 'LONG-TOKEN-VALUE', expires_in: expiresIn },
  });
  meta.on('GET', 'me/assigned_instagram_accounts', { body: { data: accounts } });
}

describe('starting a login', () => {
  it('redirects to Meta with the configuration ID and a stored, hashed state', async () => {
    const started = await client().get(`/api/v1/oauth/meta/start?workspaceId=${workspaceId}`);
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
    expect(rows[0]?.workspaceId).toBe(workspaceId);
    expect(rows[0]?.expiresAt.getTime()).toBe(FIXED_NOW.getTime() + STATE_LIFETIME_MS);
  });

  it('sends a signed-out visitor to sign in and stores nothing', async () => {
    const started = await client(null).get(`/api/v1/oauth/meta/start?workspaceId=${workspaceId}`);
    expect(started.location).toBe('/login');
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('refuses people who cannot manage the workspace, without saying why', async () => {
    for (const userId of [editorId, otherId]) {
      const started = await client(userId).get(
        `/api/v1/oauth/meta/start?workspaceId=${workspaceId}`,
      );
      expect(started.location).toBe('/workspaces');
    }
    const unknown = await client().get(`/api/v1/oauth/meta/start?workspaceId=${otherWorkspaceId}`);
    expect(unknown.location).toBe('/workspaces');
    const bad = await client().get('/api/v1/oauth/meta/start?workspaceId=nope');
    expect(bad.location).toBe('/workspaces');
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('says the app secret is not configured instead of starting', async () => {
    const started = await client()
      .withConfig({ ...CONFIG, appSecret: undefined })
      .get(`/api/v1/oauth/meta/start?workspaceId=${workspaceId}`);
    expect(started.location).toBe(`/workspaces/${workspaceId}?meta=not_configured`);
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });
});

describe('the callback and its state', () => {
  it('stores an encrypted token and the discovered accounts, and shows no token anywhere', async () => {
    metaGrants([{ id: '17841000000000001', username: 'Alpha_IG' }]);
    const state = await startLogin();
    const done = await client().get(`/api/v1/oauth/meta/callback?code=CODE123&state=${state}`);
    expect(done.status).toBe(302);
    expect(done.location).toBe(`/workspaces/${workspaceId}?meta=connected`);
    expect(done.body).not.toContain('LONG-TOKEN-VALUE');

    const exchange = meta.callsTo('GET', 'oauth/access_token')[0];
    expect(exchange?.params.get('code')).toBe('CODE123');
    expect(exchange?.params.get('client_id')).toBe('111');
    expect(exchange?.params.get('client_secret')).toBe(SECRET);
    expect(exchange?.params.get('redirect_uri')).toBe(`${ORIGIN}/api/v1/oauth/meta/callback`);

    const [row] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(row?.tokenCiphertext).not.toContain('LONG-TOKEN-VALUE');
    expect(row?.discovered).toEqual([
      { instagramUserId: '17841000000000001', username: 'alpha_ig' },
    ]);
    expect(row?.expiresAt?.getTime()).toBe(FIXED_NOW.getTime() + 5183944 * 1000);
    expect(await decryptToken(row?.tokenCiphertext ?? '', SECRET, row?.id ?? '')).toBe(
      'LONG-TOKEN-VALUE',
    );

    const pending = await client().get(`/api/v1/workspaces/${workspaceId}/meta/pending`);
    expect(pending.body).not.toContain('LONG-TOKEN-VALUE');
    expect(pending.body).not.toContain(row?.tokenCiphertext ?? 'x');
  });

  it('cannot be used twice', async () => {
    metaGrants([{ id: '1', username: 'a' }]);
    const state = await startLogin();
    const first = await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    const second = await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    expect(first.location).toContain('meta=connected');
    expect(second.location).toBe('/workspaces?meta=state_invalid');
    expect(meta.callsTo('GET', 'oauth/access_token')).toHaveLength(1);
  });

  it('expires after ten minutes', async () => {
    metaGrants([{ id: '1', username: 'a' }]);
    const state = await startLogin();
    const late = new Date(FIXED_NOW.getTime() + STATE_LIFETIME_MS + 1000);
    const done = await client().at(late).get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    expect(done.location).toBe('/workspaces?meta=state_invalid');
    expect(meta.calls).toHaveLength(0);
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('is refused for another user and is not used up by them', async () => {
    metaGrants([{ id: '1', username: 'a' }]);
    const state = await startLogin();
    const wrong = await client(editorId).get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    expect(wrong.location).toBe('/workspaces?meta=state_invalid');
    expect(meta.calls).toHaveLength(0);
    const right = await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    expect(right.location).toContain('meta=connected');
  });

  it('rejects a missing or unknown state, and a signed-out caller', async () => {
    expect((await client().get('/api/v1/oauth/meta/callback?code=C')).location).toBe(
      '/workspaces?meta=state_invalid',
    );
    expect((await client().get('/api/v1/oauth/meta/callback?code=C&state=guess')).location).toBe(
      '/workspaces?meta=state_invalid',
    );
    const signedOut = await client(null).get('/api/v1/oauth/meta/callback?code=C&state=guess');
    expect(signedOut.location).toBe('/login');
    expect(signedOut.body).toBe('');
    expect(meta.calls).toHaveLength(0);
  });

  it('handles the user declining, and uses the state up', async () => {
    const state = await startLogin();
    const denied = await client().get(
      `/api/v1/oauth/meta/callback?error=access_denied&error_reason=user_denied&error_description=secret+words&state=${state}`,
    );
    expect(denied.location).toBe(`/workspaces/${workspaceId}?meta=denied`);
    expect(denied.location).not.toContain('secret');
    expect(meta.calls).toHaveLength(0);
    expect(await withDb((db) => db.select().from(schema.metaOauthStates).all())).toHaveLength(0);
  });

  it('reports a failed code exchange without storing anything', async () => {
    meta.on('GET', 'oauth/access_token', graphError(100, 'Invalid verification code format.'));
    const state = await startLogin();
    const done = await client().get(`/api/v1/oauth/meta/callback?code=BAD&state=${state}`);
    expect(done.location).toBe(`/workspaces/${workspaceId}?meta=exchange_failed`);
    expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(0);
  });

  it('reports a login that shared no Instagram accounts', async () => {
    metaGrants([]);
    meta.on('GET', 'me/accounts', { body: { data: [{ id: 'page', name: 'A page' }] } });
    const state = await startLogin();
    const done = await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    expect(done.location).toBe(`/workspaces/${workspaceId}?meta=no_accounts`);
    expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(0);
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
    const done = await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    expect(done.location).toContain('meta=connected');
    const [row] = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(row?.discovered).toEqual([{ instagramUserId: '55', username: 'beta' }]);
    expect(row?.expiresAt).toBeNull();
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
    await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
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
      .get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    expect(done.location).toBe(`/workspaces/${workspaceId}?meta=not_configured`);
  });
});

describe('choosing accounts', () => {
  async function connect(accounts: Array<{ id: string; username: string }>): Promise<string> {
    metaGrants(accounts);
    const state = await startLogin();
    await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    const pending = await client().get(`/api/v1/workspaces/${workspaceId}/meta/pending`);
    return (
      (JSON.parse(pending.body) as { connections: Array<{ id: string }> }).connections[0]?.id ?? ''
    );
  }

  function addAccount(handle: string): Promise<string> {
    return withDb(
      (db) =>
        db
          .insert(schema.socialAccounts)
          .values({ workspaceId, brandId, platform: 'instagram', handle })
          .returning({ id: schema.socialAccounts.id })
          .get().id,
    );
  }

  it('offers matching accounts and links one, adds one, and forgets the rest', async () => {
    const existing = await addAccount('alpha_ig');
    const connectionId = await connect([
      { id: '101', username: 'alpha_ig' },
      { id: '102', username: 'beta_ig' },
      { id: '103', username: 'skipped_ig' },
    ]);
    const pending = JSON.parse(
      (await client().get(`/api/v1/workspaces/${workspaceId}/meta/pending`)).body,
    ) as {
      connections: Array<{
        accounts: Array<{ username: string; matchingAccountId: string | null }>;
      }>;
    };
    const byName = new Map(pending.connections[0]?.accounts.map((a) => [a.username, a]));
    expect(byName.get('alpha_ig')?.matchingAccountId).toBe(existing);
    expect(byName.get('beta_ig')?.matchingAccountId).toBeNull();

    const linked = await client().post(`/api/v1/workspaces/${workspaceId}/meta/link`, {
      connectionId,
      links: [
        { instagramUserId: '101', accountId: existing },
        { instagramUserId: '102', brandId },
      ],
    });
    expect(linked.status).toBe(200);
    expect(linked.body).not.toContain('LONG-TOKEN-VALUE');
    const accounts = (
      JSON.parse(linked.body) as {
        accounts: Array<{
          handle: string;
          connectionStatus: string;
          connectionExpiresAt: string | null;
        }>;
      }
    ).accounts;
    expect(accounts.map((a) => [a.handle, a.connectionStatus])).toEqual([
      ['alpha_ig', 'connected'],
      ['beta_ig', 'connected'],
    ]);
    expect(accounts[0]?.connectionExpiresAt).toBe(
      new Date(FIXED_NOW.getTime() + 5183944 * 1000).toISOString(),
    );
    expect(JSON.stringify(accounts)).not.toContain('17841');

    const rows = await withDb((db) => db.select().from(schema.socialAccounts).all());
    expect(rows.find((r) => r.handle === 'alpha_ig')?.instagramUserId).toBe('101');
    // Nothing is waiting any more, and the third account was not added.
    const after = JSON.parse(
      (await client().get(`/api/v1/workspaces/${workspaceId}/meta/pending`)).body,
    ) as {
      connections: unknown[];
    };
    expect(after.connections).toHaveLength(0);
    expect(rows.some((r) => r.handle === 'skipped_ig')).toBe(false);
    const again = await client().post(`/api/v1/workspaces/${workspaceId}/meta/link`, {
      connectionId,
      links: [{ instagramUserId: '101', accountId: existing }],
    });
    expect(again.status).toBe(404);
  });

  it('refuses an Instagram account that was not part of the login', async () => {
    const existing = await addAccount('gamma_ig');
    const connectionId = await connect([{ id: '201', username: 'gamma_ig' }]);
    const response = await client().post(`/api/v1/workspaces/${workspaceId}/meta/link`, {
      connectionId,
      links: [{ instagramUserId: '999', accountId: existing }],
    });
    expect(response.status).toBe(400);
  });

  it('keeps everything unchanged when one link fails', async () => {
    const existing = await addAccount('delta_ig');
    await addAccount('epsilon_ig');
    const connectionId = await connect([
      { id: '301', username: 'delta_ig' },
      { id: '302', username: 'epsilon_ig' },
    ]);
    const response = await client().post(`/api/v1/workspaces/${workspaceId}/meta/link`, {
      connectionId,
      links: [
        { instagramUserId: '301', accountId: existing },
        // epsilon_ig already exists, so adding it as new is a conflict.
        { instagramUserId: '302', brandId },
      ],
    });
    expect(response.status).toBe(409);
    const rows = await withDb((db) => db.select().from(schema.socialAccounts).all());
    expect(
      rows.every((r) => r.instagramUserId === null && r.connectionStatus === 'not_connected'),
    ).toBe(true);
    const pending = JSON.parse(
      (await client().get(`/api/v1/workspaces/${workspaceId}/meta/pending`)).body,
    ) as {
      connections: unknown[];
    };
    expect(pending.connections).toHaveLength(1);
  });

  it('keeps the choice for people who can manage the workspace only', async () => {
    const connectionId = await connect([{ id: '401', username: 'zeta_ig' }]);
    const link = { connectionId, links: [{ instagramUserId: '401', brandId }] };
    expect(
      (await client(editorId).get(`/api/v1/workspaces/${workspaceId}/meta/pending`)).status,
    ).toBe(403);
    expect(
      (await client(editorId).post(`/api/v1/workspaces/${workspaceId}/meta/link`, link)).status,
    ).toBe(403);
    expect(
      (await client(otherId).post(`/api/v1/workspaces/${workspaceId}/meta/link`, link)).status,
    ).toBe(404);
    expect((await client(null).get(`/api/v1/workspaces/${workspaceId}/meta/pending`)).status).toBe(
      401,
    );
  });

  it('can cancel a pending login, which deletes the stored token', async () => {
    const connectionId = await connect([{ id: '501', username: 'eta_ig' }]);
    const cancelled = await client().delete(
      `/api/v1/workspaces/${workspaceId}/meta/pending/${connectionId}`,
    );
    expect(cancelled.status).toBe(204);
    expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(0);
  });

  it('disconnects an account and removes the unused token', async () => {
    const existing = await addAccount('theta_ig');
    const connectionId = await connect([{ id: '601', username: 'theta_ig' }]);
    await client().post(`/api/v1/workspaces/${workspaceId}/meta/link`, {
      connectionId,
      links: [{ instagramUserId: '601', accountId: existing }],
    });
    expect(
      (await client(editorId).post(`/api/v1/accounts/${existing}/disconnect`, {})).status,
    ).toBe(403);
    const response = await client().post(`/api/v1/accounts/${existing}/disconnect`, {});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      account: { connectionStatus: 'not_connected', connectionExpiresAt: null },
    });
    const [row] = await withDb((db) =>
      db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, existing)).all(),
    );
    expect(row?.instagramUserId).toBeNull();
    expect(await withDb((db) => db.select().from(schema.metaConnections).all())).toHaveLength(0);
  });

  it('shows an expired connection as needing to be connected again', async () => {
    const existing = await addAccount('iota_ig');
    metaGrants([{ id: '701', username: 'iota_ig' }], 60);
    meta.on('GET', 'oauth/access_token', { body: { access_token: 'SHORTLIVED', expires_in: 60 } });
    const state = await startLogin();
    await client().get(`/api/v1/oauth/meta/callback?code=C&state=${state}`);
    const connectionId = (
      JSON.parse((await client().get(`/api/v1/workspaces/${workspaceId}/meta/pending`)).body) as {
        connections: Array<{ id: string }>;
      }
    ).connections[0]?.id;
    await client().post(`/api/v1/workspaces/${workspaceId}/meta/link`, {
      connectionId,
      links: [{ instagramUserId: '701', accountId: existing }],
    });
    // The 60 second token is past its expiry now. Account lists use the real clock.
    await new Promise((done) => setTimeout(done, 5));
    await withDb((db) =>
      db
        .update(schema.metaConnections)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .run(),
    );
    const { listAccountDtos } = await import('../src/accounts/routes.js');
    const dtos = await withDb((db) => listAccountDtos(db, workspaceId));
    expect(dtos[0]?.connectionStatus).toBe('needs_attention');
  });
});
