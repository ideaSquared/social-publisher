import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  PostDto,
  PublishPostNowResponse,
  ReadyToPostDto,
  SocialAccountDto,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { PublicationVariant } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import {
  MISSED_AFTER_MS,
  failMissedVariants,
  findDueVariantIds,
  markManualVariantsReady,
  publishVariant,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createFacebookProvider } from '../src/publishing/facebook-provider.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import { ContentClient } from './content-helpers.js';
import { FakeMeta } from './fake-meta.js';
import {
  attachMedia,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';

/**
 * A Facebook account publishes automatically while it is linked to a Page, and is posted by
 * hand while it is not. Instagram is always automatic. The engine, the Save and post now
 * endpoint and the lists all follow the account, not the platform.
 */
const NOW = new Date('2026-12-14T12:00:00.000Z');
const HOUR = 60 * 60_000;
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);
const SECRET = 'facebook-mode-secret-not-real';

let organisationId = '';
let workspaceId = '';
let brandId = '';
let connectionId = '';
let alice: ContentClient;
let facebookMock: MockProvider;
let instagramMock: MockProvider;
let counter = 0;

function run<T>(
  call: (deps: EngineDeps) => T | Promise<T>,
  overrides: Partial<EngineDeps> = {},
  now: Date = NOW,
): Promise<T> {
  return withDb((db) =>
    call({
      db,
      providers: new Map([
        ['instagram', instagramMock],
        ['facebook', facebookMock],
      ]),
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => now,
      ...overrides,
    }),
  );
}

interface Options {
  readonly platform?: 'facebook' | 'instagram';
  readonly linked?: boolean;
  readonly accountStatus?: 'connected' | 'needs_attention' | 'not_connected';
  readonly values?: Partial<typeof schema.publicationVariants.$inferInsert>;
  readonly withImage?: boolean;
}

/** An account and a post with one variant. Due an hour ago and scheduled unless told otherwise. */
function make(
  options: Options = {},
): Promise<{ variantId: string; accountId: string; postId: string }> {
  counter += 1;
  const { platform = 'facebook', linked = true } = options;
  return withDb((db) => {
    const linkValues =
      linked && platform === 'facebook'
        ? { platformAccountId: `77${counter}`, metaConnectionId: connectionId }
        : {};
    const accountId = db
      .insert(schema.socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform,
        handle: platform === 'facebook' ? `Mode Page ${counter}` : `mode_${counter}`,
        connectionStatus: options.accountStatus ?? (linked ? 'connected' : 'not_connected'),
        ...linkValues,
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
    const mediaAssetId =
      options.withImage === true
        ? db
            .insert(schema.mediaAssets)
            .values({
              workspaceId,
              filename: 'a.jpg',
              storageKey: `${workspaceId}/mode-${counter}.jpg`,
              mimeType: 'image/jpeg',
              fileSize: 10,
              width: 1080,
              height: 1350,
            })
            .returning({ id: schema.mediaAssets.id })
            .get().id
        : null;
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId, title: `Mode ${counter}` })
      .returning({ id: schema.posts.id })
      .get().id;
    if (mediaAssetId !== null) attachMedia(db, postId, [mediaAssetId]);
    const variantId = db
      .insert(schema.publicationVariants)
      .values({
        workspaceId,
        postId,
        socialAccountId: accountId,
        caption: 'Caption',
        status: 'scheduled',
        scheduledAt: at(-HOUR),
        ...options.values,
      })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
    return { variantId, accountId, postId };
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
  organisationId = await createOrganisation('Mode Org');
  const owner = await createUser('mode_alice', { organisationId, role: 'owner' });
  workspaceId = await createWorkspace(organisationId, 'Mode Workspace');
  brandId = await createBrand(workspaceId, 'Mode Brand');
  connectionId = crypto.randomUUID();
  const ciphertext = await encryptToken('MODE-LOGIN-TOKEN', SECRET, connectionId);
  await withDb((db) =>
    db
      .insert(schema.metaConnections)
      .values({
        id: connectionId,
        organisationId,
        tokenCiphertext: ciphertext,
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      })
      .run(),
  );
  alice = new ContentClient().as(owner.id);
});

beforeEach(async () => {
  facebookMock = createMockProvider('facebook');
  instagramMock = createMockProvider('instagram');
  await withDb((db) => {
    db.update(schema.publicationVariants).set({ status: 'cancelled' }).run();
  });
});

