import { randomUUID } from 'node:crypto';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadBaseEnv } from '@sp/config';
import type { CalendarEntryDto, VariantStatus } from '@sp/contracts';
import { createDatabase, runMigrations, schema } from '@sp/database';
import type { DatabaseHandle } from '@sp/database';
import { createApp } from './app.js';
import { hashPassword } from './auth/passwords.js';
import { createMemoryStorage, testAppDeps } from './test/app.js';

/**
 * The calendar against a real PostgreSQL (DATABASE_URL must be set).
 *
 *   Org A: alice (owner), bob (member; viewer in A1 only)
 *          A1 with brands "one" and "two"; A2 with brand "three"
 *   Org B: dave (owner); B1 with brand "four"
 *
 * Every variant is placed in March 2031, a month nothing else in the database uses.
 */
const env = loadBaseEnv();
const migrationsFolder = path.resolve(import.meta.dirname, '../../../packages/database/migrations');
const run = randomUUID().slice(0, 8);
const PASSWORD = 'a-long-test-password';
const MARCH = { from: '2031-03-01T00:00:00.000Z', to: '2031-04-01T00:00:00.000Z' };

let database: DatabaseHandle;
let app: ReturnType<typeof createApp>;
type Agent = ReturnType<typeof request.agent>;
let alice: Agent;
let bob: Agent;
let dave: Agent;
const ids = { a1: '', a2: '', b1: '', one: '', two: '', three: '', four: '' };

async function calendar(agent: Agent, query: Record<string, string>) {
  return agent.get('/api/v1/calendar').query(query);
}
const titles = (body: { entries: CalendarEntryDto[] }): string[] =>
  body.entries.map((entry) => entry.title);

