import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/sessions.js';
import { schema } from '../src/db/index.js';
import {
  INITIAL_WORKSPACES,
  SetupError,
  createOwner,
  seedInitialStructure,
  setPassword,
} from '../src/setup.js';
import {
  Client,
  PASSWORD,
  SETUP_TOKEN,
  addWorkspaceMember,
  anonymous,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Sign-in and workspace isolation, against the real Worker and database.
 *
 *   Org A: alice (owner)   bob (member; editor in A1 only)   carol (member; admin in A2 only)
 *          workspaces A1, A2, each with one brand
 *   Org B: dave (owner)
 *          workspace B1 with one brand
 */
const ids = { orgA: '', orgB: '', a1: '', a2: '', b1: '', brandA1: '', brandA2: '', brandB1: '' };
const emails = { alice: '', bob: '', carol: '', dave: '' };
/** The app limits failed sign-ins to this many per address and per email. */
const MAX_FAILURES = 10;
const randomUUID = (): string => crypto.randomUUID();

const signIn = (email: string): Promise<Client> => new Client().signIn(email);

beforeAll(async () => {
  ids.orgA = await createOrganisation('Org a');
  ids.orgB = await createOrganisation('Org b');
  const alice = await createUser('alice', { organisationId: ids.orgA, role: 'owner' });
  const bob = await createUser('bob', { organisationId: ids.orgA, role: 'member' });
  const carol = await createUser('carol', { organisationId: ids.orgA, role: 'member' });
  const dave = await createUser('dave', { organisationId: ids.orgB, role: 'owner' });
  Object.assign(emails, {
    alice: alice.email,
    bob: bob.email,
    carol: carol.email,
    dave: dave.email,
  });
  ids.a1 = await createWorkspace(ids.orgA, 'a1');
  ids.a2 = await createWorkspace(ids.orgA, 'a2');
  ids.b1 = await createWorkspace(ids.orgB, 'b1');
  ids.brandA1 = await createBrand(ids.a1, 'Brand brand-a1');
  ids.brandA2 = await createBrand(ids.a2, 'Brand brand-a2');
  ids.brandB1 = await createBrand(ids.b1, 'Brand brand-b1');
  await addWorkspaceMember(ids.a1, bob.id, 'editor');
  await addWorkspaceMember(ids.a2, carol.id, 'admin');
});

const login = (client: Client, email: string, password: string) =>
  client.post('/api/v1/auth/login', { email, password });

describe('sign-in', () => {
  it('rejects a wrong password and an unknown email with the same answer', async () => {
    const wrongPassword = await login(anonymous(), emails.alice, 'not-the-password');
    const unknownEmail = await login(anonymous(), 'nobody@example.test', PASSWORD);
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body).toEqual(wrongPassword.body);
  });

  it('signs in whatever the case of the email, and sets an HttpOnly, Secure cookie', async () => {
    const response = await login(anonymous(), emails.alice.toUpperCase(), PASSWORD);
    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({
      id: expect.any(String),
      email: emails.alice,
      name: 'alice',
    });
    expect(response.body.organisations).toEqual([
      { id: ids.orgA, name: 'Org a', slug: 'org-a', role: 'owner' },
    ]);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Secure');
  });

  it('never returns the password hash', async () => {
    const response = await (await signIn(emails.alice)).get('/api/v1/auth/session');
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toMatch(/password|scrypt/i);
  });

  it('stores only a hash of the session token', async () => {
    const response = await login(anonymous(), emails.dave, PASSWORD);
    const token = /sp_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
    expect(token.length).toBeGreaterThan(20);
    const stored = await withDb((db) =>
      db.select().from(schema.sessions).where(eq(schema.sessions.id, token)).all(),
    );
    expect(stored).toHaveLength(0);
  });

  it('ends the session on sign-out', async () => {
    const client = await signIn(emails.alice);
    expect((await client.get('/api/v1/auth/session')).status).toBe(200);
    expect((await client.post('/api/v1/auth/logout')).status).toBe(204);
    expect((await client.get('/api/v1/auth/session')).status).toBe(401);
  });

  it('rejects a session that has expired', async () => {
    const client = await signIn(emails.dave);
    await withDb((db) => {
      const dave = db.select().from(schema.users).where(eq(schema.users.email, emails.dave)).get();
      db.update(schema.sessions)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.sessions.userId, dave?.id ?? ''))
        .run();
    });
    expect((await client.get('/api/v1/auth/session')).status).toBe(401);
  });

  it('rejects a made-up session cookie', async () => {
    const response = await anonymous().get('/api/v1/workspaces', {
      Cookie: `${SESSION_COOKIE}=made-up-token`,
    });
    expect(response.status).toBe(401);
  });

  it('rejects a state-changing request from another origin, and accepts its own', async () => {
    const foreign = await anonymous().post(
      '/api/v1/auth/logout',
      {},
      { Origin: 'https://evil.example' },
    );
    expect(foreign.status).toBe(403);
    expect(foreign.body.error.code).toBe('bad_origin');
    const own = await anonymous().post('/api/v1/auth/logout', {}, { Origin: 'https://app.test' });
    expect(own.status).toBe(204);
  });

  it('answers malformed JSON with a 400, not a 500', async () => {
    const response = await anonymous().request('POST', '/api/v1/auth/login', {
      raw: '{not json',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_failed');
  });

  it('blocks further attempts after repeated failures, even with the right password', async () => {
    // A separate account, so the block does not affect the other tests.
    const eve = await createUser('eve', { organisationId: ids.orgB, role: 'member' });
    const address = { 'CF-Connecting-IP': '203.0.113.7' };
    for (let attempt = 0; attempt < MAX_FAILURES; attempt += 1) {
      const response = await anonymous().post(
        '/api/v1/auth/login',
        { email: eve.email, password: 'wrong-password-123' },
        address,
      );
      expect(response.status).toBe(401);
    }
    const blocked = await anonymous().post(
      '/api/v1/auth/login',
      { email: eve.email, password: PASSWORD },
      address,
    );
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('too_many_attempts');
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    // The same address is blocked for a different account too.
    const other = await anonymous().post(
      '/api/v1/auth/login',
      { email: emails.carol, password: PASSWORD },
      address,
    );
    expect(other.status).toBe(429);
  });
});

