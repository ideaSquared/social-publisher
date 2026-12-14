import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadBaseEnv } from '@sp/config';
import { MEDIA_MAX_BYTES } from '@sp/contracts';
import type { PostDto } from '@sp/contracts';
import { createDatabase, runMigrations, schema } from '@sp/database';
import type { DatabaseHandle } from '@sp/database';
import { createApp } from './app.js';
import { hashPassword } from './auth/passwords.js';
import { createMemoryStorage, fakeJpeg, testAppDeps } from './test/app.js';

/**
 * Accounts, image upload and posts against a real PostgreSQL (DATABASE_URL must be set).
 *
 *   Org A: alice (owner), bob (member; editor in A1)
 *          workspace A1 with brands "one" and "two"; workspace A2 with brand "three"
 *   Org B: dave (owner); workspace B1 with brand "four"
 */
const env = loadBaseEnv();
const migrationsFolder = path.resolve(import.meta.dirname, '../../../packages/database/migrations');
const run = randomUUID().slice(0, 8);
const PASSWORD = 'a-long-test-password';
const FUTURE = '2099-06-01T09:00:00.000Z';

let database: DatabaseHandle;
let app: ReturnType<typeof createApp>;
const storage = createMemoryStorage();
/** Variants the app asked the worker to publish. */
const enqueued: string[] = [];
let enqueueFails = false;
const ids = { a1: '', a2: '', b1: '', one: '', two: '', three: '', four: '' };
const emails = {
  alice: `alice-p-${run}@example.test`,
  bob: `bob-p-${run}@example.test`,
  dave: `dave-p-${run}@example.test`,
};

type Agent = ReturnType<typeof request.agent>;
let alice: Agent;
let bob: Agent;
let dave: Agent;

async function signIn(email: string): Promise<Agent> {
  const agent = request.agent(app);
  const response = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
  expect(response.status).toBe(200);
  return agent;
}

async function addAccount(agent: Agent, brandId: string, handle: string): Promise<string> {
  const response = await agent
    .post(`/api/v1/brands/${brandId}/accounts`)
    .send({ platform: 'instagram', handle });
  expect(response.status).toBe(201);
  return response.body.account.id as string;
}

async function upload(agent: Agent, workspaceId: string, width = 1080, height = 1080) {
  const response = await agent
    .post(`/api/v1/workspaces/${workspaceId}/media`)
    .set('Content-Type', 'image/jpeg')
    .set('X-Filename', encodeURIComponent('photo.jpg'))
    .send(fakeJpeg(width, height));
  expect(response.status).toBe(201);
  return response.body.media as { id: string; url: string; width: number; height: number };
}

// The run prefix comes first so that handles sort by their label.
const handle = (label: string): string => `${run}_${label}`.toLowerCase();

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
        .values({ name: `Org ${label} ${run}`, slug: `org-p${label}-${run}` })
        .returning({ id: schema.organisations.id }),
    );
  const user = (email: string) =>
    one(
      db
        .insert(schema.users)
        .values({ email, name: email, passwordHash })
        .returning({ id: schema.users.id }),
    );
  const workspace = (organisationId: string, slug: string) =>
    one(
      db
        .insert(schema.workspaces)
        .values({ organisationId, name: slug, slug })
        .returning({ id: schema.workspaces.id }),
    );
  const brand = (workspaceId: string, slug: string) =>
    one(
      db
        .insert(schema.brands)
        .values({ workspaceId, name: `Brand ${slug}`, slug })
        .returning({ id: schema.brands.id }),
    );

  const orgA = await org('a');
  const orgB = await org('b');
  const [aliceId, bobId, daveId] = await Promise.all([
    user(emails.alice),
    user(emails.bob),
    user(emails.dave),
  ]);
  ids.a1 = await workspace(orgA, 'a1');
  ids.a2 = await workspace(orgA, 'a2');
  ids.b1 = await workspace(orgB, 'b1');
  ids.one = await brand(ids.a1, 'one');
  ids.two = await brand(ids.a1, 'two');
  ids.three = await brand(ids.a2, 'three');
  ids.four = await brand(ids.b1, 'four');
  await db.insert(schema.organisationMemberships).values([
    { organisationId: orgA, userId: aliceId, role: 'owner' },
    { organisationId: orgA, userId: bobId, role: 'member' },
    { organisationId: orgB, userId: daveId, role: 'owner' },
  ]);
  await db
    .insert(schema.workspaceMemberships)
    .values({ workspaceId: ids.a1, userId: bobId, role: 'editor' });

  app = createApp(
    testAppDeps({
      db,
      storage,
      enqueuePublish: async (variantId) => {
        if (enqueueFails) throw new Error('Redis is down');
        enqueued.push(variantId);
      },
    }),
  );
  alice = await signIn(emails.alice);
  bob = await signIn(emails.bob);
  dave = await signIn(emails.dave);
});