describe('the engine decides per account', () => {
  it('hands a linked Facebook account to the provider and leaves an unlinked one for a person', async () => {
    const linked = await make({ linked: true });
    const unlinked = await make({ linked: false });
    const instagram = await make({ platform: 'instagram' });

    expect(await run((deps) => findDueVariantIds(deps.db, NOW))).toEqual(
      expect.arrayContaining([linked.variantId, instagram.variantId]),
    );
    expect(await run((deps) => findDueVariantIds(deps.db, NOW))).not.toContain(unlinked.variantId);

    const tick = await run((deps) => runTick(deps));
    expect(tick.ready).toBe(1);
    expect((await read(linked.variantId)).status).toBe('published');
    expect(facebookMock.published.map((post) => post.variantId)).toEqual([linked.variantId]);
    expect(instagramMock.published.map((post) => post.variantId)).toEqual([instagram.variantId]);
    expect(await read(unlinked.variantId)).toMatchObject({ status: 'ready_to_post' });
    expect(facebookMock.callCount(unlinked.variantId)).toBe(0);
  });

  it('never claims a variant of an unlinked account, and leaves it ready at any age', async () => {
    const unlinked = await make({ linked: false });
    expect(await run((deps) => publishVariant(deps, unlinked.variantId))).toEqual({
      kind: 'skipped',
    });
    expect((await read(unlinked.variantId)).attemptCount).toBe(0);

    const old = await make({ linked: false, values: { scheduledAt: at(-MISSED_AFTER_MS - HOUR) } });
    expect(await run((deps) => failMissedVariants(deps))).toBe(0);
    expect(await run((deps) => markManualVariantsReady(deps))).toBe(2);
    expect((await read(old.variantId)).status).toBe('ready_to_post');
  });

  it('fails a linked Facebook variant that was missed, as it does for Instagram', async () => {
    const linked = await make({
      linked: true,
      values: { scheduledAt: at(-MISSED_AFTER_MS - HOUR) },
    });
    expect(await run((deps) => failMissedVariants(deps))).toBe(1);
    expect(await read(linked.variantId)).toMatchObject({ status: 'failed', failureKind: 'missed' });
  });

  it('follows the link when it changes', async () => {
    const account = await make({ linked: false });
    await withDb((db) =>
      db
        .update(schema.socialAccounts)
        .set({ platformAccountId: '5555', metaConnectionId: connectionId })
        .where(eq(schema.socialAccounts.id, account.accountId))
        .run(),
    );
    await run((deps) => runTick(deps));
    expect((await read(account.variantId)).status).toBe('published');
  });

  /** The real Facebook provider on the engine's own database, with a fake Meta nobody should call. */
  function realProvider(deps: EngineDeps, meta: FakeMeta) {
    return createFacebookProvider({
      db: deps.db,
      appSecret: SECRET,
      graph: createGraphClient({ fetch: meta.fetch }),
      logger: silentLogger,
      now: () => NOW,
    });
  }

  it('fails a linked account that needs reconnecting as not connected, never as by hand', async () => {
    const meta = new FakeMeta();
    const { variantId } = await make({ linked: true, accountStatus: 'needs_attention' });
    const tick = await run((deps) =>
      runTick({ ...deps, providers: new Map([['facebook', realProvider(deps, meta)]]) }),
    );
    expect(tick.results).toContainEqual({ kind: 'failed', failureKind: 'not_connected' });
    expect(await read(variantId)).toMatchObject({ status: 'failed', failureKind: 'not_connected' });
    expect(meta.calls).toHaveLength(0);
  });

  it('does the same when the login was disconnected', async () => {
    const meta = new FakeMeta();
    const { variantId } = await make({ linked: true, accountStatus: 'not_connected' });
    await run((deps) =>
      runTick({ ...deps, providers: new Map([['facebook', realProvider(deps, meta)]]) }),
    );
    expect(await read(variantId)).toMatchObject({ status: 'failed', failureKind: 'not_connected' });
    expect(meta.calls).toHaveLength(0);
  });
});

describe('mock mode', () => {
  it('publishes a linked Facebook account through the stand-in platform, and leaves an unlinked one', async () => {
    const past = { scheduledAt: new Date(Date.now() - 1000) };
    const linked = await make({ linked: true, values: past });
    const unlinked = await make({ linked: false, values: past });
    await inApp((app) => app.scheduler.wake());
    expect(await read(linked.variantId)).toMatchObject({ status: 'published' });
    expect((await read(linked.variantId)).externalPostId).toMatch(/^mock_/);
    expect((await read(unlinked.variantId)).status).toBe('ready_to_post');
  });
});

