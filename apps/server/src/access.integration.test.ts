import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '@sp/config';
import { loadBaseEnv } from '@sp/config';
import type { OrganisationRole, WorkspaceRole } from '@sp/contracts';
import { createDatabase, runMigrations, schema } from '@sp/database';
import type { DatabaseHandle } from '@sp/database';
import { createApp } from './app.js';
import { hashPassword } from './auth/passwords.js';
import { createAttemptLimiter } from './auth/rate-limit.js';
import { SESSION_COOKIE } from './auth/sessions.js';
import {
  INITIAL_WORKSPACES,
  SetupError,
  createOwner,
  seedInitialStructure,
  setPassword,
} from './setup.js';

/**
 * Sign-in and workspace isolation against a real PostgreSQL (DATABASE_URL must be set).
 *
 * Two organisations are created with unique names, so the tests do not depend on, or
 * disturb, whatever else is in the database:
 *
 *   Org A: alice (owner)   bob (member; editor in A1 only)   carol (member; admin in A2 only)
 *          workspaces A1, A2, each with one brand
 *   Org B: dave (owner)
 *          workspace B1 with one brand
 */
const env = loadBaseEnv();
const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const migrationsFolder = path.resolve(import.meta.dirname, '../../../packages/database/migrations');
const run = randomUUID().slice(0, 8);
const PASSWORD = 'a-long-test-password';
const MAX_FAILURES = 5;

let database: DatabaseHandle;
let app: ReturnType<typeof createApp>;
const ids = { orgA: '', orgB: '', a1: '', a2: '', b1: '', brandA1: '', brandA2: '', brandB1: '' };
const emails = {
  alice: `alice-${run}@example.test`,
  bob: `bob-${run}@example.test`,
  carol: `carol-${run}@example.test`,
  dave: `dave-${run}@example.test`,
};

function buildApp() {
  return createApp({
    logger: silentLogger,
    db: database.db,
    loginLimiter: createAttemptLimiter({ maxFailures: MAX_FAILURES, windowMs: 60_000 }),
    secureCookies: false,
    trustProxyHops: 0,
    pingDatabase: async () => true,
    pingRedis: async () => true,
    pingWorker: async () => ({ pong: true, processedAt: new Date().toISOString() }),
  });
}

/** A client that keeps its session cookie, signed in as the given person. */
async function signIn(email: string) {
  const agent = request.agent(app);
  const response = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
  expect(response.status).toBe(200);
  return agent;
}

beforeAll(async () => {
  await runMigrations(env.DATABASE_URL, migrationsFolder);
  database = createDatabase(env.DATABASE_URL);
  const { db } = database;
  const passwordHash = await hashPassword(PASSWORD);

  const insertOne = async <T extends { id: string }>(rows: Promise<T[]>): Promise<string> => {
    const row = (await rows)[0];
    if (row === undefined) throw new Error('Insert returned no row');
    return row.id;
  };
  const org = (label: string) =>
    insertOne(
      db
        .insert(schema.organisations)
        .values({ name: `Org ${label} ${run}`, slug: `org-${label}-${run}` })
        .returning({ id: schema.organisations.id }),
    );
  const user = (email: string, name: string) =>
    insertOne(
      db
        .insert(schema.users)
        .values({ email, name, passwordHash })
        .returning({ id: schema.users.id }),
    );
  const workspace = (organisationId: string, slug: string) =>
    insertOne(
      db
        .insert(schema.workspaces)
        .values({ organisationId, name: `Workspace ${slug}`, slug })
        .returning({ id: schema.workspaces.id }),
    );
  const brand = (workspaceId: string, slug: string) =>
    insertOne(
      db
        .insert(schema.brands)
        .values({ workspaceId, name: `Brand ${slug}`, slug })
        .returning({ id: schema.brands.id }),
    );
  const orgMember = (organisationId: string, userId: string, role: OrganisationRole) =>
    db.insert(schema.organisationMemberships).values({ organisationId, userId, role });
  const workspaceMember = (workspaceId: string, userId: string, role: WorkspaceRole) =>
    db.insert(schema.workspaceMemberships).values({ workspaceId, userId, role });

  ids.orgA = await org('a');
  ids.orgB = await org('b');
  const [alice, bob, carol, dave] = await Promise.all([
    user(emails.alice, 'Alice'),
    user(emails.bob, 'Bob'),
    user(emails.carol, 'Carol'),
    user(emails.dave, 'Dave'),
  ]);
  ids.a1 = await workspace(ids.orgA, 'a1');
  ids.a2 = await workspace(ids.orgA, 'a2');
  ids.b1 = await workspace(ids.orgB, 'b1');
  ids.brandA1 = await brand(ids.a1, 'brand-a1');
  ids.brandA2 = await brand(ids.a2, 'brand-a2');
  ids.brandB1 = await brand(ids.b1, 'brand-b1');
  await orgMember(ids.orgA, alice, 'owner');
  await orgMember(ids.orgA, bob, 'member');
  await orgMember(ids.orgA, carol, 'member');
  await orgMember(ids.orgB, dave, 'owner');
  await workspaceMember(ids.a1, bob, 'editor');
  await workspaceMember(ids.a2, carol, 'admin');

  app = buildApp();
});