afterAll(async () => {
  await database.close();
});

describe('social accounts', () => {
  it('adds an account by handle, stored lowercase without the @, not yet connected', async () => {
    const response = await alice.post(`/api/v1/brands/${ids.one}/accounts`).send({
      platform: 'instagram',
      handle: `@${handle('Main').toUpperCase()}`,
      displayName: 'Main',
    });
    expect(response.status).toBe(201);
    expect(response.body.account).toMatchObject({
      workspaceId: ids.a1,
      brandId: ids.one,
      brandName: 'Brand one',
      platform: 'instagram',
      handle: handle('main'),
      displayName: 'Main',
      connectionStatus: 'not_connected',
    });
  });

  it('refuses the same handle twice, whatever the case or brand, without saying where it is', async () => {
    const again = await alice
      .post(`/api/v1/brands/${ids.two}/accounts`)
      .send({ platform: 'instagram', handle: handle('MAIN') });
    const elsewhere = await dave
      .post(`/api/v1/brands/${ids.four}/accounts`)
      .send({ platform: 'instagram', handle: handle('main') });
    expect(again.status).toBe(409);
    expect(elsewhere.status).toBe(409);
    expect(elsewhere.body.error.message).toBe('That account has already been added.');
  });

  it('rejects an invalid handle and an unknown platform', async () => {
    const badHandle = await alice
      .post(`/api/v1/brands/${ids.one}/accounts`)
      .send({ platform: 'instagram', handle: 'has spaces' });
    const badPlatform = await alice
      .post(`/api/v1/brands/${ids.one}/accounts`)
      .send({ platform: 'myspace', handle: 'fine' });
    expect(badHandle.status).toBe(400);
    expect(badPlatform.status).toBe(400);
  });

  it("lists a workspace's accounts only to people who can see the workspace", async () => {
    expect((await bob.get(`/api/v1/workspaces/${ids.a1}/accounts`)).status).toBe(200);
    expect((await bob.get(`/api/v1/workspaces/${ids.a2}/accounts`)).status).toBe(404);
    expect((await dave.get(`/api/v1/workspaces/${ids.a1}/accounts`)).status).toBe(404);
  });

  it('lets only managers add or remove accounts', async () => {
    const accountId = await addAccount(alice, ids.one, handle('removable'));
    expect(
      (
        await bob
          .post(`/api/v1/brands/${ids.one}/accounts`)
          .send({ platform: 'instagram', handle: 'x' })
      ).status,
    ).toBe(403);
    expect((await bob.delete(`/api/v1/accounts/${accountId}`)).status).toBe(403);
    expect((await dave.delete(`/api/v1/accounts/${accountId}`)).status).toBe(404);
    expect(
      (
        await dave
          .post(`/api/v1/brands/${ids.one}/accounts`)
          .send({ platform: 'instagram', handle: 'x' })
      ).status,
    ).toBe(404);
    expect((await alice.delete(`/api/v1/accounts/${accountId}`)).status).toBe(204);
  });
});

