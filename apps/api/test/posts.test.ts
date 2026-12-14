import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { MEDIA_MAX_BYTES } from '@sp/contracts';
import type { PostDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { serveMedia } from '../src/media/serve.js';
import { ContentClient, scheduleSpy } from './content-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  fakeJpeg,
  withDb,
} from './helpers.js';

/**
 * Accounts, image upload and posts, against the real database and R2.
 *
 *   Org A: alice (owner), bob (member; editor in A1)
 *          workspace A1 with brands "one" and "two"; workspace A2 with brand "three"
 *   Org B: dave (owner); workspace B1 with brand "four"
 */
const FUTURE = '2099-06-01T09:00:00.000Z';
const ids = { a1: '', a2: '', b1: '', one: '', two: '', three: '', four: '' };

let alice: ContentClient;
let bob: ContentClient;
let dave: ContentClient;
const anonymous = (): ContentClient => new ContentClient();

async function addAccount(agent: ContentClient, brandId: string, handle: string): Promise<string> {
  const response = await agent.post(`/api/v1/brands/${brandId}/accounts`, {
    platform: 'instagram',
    handle,
  });
  expect(response.status).toBe(201);
  return response.body.account.id as string;
}

const jpegHeaders = (filename = 'photo.jpg'): Record<string, string> => ({
  'Content-Type': 'image/jpeg',
  'X-Filename': encodeURIComponent(filename),
});

async function upload(agent: ContentClient, workspaceId: string, width = 1080, height = 1080) {
  const response = await agent.request('POST', `/api/v1/workspaces/${workspaceId}/media`, {
    headers: jpegHeaders(),
    raw: fakeJpeg(width, height),
  });
  expect(response.status).toBe(201);
  return response.body.media as { id: string; url: string; width: number; height: number };
}

