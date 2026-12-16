import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CreatedImportKeyDto, VariantStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import {
  Client,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';
import { importCall } from './import-helpers.js';

/**
 * GET /import/posts. Org A has brands "List Alpha" (X alpha_x, LinkedIn alpha-co) and "List Beta"
 * (X beta_x). Posts are pushed through the real PUT, then their rows are set to the states a test
 * needs.
 */
let orgId = '';
let brandAlpha = '';
const keys = {} as Record<'full' | 'build' | 'drafts', string>;
let revokedKey = '';
let owner: Client;

type Item = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const push = (brand: string, title: string, accounts: string[] = ['X']) =>
  importCall('PUT', '/posts/' + title.replace(/\s/g, '-'), {
    key: keys.full,
    body: {
      brand,
      title,
      format: 'text',
      variants: accounts.map((platform) => ({ platform, caption: `SECRET-CAPTION ${title}` })),
    },
  });

const list = async (query = '', key = keys.full) => {
  const response = await importCall('GET', `/posts${query}`, { key });
  expect(response.status).toBe(200);
  return response.body as { posts: Item[]; nextCursor: string | null };
};
const keysOf = (body: { posts: Item[] }) => body.posts.map((p) => p.key);

const setPost = (key: string, values: Partial<typeof schema.posts.$inferInsert>) =>
  withDb((db) => {
    db.update(schema.posts).set(values).where(eq(schema.posts.importRef, key)).run();
  });
const setVariants = (key: string, statuses: VariantStatus[]) =>
  withDb((db) => {
    const post = db.select().from(schema.posts).where(eq(schema.posts.importRef, key)).get();
    const variants = db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.postId, post?.id ?? ''))
      .all();
    variants.forEach((variant, index) => {
      db.update(schema.publicationVariants)
        .set({ status: statuses[index] ?? 'draft' })
        .where(eq(schema.publicationVariants.id, variant.id))
        .run();
    });
  });

beforeAll(async () => {
  orgId = await createOrganisation('List org');
  const otherOrg = await createOrganisation('List other org');
  await createUser('list_owner', { organisationId: orgId, role: 'owner' });
  await createUser('list_other', { organisationId: otherOrg, role: 'owner' });
  owner = await new Client().signIn('list_owner@example.test');
  const workspace = await createWorkspace(orgId, 'List Studio');
  brandAlpha = await createBrand(workspace, 'List Alpha');
  const brandBeta = await createBrand(workspace, 'List Beta');
  const otherBrand = await createBrand(await createWorkspace(otherOrg, 'Other Studio'), 'Foreign');
  await withDb((db) => {
    const add = (
      brandId: string,
      workspaceId: string,
      platform: 'x' | 'linkedin',
      handle: string,
    ) => db.insert(schema.socialAccounts).values({ workspaceId, brandId, platform, handle }).run();
    add(brandAlpha, workspace, 'x', 'alpha_x');
    add(brandAlpha, workspace, 'linkedin', 'alpha-co');
    add(brandBeta, workspace, 'x', 'beta_x');
    const otherWorkspace = db
      .select()
      .from(schema.brands)
      .where(eq(schema.brands.id, otherBrand))
      .get();
    add(otherBrand, otherWorkspace?.workspaceId ?? '', 'x', 'foreign_x');
  });
  for (const scope of ['full', 'build', 'drafts'] as const) {
    const made = await owner.post(`/api/v1/organisations/${orgId}/import-keys`, {
      name: `List ${scope}`,
      scope,
    });
    keys[scope] = (made.body as CreatedImportKeyDto).secret;
  }
  const revoked = (
    await owner.post(`/api/v1/organisations/${orgId}/import-keys`, {
      name: 'Revoked',
      scope: 'full',
    })
  ).body as CreatedImportKeyDto;
  await owner.post(`/api/v1/import-keys/${revoked.key.id}/revoke`);
  revokedKey = revoked.secret;

  // Five posts, created one millisecond apart so the order is known.
  const base = Date.parse('2030-01-01T00:00:00Z');
  const specs: [string, string, string[], number][] = [
    ['List Alpha', 'Post A', ['X', 'LinkedIn'], 0],
    ['List Alpha', 'Post B', ['X'], 1],
    ['List Alpha', 'Post C', ['X'], 2],
    ['List Beta', 'Post D', ['X'], 3],
    ['List Alpha', 'Post E', ['X'], 4],
  ];
  for (const [brand, title, accounts, offset] of specs) {
    expect((await push(brand, title, accounts)).status).toBe(201);
    await setPost(title.replace(/\s/g, '-'), { createdAt: new Date(base + offset) });
  }
  const foreign = await importCall('PUT', '/posts/Foreign-1', {
    key: keys.full,
    body: { brand: 'List Alpha', title: 'x', variants: [{ platform: 'X', caption: 'c' }] },
  });
  expect(foreign.status).toBe(201);
  // A post made in the composer has no key and must never be listed.
  await withDb((db) => {
    db.update(schema.posts)
      .set({ importRef: null })
      .where(eq(schema.posts.importRef, 'Foreign-1'))
      .run();
  });
});

