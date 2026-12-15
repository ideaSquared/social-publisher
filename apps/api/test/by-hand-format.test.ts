import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_RULES, schedulingProblems, variantPublishMode } from '@sp/contracts';
import type { PostFormat, PostDto, PublishPostNowResponse, ReadyToPostDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { PublicationVariant } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import {
  failMissedVariants,
  findDueVariantIds,
  publishVariant,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import { ContentClient } from './content-helpers.js';
import { createBrand, createOrganisation, createUser, createWorkspace, withDb } from './helpers.js';

/**
 * A video, or a carousel with no images stored, cannot be sent by the app, so every account of
 * such a post is posted by hand, even Instagram, which the app otherwise publishes to.
 */
const NOW = new Date('2026-12-14T12:00:00.000Z');
const HOUR = 60 * 60_000;
const ids = { ws: '', brand: '' };
let alice: ContentClient;
let instagram: MockProvider;
let counter = 0;
let instagramAccountId = '';
let linkedinAccountId = '';

function run<T>(call: (deps: EngineDeps) => T | Promise<T>, now: Date = NOW): Promise<T> {
  return withDb((db) =>
    call({
      db,
      providers: new Map([['instagram', instagram]]),
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => now,
    }),
  );
}

/** A post of the given format with one scheduled, due Instagram variant. */
function due(
  format: PostFormat | null,
  values: Partial<typeof schema.publicationVariants.$inferInsert> = {},
  accountId = instagramAccountId,
): Promise<{ postId: string; variantId: string }> {
  counter += 1;
  return withDb((db) => {
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId: ids.ws, brandId: ids.brand, title: `Post ${counter}`, format })
      .returning({ id: schema.posts.id })
      .get().id;
    const variantId = db
      .insert(schema.publicationVariants)
      .values({
        workspaceId: ids.ws,
        postId,
        socialAccountId: accountId,
        caption: 'Caption',
        status: 'scheduled',
        scheduledAt: new Date(NOW.getTime() - HOUR),
        ...values,
      })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
    return { postId, variantId };
  });
}

async function read(variantId: string): Promise<PublicationVariant> {
  const row = await withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );
  if (row === undefined) throw new Error('Variant not found');
  return row;
}

beforeAll(async () => {
  const org = await createOrganisation('Format org');
  const user = await createUser('format_alice', { organisationId: org, role: 'owner' });
  ids.ws = await createWorkspace(org, 'format ws');
  ids.brand = await createBrand(ids.ws, 'Format brand');
  alice = new ContentClient().as(user.id);
  const account = (platform: string, handle: string) =>
    alice
      .post(`/api/v1/brands/${ids.brand}/accounts`, { platform, handle })
      .then((response) => response.body.account.id as string);
  instagramAccountId = await account('instagram', 'format_ig');
  linkedinAccountId = await account('linkedin', 'format-li');
});

beforeEach(async () => {
  instagram = createMockProvider('instagram');
  await withDb((db) => {
    db.update(schema.publicationVariants)
      .set({ status: 'cancelled' })
      .where(eq(schema.publicationVariants.workspaceId, ids.ws))
      .run();
  });
});

describe('the one predicate', () => {
  it('turns an automatic account into a manual one for a video, or a carousel with nothing to send', () => {
    expect(variantPublishMode('automatic', 'carousel', 'instagram', 0)).toBe('manual');
    expect(variantPublishMode('automatic', 'carousel', 'instagram', 1)).toBe('manual');
    expect(variantPublishMode('automatic', 'video', 'instagram', 0)).toBe('manual');
    expect(variantPublishMode('automatic', 'card', 'instagram', 1)).toBe('automatic');
    expect(variantPublishMode('automatic', 'text', 'instagram', 0)).toBe('automatic');
    expect(variantPublishMode('automatic', null, 'instagram', 0)).toBe('automatic');
    expect(variantPublishMode('manual', 'text', 'instagram', 0)).toBe('manual');
  });

  it('does not ask for an image or its shape when the post is by hand', () => {
    expect(schedulingProblems('instagram', { caption: 'x' }, [])).toEqual([
      `${PLATFORM_RULES.instagram.label} posts need an image.`,
    ]);
    expect(schedulingProblems('instagram', { caption: 'x' }, [], 'card')).toHaveLength(1);
    expect(schedulingProblems('instagram', { caption: 'x' }, [], 'carousel')).toEqual([]);
    expect(schedulingProblems('instagram', { caption: 'x' }, [], 'video')).toEqual([]);
    expect(
      schedulingProblems('instagram', { caption: 'x'.repeat(2300) }, [], 'video'),
    ).toHaveLength(1);
  });
});

describe('the engine', () => {
  it('does not publish a due carousel to Instagram, and marks it ready to post', async () => {
    const carousel = await due('carousel');
    const video = await due('video');
    expect(await run((deps) => findDueVariantIds(deps.db, NOW))).toEqual([]);
    const result = await run((deps) => runTick(deps));
    expect(result.ready).toBe(2);
    expect(result.results).toEqual([]);
    expect(instagram.callCount(carousel.variantId)).toBe(0);
    expect(instagram.callCount(video.variantId)).toBe(0);
    expect((await read(carousel.variantId)).status).toBe('ready_to_post');
    expect((await read(video.variantId)).status).toBe('ready_to_post');
  });

  it('still publishes a text or card post to Instagram', async () => {
    const text = await due('text');
    const card = await due('card');
    const unset = await due(null);
    const ids_ = await run((deps) => findDueVariantIds(deps.db, NOW));
    expect(new Set(ids_)).toEqual(new Set([text.variantId, card.variantId, unset.variantId]));
    const result = await run((deps) => runTick(deps));
    expect(result.ready).toBe(0);
    expect(instagram.callCount(text.variantId)).toBe(1);
    expect((await read(text.variantId)).status).toBe('published');
  });

  it('cannot claim a by-hand variant, and never counts it as missed, however late', async () => {
    const late = await due('carousel', { scheduledAt: new Date(NOW.getTime() - 48 * HOUR) });
    expect(await run((deps) => publishVariant(deps, late.variantId))).toEqual({ kind: 'skipped' });
    expect(await run((deps) => failMissedVariants(deps))).toBe(0);
    expect((await read(late.variantId)).status).toBe('scheduled');
    await run((deps) => runTick(deps));
    const after = await read(late.variantId);
    expect(after.status).toBe('ready_to_post');
    expect(after.failureKind).toBeNull();
  });
});