afterAll(async () => {
  await database.close();
});

describe('sign-in', () => {
  it('rejects a wrong password and an unknown email with the same answer', async () => {
    const wrongPassword = await request(buildApp())
      .post('/api/v1/auth/login')
      .send({ email: emails.alice, password: 'not-the-password' });
    const unknownEmail = await request(buildApp())
      .post('/api/v1/auth/login')
      .send({ email: `nobody-${run}@example.test`, password: PASSWORD });
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body).toEqual(wrongPassword.body);
  });

  it('signs in whatever the case of the email, and sets an HttpOnly cookie', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: emails.alice.toUpperCase(), password: PASSWORD });
    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({
      id: expect.any(String),
      email: emails.alice,
      name: 'Alice',
    });
    expect(response.body.organisations).toEqual([
      { id: ids.orgA, name: `Org a ${run}`, slug: `org-a-${run}`, role: 'owner' },
    ]);
    const cookie = String(response.headers['set-cookie']);
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
  });

  it('never returns the password hash', async () => {
    const agent = await signIn(emails.alice);
    const response = await agent.get('/api/v1/auth/session');
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toMatch(/password|scrypt/i);
  });

  it('stores only a hash of the session token', async () => {
    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: emails.dave, password: PASSWORD });
    const token = /sp_session=([^;]+)/.exec(String(response.headers['set-cookie']))?.[1];
    expect(token).toBeDefined();
    const stored = await database.db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, token ?? ''));
    expect(stored).toHaveLength(0);
  });

  it('marks the cookie Secure when configured for HTTPS', async () => {
    const secureApp = createApp({
      logger: silentLogger,
      db: database.db,
      loginLimiter: createAttemptLimiter({ maxFailures: MAX_FAILURES, windowMs: 60_000 }),
      secureCookies: true,
      trustProxyHops: 0,
      pingDatabase: async () => true,
      pingRedis: async () => true,
      pingWorker: async () => ({ pong: true, processedAt: '' }),
    });
    const response = await request(secureApp)
      .post('/api/v1/auth/login')
      .send({ email: emails.alice, password: PASSWORD });
    expect(String(response.headers['set-cookie'])).toContain('Secure');
  });

  it('ends the session on sign-out', async () => {
    const agent = await signIn(emails.alice);
    expect((await agent.get('/api/v1/auth/session')).status).toBe(200);
    expect((await agent.post('/api/v1/auth/logout')).status).toBe(204);
    expect((await agent.get('/api/v1/auth/session')).status).toBe(401);
  });

  it('rejects a session that has expired', async () => {
    const agent = await signIn(emails.dave);
    const daveRows = await database.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, emails.dave));
    await database.db
      .update(schema.sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.sessions.userId, daveRows[0]?.id ?? ''));
    expect((await agent.get('/api/v1/auth/session')).status).toBe(401);
  });

  it('rejects a made-up session cookie', async () => {
    const response = await request(app)
      .get('/api/v1/workspaces')
      .set('Cookie', `${SESSION_COOKIE}=made-up-token`);
    expect(response.status).toBe(401);
  });

  it('blocks further attempts after repeated failures, even with the right password', async () => {
    const limited = buildApp();
    for (let attempt = 0; attempt < MAX_FAILURES; attempt += 1) {
      const response = await request(limited)
        .post('/api/v1/auth/login')
        .send({ email: emails.bob, password: 'wrong-password-123' });
      expect(response.status).toBe(401);
    }
    const blocked = await request(limited)
      .post('/api/v1/auth/login')
      .send({ email: emails.bob, password: PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('too_many_attempts');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('workspace isolation', () => {
  it('requires a session for every workspace and brand route', async () => {
    const calls = [
      request(app).get('/api/v1/workspaces'),
      request(app).get(`/api/v1/workspaces/${ids.a1}`),
      request(app).patch(`/api/v1/workspaces/${ids.a1}`).send({ name: 'x' }),
      request(app).get(`/api/v1/workspaces/${ids.a1}/brands`),
      request(app).post(`/api/v1/workspaces/${ids.a1}/brands`).send({ name: 'x' }),
      request(app).post(`/api/v1/organisations/${ids.orgA}/workspaces`).send({ name: 'x' }),
      request(app).patch(`/api/v1/brands/${ids.brandA1}`).send({ name: 'x' }),
      request(app).delete(`/api/v1/brands/${ids.brandA1}`),
    ];
    for (const response of await Promise.all(calls)) {
      expect(response.status).toBe(401);
    }
  });

  it('shows an organisation owner every workspace in their organisation and no others', async () => {
    const agent = await signIn(emails.alice);
    const response = await agent.get('/api/v1/workspaces');
    const listed = (response.body.workspaces as Array<{ id: string; canManage: boolean }>).map(
      (workspace) => workspace.id,
    );
    expect(listed).toContain(ids.a1);
    expect(listed).toContain(ids.a2);
    expect(listed).not.toContain(ids.b1);
    expect(response.body.workspaces.every((w: { canManage: boolean }) => w.canManage)).toBe(true);
  });

  it('shows a member only the workspaces they belong to', async () => {
    const agent = await signIn(emails.bob);
    const response = await agent.get('/api/v1/workspaces');
    expect(response.body.workspaces).toEqual([
      expect.objectContaining({ id: ids.a1, canManage: false }),
    ]);
  });

  it('answers 404, not 403, for a workspace the user cannot see', async () => {
    const agent = await signIn(emails.bob);
    const sameOrg = await agent.get(`/api/v1/workspaces/${ids.a2}`);
    const otherOrg = await agent.get(`/api/v1/workspaces/${ids.b1}`);
    const missing = await agent.get(`/api/v1/workspaces/${randomUUID()}`);
    expect(sameOrg.status).toBe(404);
    expect(otherOrg.status).toBe(404);
    // Indistinguishable from a workspace that does not exist.
    expect(sameOrg.body).toEqual(missing.body);
    expect(otherOrg.body).toEqual(missing.body);
  });

  it('hides the brands of a workspace the user cannot see', async () => {
    const agent = await signIn(emails.bob);
    expect((await agent.get(`/api/v1/workspaces/${ids.a2}/brands`)).status).toBe(404);
    expect((await agent.get(`/api/v1/workspaces/${ids.b1}/brands`)).status).toBe(404);
  });

  it('lets a member read but not change their workspace', async () => {
    const agent = await signIn(emails.bob);
    expect((await agent.get(`/api/v1/workspaces/${ids.a1}/brands`)).status).toBe(200);
    expect(
      (await agent.patch(`/api/v1/workspaces/${ids.a1}`).send({ name: 'Hacked' })).status,
    ).toBe(403);
    expect(
      (await agent.post(`/api/v1/workspaces/${ids.a1}/brands`).send({ name: 'New' })).status,
    ).toBe(403);
    expect(
      (await agent.patch(`/api/v1/brands/${ids.brandA1}`).send({ name: 'Hacked' })).status,
    ).toBe(403);
    expect((await agent.delete(`/api/v1/brands/${ids.brandA1}`)).status).toBe(403);
  });

  it('lets a workspace admin manage their workspace and nothing else', async () => {
    const agent = await signIn(emails.carol);
    const patched = await agent
      .patch(`/api/v1/workspaces/${ids.a2}`)
      .send({ description: 'Changed by Carol' });
    expect(patched.status).toBe(200);
    expect(patched.body.workspace.description).toBe('Changed by Carol');
    expect((await agent.get(`/api/v1/workspaces/${ids.a1}`)).status).toBe(404);
    expect((await agent.patch(`/api/v1/brands/${ids.brandA1}`).send({ name: 'x' })).status).toBe(
      404,
    );
    expect((await agent.delete(`/api/v1/brands/${ids.brandB1}`)).status).toBe(404);
  });

  it("does not let an owner touch another organisation's brands or workspaces", async () => {
    const agent = await signIn(emails.alice);
    expect((await agent.patch(`/api/v1/workspaces/${ids.b1}`).send({ name: 'x' })).status).toBe(
      404,
    );
    expect((await agent.patch(`/api/v1/brands/${ids.brandB1}`).send({ name: 'x' })).status).toBe(
      404,
    );
    expect((await agent.delete(`/api/v1/brands/${ids.brandB1}`)).status).toBe(404);
    expect(
      (await agent.post(`/api/v1/workspaces/${ids.b1}/brands`).send({ name: 'x' })).status,
    ).toBe(404);
    const untouched = await database.db
      .select()
      .from(schema.brands)
      .where(eq(schema.brands.id, ids.brandB1));
    expect(untouched[0]?.name).toBe('Brand brand-b1');
  });

  it('only lets an organisation owner or admin create workspaces there', async () => {
    const body = { name: `Extra ${run}` };
    const asMember = await (
      await signIn(emails.bob)
    )
      .post(`/api/v1/organisations/${ids.orgA}/workspaces`)
      .send(body);
    const asOutsider = await (
      await signIn(emails.dave)
    )
      .post(`/api/v1/organisations/${ids.orgA}/workspaces`)
      .send(body);
    expect(asMember.status).toBe(403);
    expect(asOutsider.status).toBe(403);
    // A member and an outsider cannot tell the two cases apart.
    expect(asOutsider.body).toEqual(asMember.body);
  });

  it('ignores a workspace ID smuggled into the body when creating a brand', async () => {
    const agent = await signIn(emails.carol);
    const response = await agent
      .post(`/api/v1/workspaces/${ids.a2}/brands`)
      .send({ name: `Smuggled ${run}`, workspaceId: ids.b1 });
    expect(response.status).toBe(201);
    expect(response.body.brand.workspaceId).toBe(ids.a2);
  });
});

describe('workspaces and brands', () => {
  it('creates a workspace with a slug made from its name, and defaults', async () => {
    const agent = await signIn(emails.alice);
    const response = await agent
      .post(`/api/v1/organisations/${ids.orgA}/workspaces`)
      .send({ name: `  Pair Flix ${run}  ` });
    expect(response.status).toBe(201);
    expect(response.body.workspace).toMatchObject({
      name: `Pair Flix ${run}`,
      slug: `pair-flix-${run}`,
      timezone: 'Europe/London',
      status: 'active',
      description: '',
      canManage: true,
    });
  });

  it('answers 409 for a slug already used in the organisation', async () => {
    const agent = await signIn(emails.alice);
    const response = await agent
      .post(`/api/v1/organisations/${ids.orgA}/workspaces`)
      .send({ name: 'Another', slug: 'a1' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('conflict');
  });

  it('allows the same slug in a different organisation', async () => {
    const agent = await signIn(emails.dave);
    const response = await agent
      .post(`/api/v1/organisations/${ids.orgB}/workspaces`)
      .send({ name: 'Same slug', slug: 'a1' });
    expect(response.status).toBe(201);
  });

  it('names each rejected field', async () => {
    const agent = await signIn(emails.alice);
    const response = await agent
      .post(`/api/v1/organisations/${ids.orgA}/workspaces`)
      .send({ name: '', timezone: 'Mars/Olympus' });
    expect(response.status).toBe(400);
    const paths = (response.body.error.fields as Array<{ path: string }>).map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['name', 'timezone']));
  });

  it('rejects a name with no letters or numbers', async () => {
    const agent = await signIn(emails.alice);
    const response = await agent.post(`/api/v1/workspaces/${ids.a1}/brands`).send({ name: '!!!' });
    expect(response.status).toBe(400);
    expect(response.body.error.fields).toEqual([
      { path: 'name', message: 'Use at least one letter or number.' },
    ]);
  });

  it('answers 404 for an ID that is not a UUID', async () => {
    const agent = await signIn(emails.alice);
    expect((await agent.get('/api/v1/workspaces/not-a-uuid')).status).toBe(404);
    expect((await agent.delete("/api/v1/brands/1'%20or%20'1'='1")).status).toBe(404);
  });

  it('creates, renames and deletes a brand', async () => {
    const agent = await signIn(emails.alice);
    const created = await agent
      .post(`/api/v1/workspaces/${ids.a1}/brands`)
      .send({ name: `Game ${run}`, description: 'A game.' });
    expect(created.status).toBe(201);
    const brandId = created.body.brand.id as string;

    const renamed = await agent.patch(`/api/v1/brands/${brandId}`).send({ name: 'Renamed' });
    expect(renamed.status).toBe(200);
    // Only the field that was sent changes.
    expect(renamed.body.brand).toMatchObject({ name: 'Renamed', description: 'A game.' });

    expect((await agent.delete(`/api/v1/brands/${brandId}`)).status).toBe(204);
    const listed = await agent.get(`/api/v1/workspaces/${ids.a1}/brands`);
    expect((listed.body.brands as Array<{ id: string }>).map((b) => b.id)).not.toContain(brandId);
  });

  it('answers 404 for an unknown route once signed in', async () => {
    const agent = await signIn(emails.alice);
    const response = await agent.get('/api/v1/nope');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not_found');
  });
});

describe('setup', () => {
  it('seeds the organisation once, and changes nothing when run again', async () => {
    const first = await seedInitialStructure(database.db);
    const second = await seedInitialStructure(database.db);
    expect(second.organisationId).toBe(first.organisationId);
    expect(second.createdWorkspaces).toEqual([]);
    const seeded = await database.db
      .select({ slug: schema.workspaces.slug })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.organisationId, first.organisationId));
    expect(seeded.map((w) => w.slug)).toEqual(
      expect.arrayContaining(INITIAL_WORKSPACES.map((w) => w.slug)),
    );
  });

  it('creates an owner who can sign in, and refuses a second account for the email', async () => {
    const email = `owner-${run}@example.test`;
    await createOwner(database.db, ids.orgB, { email, name: 'Owner', password: PASSWORD });
    const session = await (await signIn(email)).get('/api/v1/auth/session');
    expect(session.body.organisations).toEqual([expect.objectContaining({ role: 'owner' })]);
    await expect(
      createOwner(database.db, ids.orgB, { email, name: 'Again', password: 'another-password-1' }),
    ).rejects.toBeInstanceOf(SetupError);
    // The refused attempt did not replace the password.
    await signIn(email);
  });

  it('refuses a short password', async () => {
    await expect(
      createOwner(database.db, ids.orgB, {
        email: `short-${run}@example.test`,
        name: 'Short',
        password: 'too-short',
      }),
    ).rejects.toBeInstanceOf(SetupError);
  });

  it('changes a password and signs the account out everywhere', async () => {
    const agent = await signIn(emails.carol);
    await setPassword(database.db, emails.carol, 'a-brand-new-password');
    expect((await agent.get('/api/v1/auth/session')).status).toBe(401);
    const oldPassword = await request(buildApp())
      .post('/api/v1/auth/login')
      .send({ email: emails.carol, password: PASSWORD });
    expect(oldPassword.status).toBe(401);
    const newPassword = await request(buildApp())
      .post('/api/v1/auth/login')
      .send({ email: emails.carol, password: 'a-brand-new-password' });
    expect(newPassword.status).toBe(200);
  });
});