describe('GET /posts', () => {
  it('returns every imported post, in createdAt then key order, with brand and title', async () => {
    const body = await list();
    expect(keysOf(body)).toEqual(['Post-A', 'Post-B', 'Post-C', 'Post-D', 'Post-E']);
    expect(body.nextCursor).toBeNull();
    expect(body.posts[0]).toMatchObject({
      key: 'Post-A',
      brand: 'List Alpha',
      title: 'Post A',
      approvalState: 'awaiting_approval',
      kind: 'standard',
    });
    expect(body.posts[0]?.variants).toHaveLength(2);
    expect(Object.keys(body.posts[0]?.variants[0] ?? {}).sort()).toEqual(
      [
        'account',
        'handledOutside',
        'platform',
        'plannedAt',
        'publishedAt',
        'publishedUrl',
        'scheduledAt',
        'status',
      ].sort(),
    );
    // Same shape as GET /posts/:key, plus brand and title.
    const single = (await importCall('GET', '/posts/Post-A', { key: keys.full })).body;
    expect(body.posts[0]).toEqual({ ...single, brand: 'List Alpha', title: 'Post A' });
  });

  it('breaks a createdAt tie by key', async () => {
    const same = new Date('2031-01-01T00:00:00Z');
    await setPost('Post-C', { createdAt: same });
    await setPost('Post-B', { createdAt: same });
    expect(keysOf(await list('?kind=standard&updatedSince=2000-01-01T00:00:00Z'))).toEqual([
      'Post-A',
      'Post-D',
      'Post-E',
      'Post-B',
      'Post-C',
    ]);
    // Put them back for the other tests.
    await setPost('Post-B', { createdAt: new Date(Date.parse('2030-01-01T00:00:00Z') + 1) });
    await setPost('Post-C', { createdAt: new Date(Date.parse('2030-01-01T00:00:00Z') + 2) });
  });

  it('pages with a cursor, keeping the order, without repeats or gaps', async () => {
    const first = await list('?limit=2');
    expect(keysOf(first)).toEqual(['Post-A', 'Post-B']);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await list(`?limit=2&cursor=${first.nextCursor}`);
    expect(keysOf(second)).toEqual(['Post-C', 'Post-D']);
    const third = await list(`?limit=2&cursor=${second.nextCursor}`);
    expect(keysOf(third)).toEqual(['Post-E']);
    expect(third.nextCursor).toBeNull();
  });

  it('pages stably across a createdAt tie', async () => {
    const same = new Date('2031-01-01T00:00:00Z');
    await setPost('Post-B', { createdAt: same });
    await setPost('Post-C', { createdAt: same });
    const first = await list('?limit=4');
    const second = await list(`?limit=4&cursor=${first.nextCursor}`);
    expect([...keysOf(first), ...keysOf(second)]).toEqual([
      'Post-A',
      'Post-D',
      'Post-E',
      'Post-B',
      'Post-C',
    ]);
    await setPost('Post-B', { createdAt: new Date(Date.parse('2030-01-01T00:00:00Z') + 1) });
    await setPost('Post-C', { createdAt: new Date(Date.parse('2030-01-01T00:00:00Z') + 2) });
  });

  it('refuses a bad cursor, limit or filter value with 400', async () => {
    for (const query of [
      '?cursor=not-a-cursor',
      '?limit=0',
      '?limit=501',
      '?limit=x',
      '?status=failed',
      '?approvalState=nope',
      '?kind=odd',
      '?updatedSince=yesterday',
      '?unscheduled=maybe',
    ]) {
      const response = await importCall('GET', `/posts${query}`, { key: keys.full });
      expect(response.status, query).toBe(400);
      expect(response.body.error.code).toBe('validation_failed');
    }
  });

  it('filters by brand name and by brand id', async () => {
    expect(keysOf(await list('?brand=List%20Beta'))).toEqual(['Post-D']);
    expect(keysOf(await list(`?brand=${brandAlpha}`))).toEqual([
      'Post-A',
      'Post-B',
      'Post-C',
      'Post-E',
    ]);
    expect((await importCall('GET', '/posts?brand=Nobody', { key: keys.full })).status).toBe(422);
  });

  it('filters by status (any variant) and by unscheduled', async () => {
    await setVariants('Post-A', ['draft', 'published']); // mixed: not unscheduled
    await setVariants('Post-B', ['scheduled']);
    await setVariants('Post-C', ['published']);
    await setVariants('Post-D', ['draft']);
    await setVariants('Post-E', ['failed']);
    expect(keysOf(await list('?status=published'))).toEqual(['Post-A', 'Post-C']);
    expect(keysOf(await list('?status=scheduled'))).toEqual(['Post-B']);
    expect(keysOf(await list('?status=draft'))).toEqual(['Post-A', 'Post-D']);
    expect(keysOf(await list('?unscheduled=true'))).toEqual(['Post-D', 'Post-E']);
    expect(keysOf(await list('?unscheduled=false'))).toHaveLength(5);
    expect(keysOf(await list('?unscheduled=true&brand=List%20Alpha'))).toEqual(['Post-E']);
  });

  it('filters by approvalState and kind', async () => {
    await setPost('Post-B', { approvalState: 'approved' });
    await setPost('Post-C', { approvalState: 'rejected' });
    await setPost('Post-D', { kind: 'trend', approvalState: 'not_needed' });
    expect(keysOf(await list('?approvalState=approved'))).toEqual(['Post-B']);
    expect(keysOf(await list('?approvalState=rejected'))).toEqual(['Post-C']);
    expect(keysOf(await list('?approvalState=not_needed'))).toEqual(['Post-D']);
    expect(keysOf(await list('?approvalState=awaiting_approval'))).toEqual(['Post-A', 'Post-E']);
    expect(keysOf(await list('?kind=trend'))).toEqual(['Post-D']);
    expect(keysOf(await list('?kind=standard'))).toHaveLength(4);
  });

  it('filters by updatedSince, and combines filters', async () => {
    await setPost('Post-A', { updatedAt: new Date('2020-01-01T00:00:00Z') });
    await setPost('Post-B', { updatedAt: new Date('2020-01-01T00:00:00Z') });
    await setPost('Post-C', { updatedAt: new Date('2020-01-01T00:00:00Z') });
    await setPost('Post-D', { updatedAt: new Date('2020-01-01T00:00:00Z') });
    await setPost('Post-E', { updatedAt: new Date('2040-06-01T00:00:00Z') });
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ updatedAt: new Date('2020-01-01T00:00:00Z') })
        .run();
    });
    expect(keysOf(await list('?updatedSince=2040-01-01T00:00:00Z'))).toEqual(['Post-E']);
    expect(keysOf(await list('?updatedSince=2040-01-01T00:00:00%2B00:00'))).toEqual(['Post-E']);
    expect(keysOf(await list('?updatedSince=2040-01-01T00:00:00Z&kind=trend'))).toEqual([]);
    expect(
      keysOf(
        await list(
          '?updatedSince=2000-01-01T00:00:00Z&approvalState=awaiting_approval&unscheduled=true&brand=List%20Alpha',
        ),
      ),
    ).toEqual(['Post-E']);
  });

  it('does not return the post body, notes or media', async () => {
    const response = await importCall('GET', '/posts', { key: keys.full });
    const text = JSON.stringify(response.body);
    expect(text).not.toContain('SECRET-CAPTION');
    for (const field of [
      'caption',
      'checkNotes',
      'link',
      'media',
      'mediaAssetIds',
      'contentHash',
      'importRef',
    ]) {
      expect(text).not.toContain(`"${field}"`);
    }
  });

  it('keeps another organisation’s and composer posts out', async () => {
    const body = await list();
    expect(keysOf(body)).not.toContain('Foreign-1');
    expect(body.posts).toHaveLength(5);
  });

  it('changes nothing', async () => {
    const snapshot = () =>
      withDb((db) => ({
        posts: db.select().from(schema.posts).all(),
        variants: db.select().from(schema.publicationVariants).all(),
      }));
    const before = JSON.stringify(await snapshot());
    await list('?limit=2');
    await list();
    expect(JSON.stringify(await snapshot())).toBe(before);
  });
});

describe('GET /posts keys', () => {
  it('allows build and full keys', async () => {
    expect((await importCall('GET', '/posts', { key: keys.build })).status).toBe(200);
    expect((await importCall('GET', '/posts', { key: keys.full })).status).toBe(200);
  });

  it('refuses a drafts key with key_scope', async () => {
    const response = await importCall('GET', '/posts', { key: keys.drafts });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('key_scope');
  });

  it('refuses a revoked key, and a missing one, with 401', async () => {
    expect((await importCall('GET', '/posts', { key: revokedKey })).status).toBe(401);
    expect((await importCall('GET', '/posts')).status).toBe(401);
  });
});