beforeAll(async () => {
  await runMigrations(env.DATABASE_URL, migrationsFolder);
  database = createDatabase(env.DATABASE_URL);
  const { db } = database;
  const passwordHash = await hashPassword(PASSWORD);
  const one = async <T extends { id: string }>(rows: Promise<T[]>): Promise<string> => {
    const row = (await rows)[0];
    if (row === undefined) throw new Error('Insert returned no row');
    return row.id;
  };
  const org = (label: string) =>
    one(
      db
        .insert(schema.organisations)
        .values({ name: `Org ${label}`, slug: `org-c${label}-${run}` })
        .returning({ id: schema.organisations.id }),
    );
  const user = (label: string) =>
    one(
      db
        .insert(schema.users)
        .values({ email: `${label}-c-${run}@example.test`, name: label, passwordHash })
        .returning({ id: schema.users.id }),
    );
  const workspace = (organisationId: string, name: string) =>
    one(
      db
        .insert(schema.workspaces)
        .values({ organisationId, name, slug: name.toLowerCase() })
        .returning({ id: schema.workspaces.id }),
    );
  const brand = (workspaceId: string, name: string) =>
    one(
      db
        .insert(schema.brands)
        .values({ workspaceId, name, slug: name.toLowerCase() })
        .returning({ id: schema.brands.id }),
    );

  const orgA = await org('a');
  const orgB = await org('b');
  const [aliceId, bobId, daveId] = await Promise.all([user('alice'), user('bob'), user('dave')]);
  ids.a1 = await workspace(orgA, 'A1');
  ids.a2 = await workspace(orgA, 'A2');
  ids.b1 = await workspace(orgB, 'B1');
  ids.one = await brand(ids.a1, 'One');
  ids.two = await brand(ids.a1, 'Two');
  ids.three = await brand(ids.a2, 'Three');
  ids.four = await brand(ids.b1, 'Four');
  await db.insert(schema.organisationMemberships).values([
    { organisationId: orgA, userId: aliceId, role: 'owner' },
    { organisationId: orgA, userId: bobId, role: 'member' },
    { organisationId: orgB, userId: daveId, role: 'owner' },
  ]);
  await db
    .insert(schema.workspaceMemberships)
    .values({ workspaceId: ids.a1, userId: bobId, role: 'viewer' });

  const storage = createMemoryStorage();
  const mediaId = await one(
    db
      .insert(schema.mediaAssets)
      .values({
        workspaceId: ids.a1,
        filename: 'x.jpg',
        storageKey: `${ids.a1}/${randomUUID()}.jpg`,
        mimeType: 'image/jpeg',
        fileSize: 1,
        width: 1,
        height: 1,
      })
      .returning({ id: schema.mediaAssets.id }),
  );

  /** One post with one variant, placed directly: the composer is tested elsewhere. */
  const place = async (input: {
    workspaceId: string;
    brandId: string;
    title: string;
    status: VariantStatus;
    scheduledAt: string | null;
    publishedAt?: string;
    caption?: string;
    withImage?: boolean;
  }): Promise<void> => {
    const accountId = await one(
      db
        .insert(schema.socialAccounts)
        .values({
          workspaceId: input.workspaceId,
          brandId: input.brandId,
          platform: 'instagram',
          handle: `c_${run}_${randomUUID().slice(0, 8)}`,
        })
        .returning({ id: schema.socialAccounts.id }),
    );
    const postId = await one(
      db
        .insert(schema.posts)
        .values({
          workspaceId: input.workspaceId,
          brandId: input.brandId,
          title: input.title,
          mediaAssetId: input.withImage === true ? mediaId : null,
        })
        .returning({ id: schema.posts.id }),
    );
    await db.insert(schema.publicationVariants).values({
      workspaceId: input.workspaceId,
      postId,
      socialAccountId: accountId,
      caption: input.caption ?? '',
      status: input.status,
      scheduledAt: input.scheduledAt === null ? null : new Date(input.scheduledAt),
      publishedAt: input.publishedAt === undefined ? null : new Date(input.publishedAt),
    });
  };

  const a1 = { workspaceId: ids.a1, brandId: ids.one };
  await place({ ...a1, title: 'second', status: 'scheduled', scheduledAt: '2031-03-10T12:00:00Z' });
  await place({
    ...a1,
    title: 'first',
    status: 'scheduled',
    scheduledAt: '2031-03-01T00:00:00Z',
    withImage: true,
  });
  await place({ ...a1, title: 'draft', status: 'draft', scheduledAt: null });
  await place({
    ...a1,
    title: 'too early',
    status: 'scheduled',
    scheduledAt: '2031-02-28T23:59:59Z',
  });
  await place({
    ...a1,
    title: 'too late',
    status: 'scheduled',
    scheduledAt: '2031-04-01T00:00:00Z',
  });
  await place({
    ...a1,
    title: 'published late',
    status: 'published',
    scheduledAt: '2031-02-28T23:59:00Z',
    publishedAt: '2031-03-01T00:01:00Z',
  });
  await place({
    ...a1,
    title: 'failed',
    status: 'failed',
    scheduledAt: '2031-03-20T09:00:00Z',
    caption: `  ${'long '.repeat(60)}`,
  });
  await place({
    workspaceId: ids.a1,
    brandId: ids.two,
    title: 'brand two',
    status: 'scheduled',
    scheduledAt: '2031-03-15T09:00:00Z',
  });
  await place({
    workspaceId: ids.a2,
    brandId: ids.three,
    title: 'in a2',
    status: 'scheduled',
    scheduledAt: '2031-03-16T09:00:00Z',
  });
  await place({
    workspaceId: ids.b1,
    brandId: ids.four,
    title: 'in b1',
    status: 'scheduled',
    scheduledAt: '2031-03-17T09:00:00Z',
  });

  app = createApp(testAppDeps({ db, storage }));
  const signIn = async (label: string): Promise<Agent> => {
    const agent = request.agent(app);
    const response = await agent
      .post('/api/v1/auth/login')
      .send({ email: `${label}-c-${run}@example.test`, password: PASSWORD });
    expect(response.status).toBe(200);
    return agent;
  };
  alice = await signIn('alice');
  bob = await signIn('bob');
  dave = await signIn('dave');
});

afterAll(async () => {
  await database.close();
});