describe('Save and post now', () => {
  it('schedules a linked Facebook account for the scheduler and makes an unlinked one ready at once', async () => {
    const linked = await make({ linked: true, values: { status: 'draft', scheduledAt: null } });
    const unlinked = await make({ linked: false, values: { status: 'draft', scheduledAt: null } });
    // Put both on one post.
    await withDb((db) =>
      db
        .update(schema.publicationVariants)
        .set({ postId: linked.postId })
        .where(eq(schema.publicationVariants.id, unlinked.variantId))
        .run(),
    );
    const response = await alice.post(`/api/v1/posts/${linked.postId}/publish-now`, {});
    expect(response.status).toBe(200);
    const body = response.body as PublishPostNowResponse;
    expect(
      body.results.map((result) => [result.variantId, result.platform, result.outcome]).sort(),
    ).toEqual(
      [
        [linked.variantId, 'facebook', 'publishing'],
        [unlinked.variantId, 'facebook', 'ready_to_post'],
      ].sort(),
    );
    expect((await read(linked.variantId)).status).toBe('scheduled');
    expect((await read(unlinked.variantId)).status).toBe('ready_to_post');
  });
});

describe('what the API and web app are told', () => {
  it('gives each account and variant its own publish mode', async () => {
    const linked = await make({ linked: true });
    const unlinked = await make({ linked: false });
    const instagram = await make({ platform: 'instagram' });
    const accounts = (
      (await alice.get(`/api/v1/workspaces/${workspaceId}/accounts`)).body as {
        accounts: SocialAccountDto[];
      }
    ).accounts;
    const mode = (id: string) => accounts.find((account) => account.id === id)?.publishMode;
    expect([mode(linked.accountId), mode(unlinked.accountId), mode(instagram.accountId)]).toEqual([
      'automatic',
      'manual',
      'automatic',
    ]);
    const post = async (postId: string) =>
      ((await alice.get(`/api/v1/posts/${postId}`)).body as { post: PostDto }).post;
    expect((await post(linked.postId)).variants[0]?.publishMode).toBe('automatic');
    expect((await post(unlinked.postId)).variants[0]?.publishMode).toBe('manual');
  });

  it('lists a coming Facebook post only while its account is unlinked', async () => {
    const tomorrow = new Date(Date.now() + 24 * HOUR);
    const linked = await make({ linked: true, values: { scheduledAt: tomorrow } });
    const unlinked = await make({ linked: false, values: { scheduledAt: tomorrow } });
    const list = (await alice.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    const listed = list.items.map((entry) => entry.variantId);
    expect(listed).toContain(unlinked.variantId);
    expect(listed).not.toContain(linked.variantId);
  });

  it('lists a ready Facebook item and lets it be ticked off, even if the account was linked since', async () => {
    const item = await make({ linked: false, values: { status: 'ready_to_post' } });
    const list = (await alice.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    expect(list.items.map((entry) => entry.variantId)).toContain(item.variantId);
    await withDb((db) =>
      db
        .update(schema.socialAccounts)
        .set({ platformAccountId: '1234', metaConnectionId: connectionId })
        .where(eq(schema.socialAccounts.id, item.accountId))
        .run(),
    );
    const done = await alice.post(`/api/v1/variants/${item.variantId}/mark-posted`, {
      postUrl: 'https://www.facebook.com/somepage/posts/1',
    });
    expect(done.status).toBe(200);
    expect(await read(item.variantId)).toMatchObject({ status: 'published', externalPostId: null });
    expect((await alice.post(`/api/v1/variants/${item.variantId}/undo-posted`, {})).status).toBe(
      200,
    );
  });

  it('does not let a post the app published itself be undone as if posted by hand', async () => {
    const item = await make({
      linked: true,
      values: { status: 'published', publishedAt: NOW, externalPostId: '77_1' },
    });
    const refused = await alice.post(`/api/v1/variants/${item.variantId}/undo-posted`, {});
    expect(refused.status).toBe(409);
    expect((await read(item.variantId)).status).toBe('published');
  });

  it('still refuses to mark an Instagram post as posted by hand', async () => {
    const item = await make({ platform: 'instagram', values: { status: 'ready_to_post' } });
    expect((await alice.post(`/api/v1/variants/${item.variantId}/mark-posted`, {})).status).toBe(
      409,
    );
  });
});
