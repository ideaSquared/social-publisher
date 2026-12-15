import { beforeAll, describe, expect, it } from 'vitest';
import type { CalendarEntryDto, VariantStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { ContentClient } from './content-helpers.js';
import {
  addWorkspaceMember,
  attachMedia,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * The calendar, against the real database.
 *
 *   Org A: alice (owner), bob (member; viewer in A1 only)
 *          A1 with brands "one" and "two"; A2 with brand "three"
 *   Org B: dave (owner); B1 with brand "four"
 *
 * Every variant is placed in March 2031.
 */
const MARCH = { from: '2031-03-01T00:00:00.000Z', to: '2031-04-01T00:00:00.000Z' };

let alice: ContentClient;
let bob: ContentClient;
let dave: ContentClient;
const ids = { a1: '', a2: '', b1: '', one: '', two: '', three: '', four: '' };

const calendar = (client: ContentClient, query: Record<string, string>) =>
  client.get(`/api/v1/calendar?${new URLSearchParams(query).toString()}`);
const titles = (body: { entries: CalendarEntryDto[] }): string[] =>
  body.entries.map((entry) => entry.title);

beforeAll(async () => {
  const orgA = await createOrganisation('Org a');
  const orgB = await createOrganisation('Org b');
  const aliceUser = await createUser('alice', { organisationId: orgA, role: 'owner' });
  const bobUser = await createUser('bob', { organisationId: orgA, role: 'member' });
  const daveUser = await createUser('dave', { organisationId: orgB, role: 'owner' });
  ids.a1 = await createWorkspace(orgA, 'A1');
  ids.a2 = await createWorkspace(orgA, 'A2');
  ids.b1 = await createWorkspace(orgB, 'B1');
  ids.one = await createBrand(ids.a1, 'One');
  ids.two = await createBrand(ids.a1, 'Two');
  ids.three = await createBrand(ids.a2, 'Three');
  ids.four = await createBrand(ids.b1, 'Four');
  await addWorkspaceMember(ids.a1, bobUser.id, 'viewer');

  const mediaId = await withDb(
    (db) =>
      db
        .insert(schema.mediaAssets)
        .values({
          workspaceId: ids.a1,
          filename: 'x.jpg',
          storageKey: `${ids.a1}/${crypto.randomUUID()}.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 1,
          width: 1,
          height: 1,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id,
  );

  /** One post with one variant, placed directly: the composer is tested elsewhere. */
  const place = (input: {
    workspaceId: string;
    brandId: string;
    title: string;
    status: VariantStatus;
    scheduledAt: string | null;
    publishedAt?: string;
    caption?: string;
    withImage?: boolean;
  }): Promise<void> =>
    withDb((db) => {
      const accountId = db
        .insert(schema.socialAccounts)
        .values({
          workspaceId: input.workspaceId,
          brandId: input.brandId,
          platform: 'instagram',
          handle: `c_${crypto.randomUUID().slice(0, 8)}`,
        })
        .returning({ id: schema.socialAccounts.id })
        .get().id;
      const postId = db
        .insert(schema.posts)
        .values({
          workspaceId: input.workspaceId,
          brandId: input.brandId,
          title: input.title,
        })
        .returning({ id: schema.posts.id })
        .get().id;
      if (input.withImage === true) attachMedia(db, postId, [mediaId]);
      db.insert(schema.publicationVariants)
        .values({
          workspaceId: input.workspaceId,
          postId,
          socialAccountId: accountId,
          caption: input.caption ?? '',
          status: input.status,
          scheduledAt: input.scheduledAt === null ? null : new Date(input.scheduledAt),
          publishedAt: input.publishedAt === undefined ? null : new Date(input.publishedAt),
        })
        .run();
    });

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

  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  dave = new ContentClient().as(daveUser.id);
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
    expect(entries[0]?.imageUrl).toMatch(/^\/media\/.+\.jpg$/);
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
    expect((await calendar(new ContentClient(), MARCH)).status).toBe(401);
  });
});