describe('workspace isolation', () => {
  it('requires a session for every workspace and brand route', async () => {
    const client = anonymous();
    const responses = await Promise.all([
      client.get('/api/v1/workspaces'),
      client.get(`/api/v1/workspaces/${ids.a1}`),
      client.patch(`/api/v1/workspaces/${ids.a1}`, { name: 'x' }),
      client.get(`/api/v1/workspaces/${ids.a1}/brands`),
      client.post(`/api/v1/workspaces/${ids.a1}/brands`, { name: 'x' }),
      client.post(`/api/v1/organisations/${ids.orgA}/workspaces`, { name: 'x' }),
      client.patch(`/api/v1/brands/${ids.brandA1}`, { name: 'x' }),
      client.delete(`/api/v1/brands/${ids.brandA1}`),
      client.get('/api/v1/nope'),
    ]);
    expect(responses.map((response) => response.status)).toEqual(Array(9).fill(401));
  });

  it('shows an organisation owner every workspace in their organisation and no others', async () => {
    const response = await (await signIn(emails.alice)).get('/api/v1/workspaces');
    const listed = (response.body.workspaces as Array<{ id: string; canManage: boolean }>).map(
      (workspace) => workspace.id,
    );
    expect(listed).toContain(ids.a1);
    expect(listed).toContain(ids.a2);
    expect(listed).not.toContain(ids.b1);
    expect(response.body.workspaces.every((w: { canManage: boolean }) => w.canManage)).toBe(true);
  });

  it('shows a member only the workspaces they belong to', async () => {
    const response = await (await signIn(emails.bob)).get('/api/v1/workspaces');
    expect(response.body.workspaces).toEqual([
      expect.objectContaining({ id: ids.a1, canManage: false }),
    ]);
  });

  it('answers 404, not 403, for a workspace the user cannot see', async () => {
    const client = await signIn(emails.bob);
    const sameOrg = await client.get(`/api/v1/workspaces/${ids.a2}`);
    const otherOrg = await client.get(`/api/v1/workspaces/${ids.b1}`);
    const missing = await client.get(`/api/v1/workspaces/${randomUUID()}`);
    expect(sameOrg.status).toBe(404);
    expect(otherOrg.status).toBe(404);
    // Indistinguishable from a workspace that does not exist.
    expect(sameOrg.body).toEqual(missing.body);
    expect(otherOrg.body).toEqual(missing.body);
  });

  it('hides the brands of a workspace the user cannot see', async () => {
    const client = await signIn(emails.bob);
    expect((await client.get(`/api/v1/workspaces/${ids.a2}/brands`)).status).toBe(404);
    expect((await client.get(`/api/v1/workspaces/${ids.b1}/brands`)).status).toBe(404);
  });

  it('lets a member read but not change their workspace', async () => {
    const client = await signIn(emails.bob);
    expect((await client.get(`/api/v1/workspaces/${ids.a1}/brands`)).status).toBe(200);
    expect((await client.patch(`/api/v1/workspaces/${ids.a1}`, { name: 'Hacked' })).status).toBe(
      403,
    );
    expect((await client.post(`/api/v1/workspaces/${ids.a1}/brands`, { name: 'New' })).status).toBe(
      403,
    );
    expect((await client.patch(`/api/v1/brands/${ids.brandA1}`, { name: 'Hacked' })).status).toBe(
      403,
    );
    expect((await client.delete(`/api/v1/brands/${ids.brandA1}`)).status).toBe(403);
  });

  it('lets a workspace admin manage their workspace and nothing else', async () => {
    const client = await signIn(emails.carol);
    const patched = await client.patch(`/api/v1/workspaces/${ids.a2}`, {
      description: 'Changed by Carol',
    });
    expect(patched.status).toBe(200);
    expect(patched.body.workspace.description).toBe('Changed by Carol');
    expect((await client.get(`/api/v1/workspaces/${ids.a1}`)).status).toBe(404);
    expect((await client.patch(`/api/v1/brands/${ids.brandA1}`, { name: 'x' })).status).toBe(404);
    expect((await client.delete(`/api/v1/brands/${ids.brandB1}`)).status).toBe(404);
  });

  it("does not let an owner touch another organisation's brands or workspaces", async () => {
    const client = await signIn(emails.alice);
    expect((await client.patch(`/api/v1/workspaces/${ids.b1}`, { name: 'x' })).status).toBe(404);
    expect((await client.patch(`/api/v1/brands/${ids.brandB1}`, { name: 'x' })).status).toBe(404);
    expect((await client.delete(`/api/v1/brands/${ids.brandB1}`)).status).toBe(404);
    expect((await client.post(`/api/v1/workspaces/${ids.b1}/brands`, { name: 'x' })).status).toBe(
      404,
    );
    const untouched = await withDb((db) =>
      db.select().from(schema.brands).where(eq(schema.brands.id, ids.brandB1)).get(),
    );
    expect(untouched?.name).toBe('Brand brand-b1');
  });

  it('only lets an organisation owner or admin create workspaces there', async () => {
    const path = `/api/v1/organisations/${ids.orgA}/workspaces`;
    const asMember = await (await signIn(emails.bob)).post(path, { name: 'Extra' });
    const asOutsider = await (await signIn(emails.dave)).post(path, { name: 'Extra' });
    expect(asMember.status).toBe(403);
    expect(asOutsider.status).toBe(403);
    // A member and an outsider cannot tell the two cases apart.
    expect(asOutsider.body).toEqual(asMember.body);
  });

  it('ignores a workspace ID smuggled into the body when creating a brand', async () => {
    const response = await (
      await signIn(emails.carol)
    ).post(`/api/v1/workspaces/${ids.a2}/brands`, {
      name: 'Smuggled',
      workspaceId: ids.b1,
    });
    expect(response.status).toBe(201);
    expect(response.body.brand.workspaceId).toBe(ids.a2);
  });
});