describe('image upload', () => {
  it('stores a JPEG under an unguessable key in the workspace and records its size', async () => {
    const media = await upload(alice, ids.a1, 1080, 1350);
    expect(media).toMatchObject({ width: 1080, height: 1350 });
    expect(media.url).toMatch(new RegExp(`^https://media\\.test/${ids.a1}/[0-9a-f-]{36}\\.jpg$`));
    expect(storage.files.has(media.url.replace('https://media.test/', ''))).toBe(true);
  });

  it('never uses the supplied file name as a path', async () => {
    const response = await alice
      .post(`/api/v1/workspaces/${ids.a1}/media`)
      .set('Content-Type', 'image/jpeg')
      .set('X-Filename', encodeURIComponent('../../etc/passwd'))
      .send(fakeJpeg(100, 100));
    expect(response.status).toBe(201);
    expect(response.body.media.filename).toBe('passwd');
    expect(response.body.media.url).not.toContain('passwd');
  });

  it('rejects a file that claims to be a JPEG but is not', async () => {
    const before = storage.files.size;
    const response = await alice
      .post(`/api/v1/workspaces/${ids.a1}/media`)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.from('<html><script>alert(1)</script></html>'));
    expect(response.status).toBe(415);
    expect(response.body.error.code).toBe('unsupported_media');
    expect(storage.files.size).toBe(before);
  });

  it('rejects other content types', async () => {
    const response = await alice
      .post(`/api/v1/workspaces/${ids.a1}/media`)
      .set('Content-Type', 'image/png')
      .send(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(response.status).toBe(415);
  });

  it('rejects an upload over the size limit', async () => {
    const response = await alice
      .post(`/api/v1/workspaces/${ids.a1}/media`)
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.concat([fakeJpeg(10, 10), Buffer.alloc(MEDIA_MAX_BYTES)]));
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('payload_too_large');
  });

  it('refuses uploads from people who cannot manage the workspace', async () => {
    const send = (agent: Agent) =>
      agent
        .post(`/api/v1/workspaces/${ids.a1}/media`)
        .set('Content-Type', 'image/jpeg')
        .send(fakeJpeg(10, 10));
    expect((await send(bob)).status).toBe(403);
    expect((await send(dave)).status).toBe(404);
    expect((await send(request.agent(app))).status).toBe(401);
  });
});

