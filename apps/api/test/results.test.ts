import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ResultItemDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { ContentClient } from './content-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

const DAY_MS = 86_400_000;
const variants: Record<string, string> = {};
let owner: ContentClient;
let viewer: ContentClient;
let stranger: ContentClient;

/** One post on one account of its own, so that no two posts share an account. */
const addVariant = (
  workspaceId: string,
  brandId: string,
  key: string,
  status: 'published' | 'scheduled',
  publishedAt: Date | null,
): Promise<void> =>
  withDb((db) => {
    const account = db
      .insert(schema.socialAccounts)
      .values({ workspaceId, brandId, platform: 'tiktok', handle: key })
      .returning({ id: schema.socialAccounts.id })
      .get();
    const post = db
      .insert(schema.posts)
      .values({ workspaceId, brandId, title: key })
      .returning({ id: schema.posts.id })
      .get();
    variants[key] = db
      .insert(schema.publicationVariants)
      .values({ workspaceId, postId: post.id, socialAccountId: account.id, status, publishedAt })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
  });

const list = async (client: ContentClient): Promise<ResultItemDto[]> =>
  ((await client.request('GET', '/api/v1/results')).body as { items: ResultItemDto[] }).items;

const save = (client: ContentClient, key: string, body: unknown) =>
  client.request('PUT', `/api/v1/variants/${variants[key]}/result`, { body });

beforeAll(async () => {
  const organisation = await createOrganisation('Results org');
  const other = await createOrganisation('Results other');
  const workspace = await createWorkspace(organisation, 'Results');
  const brand = await createBrand(workspace, 'Brand');
  const ownerUser = await createUser('results-owner', {
    organisationId: organisation,
    role: 'owner',
  });
  const viewerUser = await createUser('results-viewer', {
    organisationId: organisation,
    role: 'member',
  });
  const strangerUser = await createUser('results-stranger', {
    organisationId: other,
    role: 'owner',
  });
  await addWorkspaceMember(workspace, viewerUser.id, 'viewer');
  owner = new ContentClient().as(ownerUser.id);
  viewer = new ContentClient().as(viewerUser.id);
  stranger = new ContentClient().as(strangerUser.id);
  const at = (days: number): Date => new Date(Date.now() + days * DAY_MS);
  await addVariant(workspace, brand, 'week-old', 'published', at(-8));
  await addVariant(workspace, brand, 'yesterday', 'published', at(-1));
  await addVariant(workspace, brand, 'too-old', 'published', at(-91));
  await addVariant(workspace, brand, 'planned-outside', 'published', at(3));
  await addVariant(workspace, brand, 'scheduled', 'scheduled', null);
});

describe('results', () => {
  it('lists what is live from the last 90 days, newest first', async () => {
    const items = await list(owner);
    expect(items.map((item) => item.title)).toEqual(['yesterday', 'week-old']);
    expect(items[0]).toMatchObject({ platform: 'tiktok', canManage: true, result: null });
    expect(await list(stranger)).toEqual([]);
  });

  it('corrects a reading on the same day and adds one later', async () => {
    expect((await save(owner, 'week-old', { views: 10, watchedPercent: 40 })).status).toBe(200);
    expect((await save(owner, 'week-old', { views: 100, watchedPercent: null })).status).toBe(200);
    const readings = () =>
      withDb((db) =>
        db
          .select()
          .from(schema.postResults)
          .where(eq(schema.postResults.variantId, variants['week-old'] ?? ''))
          .orderBy(schema.postResults.readAt)
          .all()
          .map((row) => row.views),
      );
    expect(await readings()).toEqual([100]);

    await withDb((db) => {
      db.update(schema.postResults)
        .set({ readAt: new Date(Date.now() - 2 * DAY_MS) })
        .run();
    });
    await save(owner, 'week-old', { views: 250, watchedPercent: 38.5 });
    expect(await readings()).toEqual([100, 250]);
    const item = (await list(owner)).find((entry) => entry.title === 'week-old');
    expect(item?.result).toMatchObject({ views: 250, watchedPercent: 38.5, automatic: false });
  });

  it('refuses posts that are not live, and numbers that make no sense', async () => {
    const good = { views: 1, watchedPercent: null };
    expect((await save(owner, 'scheduled', good)).status).toBe(409);
    expect((await save(owner, 'planned-outside', good)).status).toBe(409);
    expect((await save(owner, 'yesterday', { views: -1, watchedPercent: null })).status).toBe(400);
    expect((await save(owner, 'yesterday', { views: 1, watchedPercent: -1 })).status).toBe(400);
  });

  it('lets a viewer look but not save, and hides the post from anybody else', async () => {
    const good = { views: 1, watchedPercent: null };
    expect((await list(viewer)).every((item) => !item.canManage)).toBe(true);
    expect((await save(viewer, 'yesterday', good)).status).toBe(403);
    expect((await save(stranger, 'yesterday', good)).status).toBe(404);
  });
});