const storageKeyOf = (url: string): string => url.replace(/^\/media\//, '');
const countStored = async (): Promise<number> => (await env.MEDIA.list()).objects.length;

const handle = (label: string): string => label.toLowerCase();

beforeAll(async () => {
  const orgA = await createOrganisation('Org a');
  const orgB = await createOrganisation('Org b');
  const aliceUser = await createUser('alice', { organisationId: orgA, role: 'owner' });
  const bobUser = await createUser('bob', { organisationId: orgA, role: 'member' });
  const daveUser = await createUser('dave', { organisationId: orgB, role: 'owner' });
  ids.a1 = await createWorkspace(orgA, 'a1');
  ids.a2 = await createWorkspace(orgA, 'a2');
  ids.b1 = await createWorkspace(orgB, 'b1');
  ids.one = await createBrand(ids.a1, 'Brand one');
  ids.two = await createBrand(ids.a1, 'Brand two');
  ids.three = await createBrand(ids.a2, 'Brand three');
  ids.four = await createBrand(ids.b1, 'Brand four');
  await addWorkspaceMember(ids.a1, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  dave = new ContentClient().as(daveUser.id);
});

describe('social accounts', () => {
  it('adds an account by handle, stored lowercase without the @, not yet connected', async () => {
    const response = await alice.post(`/api/v1/brands/${ids.one}/accounts`, {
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
    const again = await alice.post(`/api/v1/brands/${ids.two}/accounts`, {
      platform: 'instagram',
      handle: handle('MAIN'),
    });
    const elsewhere = await dave.post(`/api/v1/brands/${ids.four}/accounts`, {
      platform: 'instagram',
      handle: handle('main'),
    });
    expect(again.status).toBe(409);
    expect(elsewhere.status).toBe(409);
    expect(elsewhere.body.error.message).toBe('That account has already been added.');
  });

  it('rejects an invalid handle and an unknown platform', async () => {
    const badHandle = await alice.post(`/api/v1/brands/${ids.one}/accounts`, {
      platform: 'instagram',
      handle: 'has spaces',
    });
    const badPlatform = await alice.post(`/api/v1/brands/${ids.one}/accounts`, {
      platform: 'myspace',
      handle: 'fine',
    });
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
    const body = { platform: 'instagram', handle: 'x' };
    expect((await bob.post(`/api/v1/brands/${ids.one}/accounts`, body)).status).toBe(403);
    expect((await bob.delete(`/api/v1/accounts/${accountId}`)).status).toBe(403);
    expect((await dave.delete(`/api/v1/accounts/${accountId}`)).status).toBe(404);
    expect((await dave.post(`/api/v1/brands/${ids.one}/accounts`, body)).status).toBe(404);
    expect((await alice.delete(`/api/v1/accounts/${accountId}`)).status).toBe(204);
  });
});

describe('image upload', () => {
  it('stores a JPEG under an unguessable key in the workspace and records its size', async () => {
    const media = await upload(alice, ids.a1, 1080, 1350);
    expect(media).toMatchObject({ width: 1080, height: 1350 });
    expect(media.url).toMatch(new RegExp(`^/media/${ids.a1}/[0-9a-f-]{36}\\.jpg$`));
    expect(await env.MEDIA.head(storageKeyOf(media.url))).not.toBeNull();
  });

  it('serves the uploaded bytes at the address the upload returned', async () => {
    const media = await upload(alice, ids.a1, 640, 480);
    const response = await serveMedia(new Request(`https://app.test${media.url}`), env.MEDIA);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(fakeJpeg(640, 480));
  });

  it('never uses the supplied file name as a path', async () => {
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: jpegHeaders('../../etc/passwd'),
      raw: fakeJpeg(100, 100),
    });
    expect(response.status).toBe(201);
    expect(response.body.media.filename).toBe('passwd');
    expect(response.body.media.url).not.toContain('passwd');
  });

  it('rejects a file that claims to be a JPEG but is not', async () => {
    const before = await countStored();
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: jpegHeaders(),
      raw: new TextEncoder().encode('<html><script>alert(1)</script></html>'),
    });
    expect(response.status).toBe(415);
    expect(response.body.error.code).toBe('unsupported_media');
    expect(response.body.error.message).toBe('That file is not a readable JPEG image.');
    expect(await countStored()).toBe(before);
  });

  it('rejects other content types', async () => {
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: { 'Content-Type': 'image/png' },
      raw: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(response.status).toBe(415);
    expect(response.body.error.message).toBe('Upload a JPEG image.');
  });

  it('rejects an empty upload', async () => {
    const before = await countStored();
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: jpegHeaders(),
      raw: new Uint8Array(0),
    });
    expect(response.status).toBe(400);
    expect(await countStored()).toBe(before);
  });

  it('rejects an upload over the size limit', async () => {
    const before = await countStored();
    const body = new Uint8Array(MEDIA_MAX_BYTES + 1);
    body.set(fakeJpeg(10, 10));
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: jpegHeaders(),
      raw: body,
    });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('payload_too_large');
    expect(response.body.error.message).toBe('That is too large to upload.');
    expect(await countStored()).toBe(before);
  });

  it('rejects a declared size over the limit before reading the body', async () => {
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: { ...jpegHeaders(), 'Content-Length': String(MEDIA_MAX_BYTES + 1) },
      raw: fakeJpeg(10, 10),
    });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('payload_too_large');
  });

  it('accepts a Blob-style upload: image/jpeg exactly, and no Content-Length header', async () => {
    // A streamed body carries no Content-Length, which is how a chunked request arrives.
    const bytes = fakeJpeg(900, 700);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 10));
        controller.enqueue(bytes.slice(10));
        controller.close();
      },
    });
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: { 'Content-Type': 'image/jpeg', Accept: 'application/json' },
      raw: stream,
    });
    expect(response.status).toBe(201);
    expect(response.body.media).toMatchObject({ width: 900, height: 700 });
  });

  it('accepts the Content-Type with a parameter or in capitals', async () => {
    const response = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: { 'Content-Type': 'Image/JPEG; charset=binary' },
      raw: fakeJpeg(50, 50),
    });
    expect(response.status).toBe(201);
  });

  it('refuses uploads from people who cannot manage the workspace', async () => {
    const send = (agent: ContentClient) =>
      agent.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
        headers: jpegHeaders(),
        raw: fakeJpeg(10, 10),
      });
    expect((await send(bob)).status).toBe(403);
    expect((await send(dave)).status).toBe(404);
    expect((await send(anonymous())).status).toBe(401);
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
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
      brandId: ids.one,
      title: 'Draft',
      mediaAssetId: null,
      variants: [draft(accountOne)],
    });
    expect(response.status).toBe(201);
    return response.body.post as PostDto;
  }

  it('saves a draft with a separate caption for each account, with no image or time', async () => {
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const noImage = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const past = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const badShape = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
      brandId: ids.one,
      title: '',
      mediaAssetId: tall.id,
      variants: [{ socialAccountId: accountOne, caption: 'x', scheduledAt: FUTURE }],
    });
    expect(badShape.status).toBe(422);
  });

  it('writes nothing when any variant cannot be scheduled', async () => {
    const before = (await alice.get(`/api/v1/workspaces/${ids.a1}/posts`)).body.posts.length;
    await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
      brandId: ids.one,
      title: '',
      mediaAssetId: null,
      variants: [draft(accountOne, 'x'.repeat(3000))],
    });
    expect(response.status).toBe(201);
  });

  it("only accepts accounts of the post's own brand", async () => {
    for (const foreign of [accountTwo, accountThree, accountFour, crypto.randomUUID()]) {
      const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const foreignBrand = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
      brandId: ids.three,
      title: '',
      mediaAssetId: null,
      variants: [draft(accountThree)],
    });
    expect(foreignBrand.status).toBe(400);
    expect(foreignBrand.body.error.fields[0].path).toBe('brandId');

    const foreignMedia = await upload(dave, ids.b1);
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
    const response = await alice.put(`/api/v1/posts/${post.id}`, {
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
    const response = await alice.put(`/api/v1/posts/${post.id}`, {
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
    const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, body);
    const cleared = await alice.put(`/api/v1/posts/${created.body.post.id}`, {
      ...body,
      variants: [{ ...body.variants[0], scheduledAt: null }],
    });
    expect(cleared.body.post.variants[0]).toMatchObject({ status: 'draft', scheduledAt: null });
  });

  it('does not allow the brand of a post to change', async () => {
    const post = await createDraft();
    const response = await alice.put(`/api/v1/posts/${post.id}`, {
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
      const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, body());
      post = created.body.post as PostDto;
      // The scheduler publishes variants; here the outcome is set directly.
      await withDb((db) => {
        db.update(schema.publicationVariants)
          .set({ status: 'published', publishedAt: new Date(), externalPostId: 'ig_123' })
          .where(eq(schema.publicationVariants.id, post.variants[0]?.id ?? ''))
          .run();
      });
    });

    it('still allows the other variants and the title to change', async () => {
      const edited = body();
      edited.title = 'Renamed';
      edited.variants[1] = draft(accountOneB, 'Edited draft');
      const response = await alice.put(`/api/v1/posts/${post.id}`, edited);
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
        const response = await alice.put(`/api/v1/posts/${post.id}`, attempt);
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
      const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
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
      withDb((db) => {
        db.update(schema.publicationVariants)
          .set(values)
          .where(eq(schema.publicationVariants.id, variantId))
          .run();
      });
    const readVariant = (variantId: string) =>
      withDb((db) => {
        const row = db
          .select()
          .from(schema.publicationVariants)
          .where(eq(schema.publicationVariants.id, variantId))
          .get();
        if (row === undefined) throw new Error('Variant not found');
        return row;
      });

    it('publish now makes a draft due at once and asks the worker to publish it', async () => {
      const post = await createWith(media.id);
      scheduleSpy.reset();
      const before = Date.now();
      const response = await alice.post(`/api/v1/variants/${variantOf(post)}/publish-now`, {});
      expect(response.status).toBe(202);
      const variant = (response.body.post as PostDto).variants[0];
      expect(variant?.status).toBe('scheduled');
      const scheduledAt = Date.parse(variant?.scheduledAt ?? '');
      expect(scheduledAt).toBeGreaterThanOrEqual(before);
      expect(scheduledAt).toBeLessThanOrEqual(Date.now());
      expect(scheduleSpy.calls).toBe(1);
      await setVariant(variantOf(post), { status: 'cancelled' });
    });

    it('still succeeds when the queue cannot be reached, because the worker checks the database', async () => {
      const post = await createWith(media.id);
      scheduleSpy.reset();
      scheduleSpy.failure = new Error('The scheduler is down');
      try {
        const response = await alice.post(`/api/v1/variants/${variantOf(post)}/publish-now`, {});
        expect(response.status).toBe(202);
        expect(scheduleSpy.calls).toBe(1);
        expect((await readVariant(variantOf(post))).status).toBe('scheduled');
      } finally {
        scheduleSpy.reset();
        await setVariant(variantOf(post), { status: 'cancelled' });
      }
    });

    it('refuses to publish something the platform would not accept, and changes nothing', async () => {
      const post = await createWith(null);
      scheduleSpy.reset();
      const response = await alice.post(`/api/v1/variants/${variantOf(post)}/publish-now`, {});
      expect(response.status).toBe(422);
      expect(response.body.error.fields).toEqual([
        { path: 'variant', message: 'Instagram posts need an image.' },
      ]);
      expect((await readVariant(variantOf(post))).status).toBe('draft');
      expect(scheduleSpy.calls).toBe(0);
    });

    it('refuses to publish what is already published or being published', async () => {
      for (const status of ['published', 'publishing'] as const) {
        const post = await createWith(media.id);
        await setVariant(variantOf(post), { status, scheduledAt: new Date() });
        const response = await alice.post(`/api/v1/variants/${variantOf(post)}/publish-now`, {});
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
      scheduleSpy.reset();

      const unconfirmed = await alice.post(`/api/v1/variants/${id}/publish-now`, {});
      expect(unconfirmed.status).toBe(409);
      expect(unconfirmed.body.error.code).toBe('confirmation_required');
      expect((await readVariant(id)).status).toBe('failed');
      expect(scheduleSpy.calls).toBe(0);

      const refused = await alice.post(`/api/v1/variants/${id}/publish-now`, {
        confirmNotPublished: false,
      });
      expect(refused.status).toBe(409);

      const confirmed = await alice.post(`/api/v1/variants/${id}/publish-now`, {
        confirmNotPublished: true,
      });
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

    it('keeps an attempt that may have gone out marked as uncertain when the post is saved', async () => {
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

      // Saving with a new caption and a new time must not turn it into a fresh schedule.
      const saved = await alice.put(`/api/v1/posts/${post.id}`, {
        brandId: ids.one,
        title: 'Action',
        mediaAssetId: media.id,
        variants: [{ socialAccountId: accountOne, caption: 'Edited', scheduledAt: FUTURE }],
      });
      expect(saved.status).toBe(200);
      expect(await readVariant(id)).toMatchObject({
        status: 'failed',
        failureKind: 'uncertain',
        caption: 'Edited',
        attemptCount: 1,
        providerCheckpoint: { stage: 'sending' },
      });

      // Retrying still needs the confirmation.
      const unconfirmed = await alice.post(`/api/v1/variants/${id}/publish-now`, {});
      expect(unconfirmed.body.error.code).toBe('confirmation_required');
      await setVariant(id, { status: 'cancelled', failureKind: null });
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
      expect((await alice.post(`/api/v1/variants/${id}/publish-now`, {})).status).toBe(202);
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
      const saved = await alice.put(`/api/v1/posts/${post.id}`, {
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
      scheduleSpy.reset();
      for (const action of ['publish-now', 'cancel']) {
        expect((await bob.post(`/api/v1/variants/${id}/${action}`, {})).status).toBe(403);
        expect((await dave.post(`/api/v1/variants/${id}/${action}`, {})).status).toBe(404);
        expect((await anonymous().post(`/api/v1/variants/${id}/${action}`, {})).status).toBe(401);
        expect(
          (await alice.post(`/api/v1/variants/${crypto.randomUUID()}/${action}`, {})).status,
        ).toBe(404);
      }
      expect((await readVariant(id)).status).toBe('scheduled');
      expect(scheduleSpy.calls).toBe(0);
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
        'readyToPost',
        'scheduled',
      ]);
      // Alice's failure is not counted for Dave, who is in another organisation.
      expect((await dave.get('/api/v1/publishing/summary')).body.summary).toEqual(before);
      expect((await anonymous().get('/api/v1/publishing/summary')).status).toBe(401);
    });
  });

  describe('a post with no accounts', () => {
    const noVariants = (title = 'No accounts') => ({
      brandId: ids.one,
      title,
      mediaAssetId: null,
      variants: [],
    });

    it('is saved as a draft with an empty list of variants', async () => {
      const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, noVariants());
      expect(response.status).toBe(201);
      expect((response.body.post as PostDto).variants).toEqual([]);
      expect(response.body.post.title).toBe('No accounts');
    });

    it('is what an update leaves when every account is removed', async () => {
      const post = await createDraft();
      const response = await alice.put(`/api/v1/posts/${post.id}`, noVariants('Emptied'));
      expect(response.status).toBe(200);
      expect((response.body.post as PostDto).variants).toEqual([]);
      const read = await alice.get(`/api/v1/posts/${post.id}`);
      expect((read.body.post as PostDto).variants).toEqual([]);
    });

    it('is listed, readable, and can be deleted', async () => {
      const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, noVariants('Listed'));
      const post = created.body.post as PostDto;
      const listed = (await alice.get(`/api/v1/workspaces/${ids.a1}/posts`)).body
        .posts as PostDto[];
      expect(listed.find((item) => item.id === post.id)?.variants).toEqual([]);
      expect((await alice.get(`/api/v1/posts/${post.id}`)).status).toBe(200);
      expect((await alice.delete(`/api/v1/posts/${post.id}`)).status).toBe(204);
      expect((await alice.get(`/api/v1/posts/${post.id}`)).status).toBe(404);
    });

    it('keeps its image and never appears on the calendar', async () => {
      const media = await upload(alice, ids.a1);
      const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
        ...noVariants('Calendar check'),
        mediaAssetId: media.id,
      });
      expect(created.status).toBe(201);
      expect((created.body.post as PostDto).media?.id).toBe(media.id);
      // A scheduled post in the same range shows the calendar is working.
      const scheduled = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
        brandId: ids.one,
        title: 'Scheduled beside it',
        mediaAssetId: media.id,
        variants: [{ socialAccountId: accountOne, caption: 'Hi', scheduledAt: FUTURE }],
      });
      expect(scheduled.status).toBe(201);
      const calendar = await alice.get(
        '/api/v1/calendar?from=2099-05-25T00:00:00.000Z&to=2099-06-10T00:00:00.000Z',
      );
      expect(calendar.status).toBe(200);
      const entries = calendar.body.entries as Array<{ postId: string }>;
      expect(entries.some((entry) => entry.postId === scheduled.body.post.id)).toBe(true);
      expect(entries.some((entry) => entry.postId === created.body.post.id)).toBe(false);
    });

    it('cannot drop a published variant, even when asked for no variants', async () => {
      const post = await createDraft();
      await withDb((db) => {
        db.update(schema.publicationVariants)
          .set({ status: 'published', publishedAt: new Date() })
          .where(eq(schema.publicationVariants.postId, post.id))
          .run();
      });
      const response = await alice.put(`/api/v1/posts/${post.id}`, noVariants('Nope'));
      expect(response.status).toBe(409);
    });

    it('tells the scheduler exactly once, on create and on update', async () => {
      scheduleSpy.reset();
      const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, noVariants('Spy'));
      expect(created.status).toBe(201);
      expect(scheduleSpy.calls).toBe(1);
      scheduleSpy.reset();
      const updated = await alice.put(`/api/v1/posts/${created.body.post.id}`, noVariants('Spy 2'));
      expect(updated.status).toBe(200);
      expect(scheduleSpy.calls).toBe(1);
    });
  });

  it('refuses more than 20 variants', async () => {
    const variants = Array.from({ length: 21 }, () => draft(accountOne));
    const response = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
      brandId: ids.one,
      title: '',
      mediaAssetId: null,
      variants,
    });
    expect(response.status).toBe(400);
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
    expect((await bob.post(`/api/v1/workspaces/${ids.a1}/posts`, body)).status).toBe(403);
    expect((await bob.put(`/api/v1/posts/${post.id}`, body)).status).toBe(403);
    expect((await bob.delete(`/api/v1/posts/${post.id}`)).status).toBe(403);
  });

  it('hides posts from people outside the workspace, as if they did not exist', async () => {
    const post = await createDraft();
    const body = { brandId: ids.one, title: '', mediaAssetId: null, variants: [draft(accountOne)] };
    const missing = await dave.get(`/api/v1/posts/${crypto.randomUUID()}`);
    const hidden = await dave.get(`/api/v1/posts/${post.id}`);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toEqual(missing.body);
    expect((await dave.put(`/api/v1/posts/${post.id}`, body)).status).toBe(404);
    expect((await dave.delete(`/api/v1/posts/${post.id}`)).status).toBe(404);
    expect((await dave.get(`/api/v1/workspaces/${ids.a1}/posts`)).status).toBe(404);
    expect((await dave.post(`/api/v1/workspaces/${ids.a1}/posts`, body)).status).toBe(404);
    expect((await alice.get(`/api/v1/posts/${post.id}`)).status).toBe(200);
  });

  it('requires a session for every account, media and post route', async () => {
    const client = anonymous();
    const responses = await Promise.all([
      client.get(`/api/v1/workspaces/${ids.a1}/accounts`),
      client.get(`/api/v1/workspaces/${ids.a1}/posts`),
      client.post(`/api/v1/workspaces/${ids.a1}/posts`, {}),
      client.get(`/api/v1/posts/${crypto.randomUUID()}`),
      client.put(`/api/v1/posts/${crypto.randomUUID()}`, {}),
      client.delete(`/api/v1/posts/${crypto.randomUUID()}`),
      client.delete(`/api/v1/accounts/${crypto.randomUUID()}`),
      client.post(`/api/v1/brands/${ids.one}/accounts`, {}),
    ]);
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(401));
  });

  describe('telling the scheduler', () => {
    it('is told exactly once after each successful change, and not at all after a failed one', async () => {
      const media = await upload(alice, ids.a1);
      const body = (scheduledAt: string | null) => ({
        brandId: ids.one,
        title: 'Notify',
        mediaAssetId: media.id,
        variants: [{ socialAccountId: accountOne, caption: 'Notify', scheduledAt }],
      });
      const changes = async <T>(action: () => Promise<T>): Promise<[T, number]> => {
        scheduleSpy.reset();
        const result = await action();
        return [result, scheduleSpy.calls];
      };

      // Create.
      const [created, createCalls] = await changes(() =>
        alice.post(`/api/v1/workspaces/${ids.a1}/posts`, body(FUTURE)),
      );
      expect(created.status).toBe(201);
      expect(createCalls).toBe(1);
      const postId = created.body.post.id as string;
      const variantId = created.body.post.variants[0].id as string;

      // Update.
      const [updated, updateCalls] = await changes(() =>
        alice.put(`/api/v1/posts/${postId}`, body('2099-08-01T09:00:00.000Z')),
      );
      expect(updated.status).toBe(200);
      expect(updateCalls).toBe(1);

      // Cancel, then publish now (a cancelled variant can be published again).
      const [cancelled, cancelCalls] = await changes(() =>
        alice.post(`/api/v1/variants/${variantId}/cancel`),
      );
      expect(cancelled.status).toBe(200);
      expect(cancelCalls).toBe(1);
      const [published, publishCalls] = await changes(() =>
        alice.post(`/api/v1/variants/${variantId}/publish-now`, {}),
      );
      expect(published.status).toBe(202);
      expect(publishCalls).toBe(1);

      // Rejected requests tell it nothing.
      await withDb((db) => {
        db.update(schema.publicationVariants)
          .set({ status: 'published', publishedAt: new Date() })
          .where(eq(schema.publicationVariants.id, variantId))
          .run();
      });
      const rejected = [
        () => alice.post(`/api/v1/workspaces/${ids.a1}/posts`, { ...body(FUTURE), brandId: 'x' }),
        () => alice.post(`/api/v1/workspaces/${ids.a1}/posts`, body('2020-01-01T00:00:00Z')),
        () => bob.post(`/api/v1/workspaces/${ids.a1}/posts`, body(FUTURE)),
        () => alice.put(`/api/v1/posts/${postId}`, body('2099-09-01T09:00:00.000Z')),
        () => bob.put(`/api/v1/posts/${postId}`, body(FUTURE)),
        () => dave.put(`/api/v1/posts/${postId}`, body(FUTURE)),
        () => alice.delete(`/api/v1/posts/${postId}`),
        () => bob.delete(`/api/v1/posts/${postId}`),
        () => alice.post(`/api/v1/variants/${variantId}/cancel`),
        () => alice.post(`/api/v1/variants/${variantId}/publish-now`, {}),
        () => dave.post(`/api/v1/variants/${variantId}/publish-now`, {}),
      ];
      for (const attempt of rejected) {
        const [response, calls] = await changes(attempt);
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(calls).toBe(0);
      }

      // Delete, once nothing has been published.
      const draftPost = await createDraft();
      const [deleted, deleteCalls] = await changes(() =>
        alice.delete(`/api/v1/posts/${draftPost.id}`),
      );
      expect(deleted.status).toBe(204);
      expect(deleteCalls).toBe(1);
    });

    it('still saves the change when the scheduler cannot be told', async () => {
      scheduleSpy.reset();
      scheduleSpy.failure = new Error('The scheduler is down');
      try {
        const created = await alice.post(`/api/v1/workspaces/${ids.a1}/posts`, {
          brandId: ids.one,
          title: 'Saved anyway',
          mediaAssetId: null,
          variants: [draft(accountOne)],
        });
        expect(created.status).toBe(201);
        expect(scheduleSpy.calls).toBe(1);
        expect((await alice.get(`/api/v1/posts/${created.body.post.id}`)).status).toBe(200);
        expect((await alice.delete(`/api/v1/posts/${created.body.post.id}`)).status).toBe(204);
      } finally {
        scheduleSpy.reset();
      }
    });
  });
});