describe('posts', () => {
  let accountOne: string;
  let accountOneB: string;
  let accountTwo: string;
  let accountThree: string;
  let accountFour: string;

  beforeAll(async () => {
    accountOne = await addAccount(alice, ids.one, handle('one'));
    accountOneB = await addAccount(alice, ids.one, handle('one_b'));
    accountTwo = await addAccount(alice, ids.two, handle('two'));
    accountThree = await addAccount(alice, ids.three, handle('three'));
    accountFour = await addAccount(dave, ids.four, handle('four'));
  });

  const draft = (socialAccountId: string, caption = 'A caption') => ({
    socialAccountId,
    caption,
    scheduledAt: null,
  });

  async function createDraft(): Promise<PostDto> {
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: 'Draft',
      mediaAssetId: null,
      variants: [draft(accountOne)],
    });
    expect(response.status).toBe(201);
    return response.body.post as PostDto;
  }

  it('saves a draft with a separate caption for each account, with no image or time', async () => {
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '  Launch  ',
      mediaAssetId: null,
      variants: [draft(accountOne, 'First caption'), draft(accountOneB, 'Second caption')],
    });
    expect(response.status).toBe(201);
    const post = response.body.post as PostDto;
    expect(post).toMatchObject({ title: 'Launch', brandName: 'Brand one', media: null });
    expect(post.variants.map((v) => [v.handle, v.caption, v.status, v.scheduledAt])).toEqual([
      [handle('one'), 'First caption', 'draft', null],
      [handle('one_b'), 'Second caption', 'draft', null],
    ]);
  });

  it('schedules a variant that has an image, a valid caption and a future time', async () => {
    const media = await upload(alice, ids.a1);
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '',
      mediaAssetId: media.id,
      variants: [
        { socialAccountId: accountOne, caption: 'Scheduled', scheduledAt: FUTURE },
        draft(accountOneB),
      ],
    });
    expect(response.status).toBe(201);
    const post = response.body.post as PostDto;
    expect(post.media?.id).toBe(media.id);
    expect(post.variants.map((v) => [v.status, v.scheduledAt])).toEqual([
      ['scheduled', FUTURE],
      ['draft', null],
    ]);
  });

  it('stores the scheduled time as the same instant, whatever offset it was sent in', async () => {
    const media = await upload(alice, ids.a1);
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '',
      mediaAssetId: media.id,
      variants: [
        { socialAccountId: accountOne, caption: 'x', scheduledAt: '2099-07-15T08:30:00Z' },
      ],
    });
    expect(response.body.post.variants[0].scheduledAt).toBe('2099-07-15T08:30:00.000Z');
  });

  it('refuses to schedule without an image, in the past, or with an unusable image, naming the variant', async () => {
    const noImage = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '',
      mediaAssetId: null,
      variants: [
        draft(accountOneB),
        { socialAccountId: accountOne, caption: 'x', scheduledAt: FUTURE },
      ],
    });
    expect(noImage.status).toBe(422);
    expect(noImage.body.error.code).toBe('cannot_schedule');
    expect(noImage.body.error.fields).toEqual([
      { path: 'variants.1', message: 'Instagram posts need an image.' },
    ]);

    const media = await upload(alice, ids.a1);
    const past = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '',
      mediaAssetId: media.id,
      variants: [
        { socialAccountId: accountOne, caption: 'x', scheduledAt: '2020-01-01T00:00:00Z' },
      ],
    });
    expect(past.status).toBe(422);
    expect(past.body.error.fields).toEqual([
      { path: 'variants.0', message: 'The time is in the past.' },
    ]);

    const tall = await upload(alice, ids.a1, 1080, 1920);
    const badShape = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '',
      mediaAssetId: tall.id,
      variants: [{ socialAccountId: accountOne, caption: 'x', scheduledAt: FUTURE }],
    });
    expect(badShape.status).toBe(422);
  });

  it('writes nothing when any variant cannot be scheduled', async () => {
    const before = (await alice.get(`/api/v1/workspaces/${ids.a1}/posts`)).body.posts.length;
    await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: 'Should not exist',
      mediaAssetId: null,
      variants: [
        draft(accountOneB),
        { socialAccountId: accountOne, caption: 'x', scheduledAt: FUTURE },
      ],
    });
    const after = (await alice.get(`/api/v1/workspaces/${ids.a1}/posts`)).body.posts.length;
    expect(after).toBe(before);
  });

  it('allows a draft to break the platform rules, so work in progress can be saved', async () => {
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '',
      mediaAssetId: null,
      variants: [draft(accountOne, 'x'.repeat(3000))],
    });
    expect(response.status).toBe(201);
  });

  it("only accepts accounts of the post's own brand", async () => {
    for (const foreign of [accountTwo, accountThree, accountFour, randomUUID()]) {
      const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
        brandId: ids.one,
        title: '',
        mediaAssetId: null,
        variants: [draft(accountOne), draft(foreign)],
      });
      expect(response.status).toBe(400);
      expect(response.body.error.fields).toEqual([
        {
          path: 'variants.1.socialAccountId',
          message: 'That account does not belong to this brand.',
        },
      ]);
    }
  });

  it('refuses a brand or an image from another workspace', async () => {
    const foreignBrand = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.three,
      title: '',
      mediaAssetId: null,
      variants: [draft(accountThree)],
    });
    expect(foreignBrand.status).toBe(400);
    expect(foreignBrand.body.error.fields[0].path).toBe('brandId');

    const foreignMedia = await upload(dave, ids.b1);
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
      brandId: ids.one,
      title: '',
      mediaAssetId: foreignMedia.id,
      variants: [draft(accountOne)],
    });
    expect(response.status).toBe(400);
    expect(response.body.error.fields[0].path).toBe('mediaAssetId');
  });

  it('replaces the variants on update: changes, adds and removes', async () => {
    const post = await createDraft();
    const response = await alice.put(`/api/v1/posts/${post.id}`).send({
      brandId: ids.one,
      title: 'Edited',
      mediaAssetId: null,
      variants: [draft(accountOneB, 'Only this one now')],
    });
    expect(response.status).toBe(200);
    const updated = response.body.post as PostDto;
    expect(updated.title).toBe('Edited');
    expect(updated.variants.map((v) => [v.handle, v.caption])).toEqual([
      [handle('one_b'), 'Only this one now'],
    ]);
  });

  it("keeps a variant's identity when its caption is edited", async () => {
    const post = await createDraft();
    const response = await alice.put(`/api/v1/posts/${post.id}`).send({
      brandId: ids.one,
      title: 'Draft',
      mediaAssetId: null,
      variants: [draft(accountOne, 'Edited caption')],
    });
    expect(response.body.post.variants[0].id).toBe(post.variants[0]?.id);
  });

  it('turns a scheduled variant back into a draft when its time is cleared', async () => {
    const media = await upload(alice, ids.a1);
    const body = {
      brandId: ids.one,
      title: '',
      mediaAssetId: media.id,
      variants: [
        { socialAccountId: accountOne, caption: 'x', scheduledAt: FUTURE as string | null },
      ],
    };
    const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send(body);
    const cleared = await alice
      .put(`/api/v1/posts/${created.body.post.id}`)
      .send({ ...body, variants: [{ ...body.variants[0], scheduledAt: null }] });
    expect(cleared.body.post.variants[0]).toMatchObject({ status: 'draft', scheduledAt: null });
  });

  it('does not allow the brand of a post to change', async () => {
    const post = await createDraft();
    const response = await alice.put(`/api/v1/posts/${post.id}`).send({
      brandId: ids.two,
      title: '',
      mediaAssetId: null,
      variants: [draft(accountTwo)],
    });
    expect(response.status).toBe(400);
  });

  describe('once a variant is published', () => {
    let post: PostDto;
    let media: { id: string };
    const body = () => ({
      brandId: ids.one,
      title: 'Published',
      mediaAssetId: media.id,
      variants: [
        { socialAccountId: accountOne, caption: 'Live caption', scheduledAt: FUTURE },
        draft(accountOneB, 'Still a draft'),
      ],
    });

    beforeAll(async () => {
      media = await upload(alice, ids.a1);
      const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send(body());
      post = created.body.post as PostDto;
      // Milestone 4 adds the worker that does this. Until then, set it directly.
      await database.db
        .update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: new Date(), externalPostId: 'ig_123' })
        .where(eq(schema.publicationVariants.id, post.variants[0]?.id ?? ''));
    });

    it('still allows the other variants and the title to change', async () => {
      const edited = body();
      edited.title = 'Renamed';
      edited.variants[1] = draft(accountOneB, 'Edited draft');
      const response = await alice.put(`/api/v1/posts/${post.id}`).send(edited);
      expect(response.status).toBe(200);
      expect(response.body.post.variants[0]).toMatchObject({
        status: 'published',
        caption: 'Live caption',
        externalPostId: 'ig_123',
      });
      expect(response.body.post.variants[1].caption).toBe('Edited draft');
    });

    it('refuses to change its caption, time or image, to remove it, or to delete the post', async () => {
      const changedCaption = body();
      changedCaption.variants[0] = {
        socialAccountId: accountOne,
        caption: 'Rewritten',
        scheduledAt: FUTURE,
      };
      const changedTime = body();
      changedTime.variants[0] = {
        socialAccountId: accountOne,
        caption: 'Live caption',
        scheduledAt: '2099-07-01T09:00:00.000Z',
      };
      const removed = { ...body(), variants: [draft(accountOneB)] };
      const otherMedia = await upload(alice, ids.a1);
      const changedImage = { ...body(), mediaAssetId: otherMedia.id };

      for (const attempt of [changedCaption, changedTime, removed, changedImage]) {
        const response = await alice.put(`/api/v1/posts/${post.id}`).send(attempt);
        expect(response.status).toBe(409);
      }
      expect((await alice.delete(`/api/v1/posts/${post.id}`)).status).toBe(409);
      const still = await alice.get(`/api/v1/posts/${post.id}`);
      expect(still.body.post.variants[0].caption).toBe('Live caption');
    });

    it('refuses to remove the account or the brand that the post uses', async () => {
      expect((await alice.delete(`/api/v1/accounts/${accountOne}`)).status).toBe(409);
      expect((await alice.delete(`/api/v1/brands/${ids.one}`)).status).toBe(409);
    });
  });

  describe('publishing actions', () => {
    let media: { id: string };
    beforeAll(async () => {
      media = await upload(alice, ids.a1);
    });

    async function createWith(mediaAssetId: string | null): Promise<PostDto> {
      const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`).send({
        brandId: ids.one,
        title: 'Action',
        mediaAssetId,
        variants: [draft(accountOne, 'Ready to go')],
      });
      expect(response.status).toBe(201);
      return response.body.post as PostDto;
    }
    const variantOf = (post: PostDto): string => post.variants[0]?.id ?? '';
    const setVariant = (
      variantId: string,
      values: Partial<typeof schema.publicationVariants.$inferInsert>,
    ) =>
      database.db
        .update(schema.publicationVariants)
        .set(values)
        .where(eq(schema.publicationVariants.id, variantId));
    const readVariant = async (variantId: string) => {
      const rows = await database.db
        .select()
        .from(schema.publicationVariants)
        .where(eq(schema.publicationVariants.id, variantId));
      const row = rows[0];
      if (row === undefined) throw new Error('Variant not found');
      return row;
    };

    it('publish now makes a draft due at once and asks the worker to publish it', async () => {
      const post = await createWith(media.id);
      const before = Date.now();
      const response = await alice.post(`/api/v1/variants/${variantOf(post)}/publish-now`).send({});
      expect(response.status).toBe(202);
      const variant = (response.body.post as PostDto).variants[0];
      expect(variant?.status).toBe('scheduled');
      const scheduledAt = Date.parse(variant?.scheduledAt ?? '');
      expect(scheduledAt).toBeGreaterThanOrEqual(before);
      expect(scheduledAt).toBeLessThanOrEqual(Date.now());
      expect(enqueued).toContain(variantOf(post));
      await setVariant(variantOf(post), { status: 'cancelled' });
    });

    it('still succeeds when the queue cannot be reached, because the worker checks the database', async () => {
      const post = await createWith(media.id);
      enqueueFails = true;
      try {
        const response = await alice
          .post(`/api/v1/variants/${variantOf(post)}/publish-now`)
          .send({});
        expect(response.status).toBe(202);
        expect((await readVariant(variantOf(post))).status).toBe('scheduled');
      } finally {
        enqueueFails = false;
        await setVariant(variantOf(post), { status: 'cancelled' });
      }
    });

    it('refuses to publish something the platform would not accept, and changes nothing', async () => {
      const post = await createWith(null);
      const response = await alice.post(`/api/v1/variants/${variantOf(post)}/publish-now`).send({});
      expect(response.status).toBe(422);
      expect(response.body.error.fields).toEqual([
        { path: 'variant', message: 'Instagram posts need an image.' },
      ]);
      expect((await readVariant(variantOf(post))).status).toBe('draft');
      expect(enqueued).not.toContain(variantOf(post));
    });

    it('refuses to publish what is already published or being published', async () => {
      for (const status of ['published', 'publishing'] as const) {
        const post = await createWith(media.id);
        await setVariant(variantOf(post), { status, scheduledAt: new Date() });
        const response = await alice
          .post(`/api/v1/variants/${variantOf(post)}/publish-now`)
          .send({});
        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('conflict');
        expect((await readVariant(variantOf(post))).status).toBe(status);
        await setVariant(variantOf(post), { status: 'cancelled' });
      }
    });

    it('needs confirmation before retrying an attempt that may have gone out', async () => {
      const post = await createWith(media.id);
      const id = variantOf(post);
      await setVariant(id, {
        status: 'failed',
        failureKind: 'uncertain',
        failureReason: 'Contact was lost.',
        attemptCount: 1,
        scheduledAt: new Date(Date.now() - 60_000),
        providerCheckpoint: { stage: 'sending' },
      });

      const unconfirmed = await alice.post(`/api/v1/variants/${id}/publish-now`).send({});
      expect(unconfirmed.status).toBe(409);
      expect(unconfirmed.body.error.code).toBe('confirmation_required');
      expect((await readVariant(id)).status).toBe('failed');
      expect(enqueued).not.toContain(id);

      const refused = await alice
        .post(`/api/v1/variants/${id}/publish-now`)
        .send({ confirmNotPublished: false });
      expect(refused.status).toBe(409);

      const confirmed = await alice
        .post(`/api/v1/variants/${id}/publish-now`)
        .send({ confirmNotPublished: true });
      expect(confirmed.status).toBe(202);
      // Everything about the earlier attempt is forgotten.
      expect(await readVariant(id)).toMatchObject({
        status: 'scheduled',
        failureKind: null,
        failureReason: null,
        attemptCount: 0,
        nextAttemptAt: null,
        providerCheckpoint: null,
      });
      await setVariant(id, { status: 'cancelled' });
    });

    it('retries other failures without confirmation', async () => {
      const post = await createWith(media.id);
      const id = variantOf(post);
      await setVariant(id, {
        status: 'failed',
        failureKind: 'rejected',
        failureReason: 'No.',
        attemptCount: 1,
      });
      expect((await alice.post(`/api/v1/variants/${id}/publish-now`).send({})).status).toBe(202);
      await setVariant(id, { status: 'cancelled' });
    });

    it('reports the failure kind and reason with the post', async () => {
      const post = await createWith(media.id);
      await setVariant(variantOf(post), {
        status: 'failed',
        failureKind: 'gave_up',
        failureReason: 'Gave up after 5 attempts.',
      });
      const read = await alice.get(`/api/v1/posts/${post.id}`);
      expect(read.body.post.variants[0]).toMatchObject({
        status: 'failed',
        failureKind: 'gave_up',
        failureReason: 'Gave up after 5 attempts.',
      });
    });

    it('saving a failed variant again clears the failure', async () => {
      const post = await createWith(media.id);
      const id = variantOf(post);
      await setVariant(id, {
        status: 'failed',
        failureKind: 'rejected',
        failureReason: 'No.',
        attemptCount: 3,
        nextAttemptAt: new Date(),
      });
      const saved = await alice.put(`/api/v1/posts/${post.id}`).send({
        brandId: ids.one,
        title: 'Action',
        mediaAssetId: media.id,
        variants: [{ socialAccountId: accountOne, caption: 'Fixed', scheduledAt: FUTURE }],
      });
      expect(saved.status).toBe(200);
      expect(await readVariant(id)).toMatchObject({
        status: 'scheduled',
        failureKind: null,
        failureReason: null,
        attemptCount: 0,
        nextAttemptAt: null,
      });
    });

    it('cancels a scheduled variant, and only a scheduled one', async () => {
      const post = await createWith(media.id);
      const id = variantOf(post);
      expect((await alice.post(`/api/v1/variants/${id}/cancel`)).status).toBe(409);
      await setVariant(id, { status: 'scheduled', scheduledAt: new Date(FUTURE) });
      const cancelled = await alice.post(`/api/v1/variants/${id}/cancel`);
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.post.variants[0].status).toBe('cancelled');
      expect((await alice.post(`/api/v1/variants/${id}/cancel`)).status).toBe(409);
      await setVariant(id, { status: 'publishing' });
      expect((await alice.post(`/api/v1/variants/${id}/cancel`)).status).toBe(409);
      await setVariant(id, { status: 'cancelled' });
    });

    it('lets only managers publish or cancel, and hides variants from outsiders', async () => {
      const post = await createWith(media.id);
      const id = variantOf(post);
      await setVariant(id, { status: 'scheduled', scheduledAt: new Date(FUTURE) });
      for (const action of ['publish-now', 'cancel']) {
        expect((await bob.post(`/api/v1/variants/${id}/${action}`).send({})).status).toBe(403);
        expect((await dave.post(`/api/v1/variants/${id}/${action}`).send({})).status).toBe(404);
        expect((await request(app).post(`/api/v1/variants/${id}/${action}`).send({})).status).toBe(
          401,
        );
        expect(
          (await alice.post(`/api/v1/variants/${randomUUID()}/${action}`).send({})).status,
        ).toBe(404);
      }
      expect((await readVariant(id)).status).toBe('scheduled');
      expect(enqueued).not.toContain(id);
    });

    it('summarises publishing for the workspaces the user can see, and no others', async () => {
      const mine = await dave.get('/api/v1/publishing/summary');
      expect(mine.status).toBe(200);
      const before = mine.body.summary as { failed: number; published: number };

      const post = await createWith(media.id);
      await setVariant(variantOf(post), { status: 'failed', failureKind: 'rejected' });
      const aliceSummary = (await alice.get('/api/v1/publishing/summary')).body.summary;
      expect(aliceSummary.failed).toBeGreaterThanOrEqual(1);
      expect(Object.keys(aliceSummary).sort()).toEqual([
        'failed',
        'published',
        'publishing',
        'scheduled',
      ]);
      // Alice's failure is not counted for Dave, who is in another organisation.
      expect((await dave.get('/api/v1/publishing/summary')).body.summary).toEqual(before);
      expect((await request(app).get('/api/v1/publishing/summary')).status).toBe(401);
    });
  });

  it('deletes a draft post', async () => {
    const post = await createDraft();
    expect((await alice.delete(`/api/v1/posts/${post.id}`)).status).toBe(204);
    expect((await alice.get(`/api/v1/posts/${post.id}`)).status).toBe(404);
  });

  it("lists a workspace's posts newest first, and only that workspace's", async () => {
    const first = await createDraft();
    const second = await createDraft();
    const listed = (await alice.get(`/api/v1/workspaces/${ids.a1}/posts`)).body.posts as PostDto[];
    const order = listed.map((post) => post.id);
    expect(order.indexOf(second.id)).toBeLessThan(order.indexOf(first.id));
    expect(listed.every((post) => post.workspaceId === ids.a1)).toBe(true);
    expect((await alice.get(`/api/v1/workspaces/${ids.a2}/posts`)).body.posts).toEqual([]);
  });

  it('lets a read-only member read posts but not create, change or delete them', async () => {
    const post = await createDraft();
    const body = { brandId: ids.one, title: '', mediaAssetId: null, variants: [draft(accountOne)] };
    expect((await bob.get(`/api/v1/workspaces/${ids.a1}/posts`)).status).toBe(200);
    expect((await bob.get(`/api/v1/posts/${post.id}`)).status).toBe(200);
    expect((await bob.post(`/api/v1/workspaces/${ids.a1}/posts`).send(body)).status).toBe(403);
    expect((await bob.put(`/api/v1/posts/${post.id}`).send(body)).status).toBe(403);
    expect((await bob.delete(`/api/v1/posts/${post.id}`)).status).toBe(403);
  });

  it('hides posts from people outside the workspace, as if they did not exist', async () => {
    const post = await createDraft();
    const body = { brandId: ids.one, title: '', mediaAssetId: null, variants: [draft(accountOne)] };
    const missing = await dave.get(`/api/v1/posts/${randomUUID()}`);
    const hidden = await dave.get(`/api/v1/posts/${post.id}`);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toEqual(missing.body);
    expect((await dave.put(`/api/v1/posts/${post.id}`).send(body)).status).toBe(404);
    expect((await dave.delete(`/api/v1/posts/${post.id}`)).status).toBe(404);
    expect((await dave.get(`/api/v1/workspaces/${ids.a1}/posts`)).status).toBe(404);
    expect((await dave.post(`/api/v1/workspaces/${ids.a1}/posts`).send(body)).status).toBe(404);
    expect((await alice.get(`/api/v1/posts/${post.id}`)).status).toBe(200);
  });

  it('requires a session for every account, media and post route', async () => {
    const anonymous = request(app);
    const responses = await Promise.all([
      anonymous.get(`/api/v1/workspaces/${ids.a1}/accounts`),
      anonymous.get(`/api/v1/workspaces/${ids.a1}/posts`),
      anonymous.post(`/api/v1/workspaces/${ids.a1}/posts`).send({}),
      anonymous.get(`/api/v1/posts/${randomUUID()}`),
      anonymous.put(`/api/v1/posts/${randomUUID()}`).send({}),
      anonymous.delete(`/api/v1/posts/${randomUUID()}`),
      anonymous.delete(`/api/v1/accounts/${randomUUID()}`),
      anonymous.post(`/api/v1/brands/${ids.one}/accounts`).send({}),
    ]);
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(401));
  });
});