describe('calendar', () => {
  it('returns what falls in the range, in time order, from every workspace the user can see', async () => {
    const response = await calendar(alice, MARCH);
    expect(response.status).toBe(200);
    expect(titles(response.body)).toEqual([
      'first',
      'published late',
      'second',
      'brand two',
      'in a2',
      'failed',
    ]);
  });

  it('includes the start of the range and excludes its end', async () => {
    const found = titles((await calendar(alice, MARCH)).body);
    expect(found).toContain('first');
    expect(found).not.toContain('too late');
    expect(found).not.toContain('too early');
  });

  it('leaves drafts with no time off the calendar', async () => {
    const wide = await calendar(alice, {
      from: '2031-02-20T00:00:00.000Z',
      to: '2031-04-05T00:00:00.000Z',
    });
    expect(titles(wide.body)).not.toContain('draft');
    expect(titles(wide.body)).toEqual(expect.arrayContaining(['too early', 'too late']));
  });

  it('places a published variant at the time it went out, not the time it was due', async () => {
    const entry = ((await calendar(alice, MARCH)).body.entries as CalendarEntryDto[]).find(
      (candidate) => candidate.title === 'published late',
    );
    expect(entry).toMatchObject({ status: 'published', at: '2031-03-01T00:01:00.000Z' });
  });

  it('describes each entry', async () => {
    const entries = (await calendar(alice, MARCH)).body.entries as CalendarEntryDto[];
    expect(entries[0]).toMatchObject({
      workspaceId: ids.a1,
      workspaceName: 'A1',
      brandId: ids.one,
      brandName: 'One',
      platform: 'instagram',
      title: 'first',
      status: 'scheduled',
      at: '2031-03-01T00:00:00.000Z',
    });
    expect(entries[0]?.imageUrl).toMatch(/^https:\/\/media\.test\/.+\.jpg$/);
    expect(entries.find((entry) => entry.title === 'second')?.imageUrl).toBeNull();
  });

  it('shortens long captions to a one-line preview', async () => {
    const entries = (await calendar(alice, MARCH)).body.entries as CalendarEntryDto[];
    const preview = entries.find((entry) => entry.title === 'failed')?.captionPreview ?? '';
    expect([...preview]).toHaveLength(140);
    expect(preview.startsWith('long long')).toBe(true);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('filters by workspace and by brand', async () => {
    const byWorkspace = await calendar(alice, { ...MARCH, workspaceId: ids.a2 });
    expect(titles(byWorkspace.body)).toEqual(['in a2']);
    const byBrand = await calendar(alice, { ...MARCH, workspaceId: ids.a1, brandId: ids.two });
    expect(titles(byBrand.body)).toEqual(['brand two']);
  });

  it('shows a member only the workspaces they belong to', async () => {
    const found = titles((await calendar(bob, MARCH)).body);
    expect(found).toContain('first');
    expect(found).not.toContain('in a2');
    expect(found).not.toContain('in b1');
  });

  it('never shows another organisation, with or without filters', async () => {
    expect(titles((await calendar(alice, MARCH)).body)).not.toContain('in b1');
    expect((await calendar(alice, { ...MARCH, workspaceId: ids.b1 })).status).toBe(404);
    expect((await calendar(bob, { ...MARCH, workspaceId: ids.a2 })).status).toBe(404);
    // A brand filter cannot reach outside the workspaces the user can see.
    expect(titles((await calendar(alice, { ...MARCH, brandId: ids.four })).body)).toEqual([]);
    expect(titles((await calendar(bob, { ...MARCH, brandId: ids.three })).body)).toEqual([]);
    expect(titles((await calendar(dave, MARCH)).body)).toEqual(['in b1']);
  });

  it('rejects a missing, reversed, oversized or malformed range', async () => {
    const bad = [
      {},
      { from: MARCH.from },
      { from: MARCH.to, to: MARCH.from },
      { from: MARCH.from, to: MARCH.from },
      { from: '2031-01-01T00:00:00.000Z', to: '2031-03-01T00:00:00.000Z' },
      { from: 'yesterday', to: 'tomorrow' },
      { ...MARCH, workspaceId: 'not-a-uuid' },
    ];
    for (const query of bad) {
      const response = await calendar(alice, query);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('validation_failed');
    }
  });

  it('requires a session', async () => {
    expect((await request(app).get('/api/v1/calendar').query(MARCH)).status).toBe(401);
  });
});