describe('workspaces and brands', () => {
  it('creates a workspace with a slug made from its name, and defaults', async () => {
    const response = await (
      await signIn(emails.alice)
    ).post(`/api/v1/organisations/${ids.orgA}/workspaces`, { name: '  Pair Flix  ' });
    expect(response.status).toBe(201);
    expect(response.body.workspace).toMatchObject({
      name: 'Pair Flix',
      slug: 'pair-flix',
      timezone: 'Europe/London',
      status: 'active',
      description: '',
      canManage: true,
    });
  });

  it('answers 409 for a slug already used in the organisation', async () => {
    const response = await (
      await signIn(emails.alice)
    ).post(`/api/v1/organisations/${ids.orgA}/workspaces`, { name: 'Another', slug: 'a1' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('conflict');
  });

  it('allows the same slug in a different organisation', async () => {
    const response = await (
      await signIn(emails.dave)
    ).post(`/api/v1/organisations/${ids.orgB}/workspaces`, { name: 'Same slug', slug: 'a1' });
    expect(response.status).toBe(201);
  });

  it('names each rejected field', async () => {
    const response = await (
      await signIn(emails.alice)
    ).post(`/api/v1/organisations/${ids.orgA}/workspaces`, { name: '', timezone: 'Mars/Olympus' });
    expect(response.status).toBe(400);
    const paths = (response.body.error.fields as Array<{ path: string }>).map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['name', 'timezone']));
  });

  it('rejects a name with no letters or numbers', async () => {
    const response = await (
      await signIn(emails.alice)
    ).post(`/api/v1/workspaces/${ids.a1}/brands`, {
      name: '!!!',
    });
    expect(response.status).toBe(400);
    expect(response.body.error.fields).toEqual([
      { path: 'name', message: 'Use at least one letter or number.' },
    ]);
  });

  it('answers 404 for an ID that is not a UUID', async () => {
    const client = await signIn(emails.alice);
    expect((await client.get('/api/v1/workspaces/not-a-uuid')).status).toBe(404);
    expect((await client.delete("/api/v1/brands/1'%20or%20'1'='1")).status).toBe(404);
  });

  it('creates, renames and deletes a brand', async () => {
    const client = await signIn(emails.alice);
    const created = await client.post(`/api/v1/workspaces/${ids.a1}/brands`, {
      name: 'Game',
      description: 'A game.',
    });
    expect(created.status).toBe(201);
    const brandId = created.body.brand.id as string;

    const renamed = await client.patch(`/api/v1/brands/${brandId}`, { name: 'Renamed' });
    expect(renamed.status).toBe(200);
    // Only the field that was sent changes.
    expect(renamed.body.brand).toMatchObject({ name: 'Renamed', description: 'A game.' });

    expect((await client.delete(`/api/v1/brands/${brandId}`)).status).toBe(204);
    const listed = await client.get(`/api/v1/workspaces/${ids.a1}/brands`);
    expect((listed.body.brands as Array<{ id: string }>).map((b) => b.id)).not.toContain(brandId);
  });

  it('answers 404 for an unknown route once signed in, and outside the versioned API', async () => {
    const response = await (await signIn(emails.alice)).get('/api/v1/nope');
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not_found');
    expect((await anonymous().get('/api/v2/anything')).status).toBe(404);
  });

  it('reports ready when the database answers and a wake-up is pending', async () => {
    const response = await anonymous().get('/api/v1/health/ready');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ok',
      checks: { database: 'ok', scheduler: 'ok' },
      // A boolean only: the test environment has the app ID, configuration ID and a secret.
      meta: { configured: true },
      // The stand-in TikTok has a made-up secret, so TikTok counts as configured in tests.
      tiktok: { configured: true },
      youtube: { configured: true },
      linkedin: { configured: true },
      // The stand-in Postiz has a made-up key, so Postiz counts as configured in tests.
      postiz: { configured: true },
    });
  });

  it('sends security headers on every API answer, including errors', async () => {
    for (const response of [
      await anonymous().get('/api/v1/health'),
      await anonymous().get('/api/v1/workspaces'),
      await anonymous().get('/api/v2/anything'),
    ]) {
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
      expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
  });

  it('answers liveness without a session', async () => {
    const response = await anonymous().get('/api/v1/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });
});

describe('setup', () => {
  const auth = { Authorization: `Bearer ${SETUP_TOKEN}` };

  it('seeds the organisation once, and changes nothing when run again', async () => {
    const [first, second, slugs] = await withDb((db) => {
      const one = seedInitialStructure(db);
      const two = seedInitialStructure(db);
      const seeded = db
        .select({ slug: schema.workspaces.slug })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.organisationId, one.organisationId))
        .all();
      return [one, two, seeded.map((w) => w.slug)] as const;
    });
    expect(second.organisationId).toBe(first.organisationId);
    expect(second.createdWorkspaces).toEqual([]);
    expect(slugs).toEqual(expect.arrayContaining(INITIAL_WORKSPACES.map((w) => w.slug)));
  });

  it('creates an owner who can sign in, and refuses a second account for the email', async () => {
    const email = 'owner@example.test';
    await withDb((db) => createOwner(db, ids.orgB, { email, name: 'Owner', password: PASSWORD }));
    const session = await (await signIn(email)).get('/api/v1/auth/session');
    expect(session.body.organisations).toEqual([expect.objectContaining({ role: 'owner' })]);
    const again = await withDb((db) =>
      createOwner(db, ids.orgB, { email, name: 'Again', password: 'another-password-1' }).then(
        () => 'created',
        (error: unknown) => (error instanceof SetupError ? 'refused' : 'other error'),
      ),
    );
    expect(again).toBe('refused');
    // The refused attempt did not replace the password.
    await signIn(email);
  });

  it('changes a password and signs the account out everywhere', async () => {
    const client = await signIn(emails.carol);
    await withDb((db) => setPassword(db, emails.carol, 'a-brand-new-password'));
    expect((await client.get('/api/v1/auth/session')).status).toBe(401);
    expect((await login(anonymous(), emails.carol, PASSWORD)).status).toBe(401);
    expect((await login(anonymous(), emails.carol, 'a-brand-new-password')).status).toBe(200);
  });

  it('sets up over HTTP with the set-up token: workspaces, owner, then sign-in', async () => {
    const created = await anonymous().post(
      '/api/v1/setup/owner',
      { email: 'Founder@Example.test', name: 'Founder', password: PASSWORD },
      auth,
    );
    expect(created.status).toBe(201);
    expect(created.body.owner).toBe('founder@example.test');
    const client = await signIn('founder@example.test');
    const names = (
      (await client.get('/api/v1/workspaces')).body.workspaces as Array<{ name: string }>
    ).map((w) => w.name);
    expect(names).toEqual(
      expect.arrayContaining(['AdoptDontShop', 'CreatrGrid', 'Wellyboot Games', 'ideaSquared']),
    );

    const duplicate = await anonymous().post(
      '/api/v1/setup/owner',
      { email: 'founder@example.test', name: 'Founder', password: 'a-different-password' },
      auth,
    );
    expect(duplicate.status).toBe(409);
    const changed = await anonymous().post(
      '/api/v1/setup/password',
      { email: 'founder@example.test', password: 'the-next-long-password' },
      auth,
    );
    expect(changed.status).toBe(200);
    expect((await client.get('/api/v1/auth/session')).status).toBe(401);
  });

  it('refuses set-up without the token, with a wrong one, or with a short password', async () => {
    const body = { email: 'x@example.test', name: 'X', password: PASSWORD };
    expect((await anonymous().post('/api/v1/setup/owner', body)).status).toBe(401);
    expect(
      (await anonymous().post('/api/v1/setup/owner', body, { Authorization: 'Bearer wrong-token' }))
        .status,
    ).toBe(401);
    const short = await anonymous().post(
      '/api/v1/setup/owner',
      { ...body, password: 'too-short' },
      auth,
    );
    expect(short.status).toBe(409);
    expect(short.body.error.message).toMatch(/at least 12 characters/);
    const created = await withDb((db) =>
      db.select().from(schema.users).where(eq(schema.users.email, 'x@example.test')).all(),
    );
    expect(created).toHaveLength(0);
  });
});
