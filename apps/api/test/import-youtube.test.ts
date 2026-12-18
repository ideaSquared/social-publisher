import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CreatedImportKeyDto } from '@sp/contracts';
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

/** A YouTube variant's title, tags and made for kids, sent with `PUT /import/posts/:key`. */
let key = '';

const SETTINGS = { title: '5 red flags', tags: ['puppy farm', 'lucys law'], madeForKids: false };

const put = (postKey: string, youtube?: unknown, extra: Record<string, unknown> = {}) =>
  importCall('PUT', `/posts/${postKey}`, {
    key,
    body: {
      brand: 'Tube Brand',
      title: 'A title',
      format: 'video',
      variants: [
        { platform: 'X', caption: 'An X caption.' },
        {
          platform: 'YouTube',
          caption: 'The description.',
          ...(youtube === undefined ? {} : { youtube }),
        },
      ],
      ...extra,
    },
  });

const saved = (postKey: string) =>
  withDb((db) =>
    db
      .select({
        platform: schema.socialAccounts.platform,
        settings: schema.publicationVariants.youtubeSettings,
      })
      .from(schema.publicationVariants)
      .innerJoin(schema.posts, eq(schema.posts.id, schema.publicationVariants.postId))
      .innerJoin(
        schema.socialAccounts,
        eq(schema.socialAccounts.id, schema.publicationVariants.socialAccountId),
      )
      .where(eq(schema.posts.importRef, postKey))
      .all(),
  );
const youtubeOf = async (postKey: string) =>
  (await saved(postKey)).find((row) => row.platform === 'youtube')?.settings;

beforeAll(async () => {
  const organisation = await createOrganisation('Import youtube org');
  await createUser('imp_tube', { organisationId: organisation, role: 'owner' });
  const workspaceId = await createWorkspace(organisation, 'Tube Studio');
  const brandId = await createBrand(workspaceId, 'Tube Brand');
  await withDb((db) => {
    db.insert(schema.socialAccounts)
      .values([
        { workspaceId, brandId, platform: 'youtube', handle: 'tube' },
        { workspaceId, brandId, platform: 'x', handle: 'tube_x' },
      ])
      .run();
  });
  const owner = await new Client().signIn('imp_tube@example.test');
  const made = await owner.post(`/api/v1/organisations/${organisation}/import-keys`, {
    name: 'Tube',
    scope: 'full',
  });
  key = (made.body as CreatedImportKeyDto).secret;
});

describe('YouTube settings on an import', () => {
  it('saves them on the YouTube variant only, with the usual defaults', async () => {
    const response = await put('YT-1', SETTINGS);
    expect(response.status).toBe(201);
    expect(await youtubeOf('YT-1')).toEqual({
      ...SETTINGS,
      visibility: 'public',
      categoryId: '22',
      notifySubscribers: true,
    });
    expect((await saved('YT-1')).find((row) => row.platform === 'x')?.settings).toBeNull();
  });

  it('counts a new title as a change, and the same settings as none', async () => {
    await put('YT-2', SETTINGS);
    expect((await put('YT-2', SETTINGS)).body).toMatchObject({ outcome: 'unchanged' });
    const changed = await put('YT-2', { ...SETTINGS, title: 'Another title' });
    expect(changed.body).toMatchObject({ outcome: 'updated' });
    expect((await youtubeOf('YT-2'))?.title).toBe('Another title');
  });

  it('keeps what the variant has when they are left out', async () => {
    await put('YT-3', SETTINGS);
    expect((await put('YT-3', undefined, { title: 'A new title' })).status).toBe(200);
    expect((await youtubeOf('YT-3'))?.title).toBe('5 red flags');
  });

  it('still takes a YouTube variant with none', async () => {
    expect((await put('YT-4')).status).toBe(201);
    expect(await youtubeOf('YT-4')).toBeNull();
  });

  it.each([
    ['no made for kids answer', { title: 'A title' }],
    ['no title', { madeForKids: false }],
    ['a title over 100 characters', { ...SETTINGS, title: 'x'.repeat(101) }],
    ['a < in the title', { ...SETTINGS, title: 'a < b' }],
    ['tags over 500 characters', { ...SETTINGS, tags: Array(6).fill('x'.repeat(90)) }],
    ['an unknown field', { ...SETTINGS, madeForKid: true }],
  ])('refuses %s', async (_name, youtube) => {
    expect((await put('YT-5', youtube)).status).toBe(400);
    expect(await saved('YT-5')).toEqual([]);
  });

  it('refuses them on another platform', async () => {
    const response = await put('YT-6', undefined, {
      variants: [{ platform: 'X', caption: 'Words.', youtube: SETTINGS }],
    });
    expect(response.status).toBe(400);
  });
});