describe('the API', () => {
  const body = (format: PostFormat | null, scheduledAt: string | null, extra = {}) => ({
    brandId: ids.brand,
    title: 'Format post',
    mediaAssetId: null,
    format,
    variants: [{ socialAccountId: instagramAccountId, caption: 'Caption', scheduledAt }],
    ...extra,
  });

  it('says a carousel or video post is by hand on every account', async () => {
    const response = await alice.post(
      `/api/v1/workspaces/${ids.ws}/posts`,
      body('carousel', '2099-05-01T09:00:00.000Z'),
    );
    expect(response.status).toBe(201);
    const post = response.body.post as PostDto;
    expect(post.variants[0]?.publishMode).toBe('manual');
    expect(post.variants[0]?.status).toBe('scheduled');
    const text = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, body('text', null));
    expect((text.body.post as PostDto).variants[0]?.publishMode).toBe('automatic');
  });

  it('lets Instagram be scheduled without an image for a carousel but not for a text post', async () => {
    const text = await alice.post(
      `/api/v1/workspaces/${ids.ws}/posts`,
      body('text', '2099-05-01T09:00:00.000Z'),
    );
    expect(text.status).toBe(422);
    expect(JSON.stringify(text.body)).toContain('need an image');
    for (const format of ['carousel', 'video'] as const) {
      const ok = await alice.post(
        `/api/v1/workspaces/${ids.ws}/posts`,
        body(format, '2099-05-01T09:00:00.000Z'),
      );
      expect(ok.status).toBe(201);
    }
  });

  it('changes how an account is posted when the format changes', async () => {
    const created = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, body('text', null));
    const postId = (created.body.post as PostDto).id;
    const changed = await alice.put(`/api/v1/posts/${postId}`, body('video', null));
    expect((changed.body.post as PostDto).variants[0]?.publishMode).toBe('manual');
    const back = await alice.put(`/api/v1/posts/${postId}`, body('card', null));
    expect((back.body.post as PostDto).variants[0]?.publishMode).toBe('automatic');
  });

  it('makes "Save and post now" ready to post by hand for a carousel, and publishes a text post', async () => {
    const carousel = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, body('carousel', null));
    const carouselPost = carousel.body.post as PostDto;
    const response = await alice.post(`/api/v1/posts/${carouselPost.id}/publish-now`, {});
    expect(response.status).toBe(200);
    const results = (response.body as PublishPostNowResponse).results;
    expect(results).toHaveLength(1);
    expect(results[0]?.outcome).toBe('ready_to_post');
    const variant = (response.body as PublishPostNowResponse).post.variants[0];
    expect(variant?.status).toBe('ready_to_post');

    // A text post for Instagram needs an image, so it is skipped with that reason, not started.
    const text = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, body('text', null));
    const textResponse = await alice.post(
      `/api/v1/posts/${(text.body.post as PostDto).id}/publish-now`,
      {},
    );
    const textResults = (textResponse.body as PublishPostNowResponse).results;
    expect(textResults[0]?.outcome).toBe('skipped');
  });

  it('lists a carousel for Instagram on the ready list and lets it be ticked off and undone', async () => {
    const { variantId, postId } = await due('carousel', {}, instagramAccountId);
    await run((deps) => runTick(deps));
    const ready = await alice.get('/api/v1/ready-to-post');
    const item = (ready.body as ReadyToPostDto).items.find(
      (entry) => entry.variantId === variantId,
    );
    expect(item).toMatchObject({ platform: 'instagram', postFormat: 'carousel', postId });

    const posted = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {
      postUrl: 'https://www.instagram.com/p/abc',
    });
    expect(posted.status).toBe(200);
    expect((await read(variantId)).status).toBe('published');
    const undone = await alice.post(`/api/v1/variants/${variantId}/undo-posted`, {});
    expect(undone.status).toBe(200);
    expect((await read(variantId)).status).toBe('ready_to_post');
  });

  it('still refuses to mark an Instagram text post as posted by hand', async () => {
    const { variantId } = await due('text', { status: 'ready_to_post' });
    const refused = await alice.post(`/api/v1/variants/${variantId}/mark-posted`, {});
    expect(refused.status).toBe(409);
  });

  it('schedules a single account of a carousel for now, and it becomes ready, not published', async () => {
    const created = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, body('carousel', null));
    const variantId = (created.body.post as PostDto).variants[0]?.id ?? '';
    const response = await alice.post(`/api/v1/variants/${variantId}/publish-now`, {});
    expect(response.status).toBe(202);
    await run((deps) => runTick(deps), new Date(Date.now() + 60_000));
    expect(instagram.callCount(variantId)).toBe(0);
    expect((await read(variantId)).status).toBe('ready_to_post');
  });

  it('treats an account that is by hand anyway as before, for any format', async () => {
    const { variantId } = await due('text', {}, linkedinAccountId);
    await run((deps) => runTick(deps));
    expect((await read(variantId)).status).toBe('ready_to_post');
  });
});
