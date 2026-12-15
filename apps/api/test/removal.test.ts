import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { INSTAGRAM_DELETE_PERMISSION_MESSAGE } from '@sp/contracts';
import type { Platform, VariantStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import { createFacebookProvider } from '../src/publishing/facebook-provider.js';
import { createInstagramProvider } from '../src/publishing/instagram-provider.js';
import { createDiscordClient } from '../src/discord/client.js';
import { encryptWebhook } from '../src/discord/webhook-crypto.js';
import { createDiscordProvider } from '../src/publishing/discord-provider.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import type { ProviderRegistry } from '../src/publishing/provider.js';
import { ContentClient, scheduleSpy } from './content-helpers.js';
import { FakeDiscord, WEBHOOK_ID, WEBHOOK_TOKEN, WEBHOOK_URL } from './fake-discord.js';
import { FakeMeta, graphError } from './fake-meta.js';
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
 * Deleting published posts: one account at a time, and the whole post.
 *
 *   Org A: alice (owner), bob (editor in A1, who cannot manage); workspace A1, brand "one"
 *   Org B: dave (owner)
 */
const SECRET = 'removal-secret-not-real';
const LOGIN_TOKEN = 'REMOVAL-LOGIN-TOKEN-VALUE';
const PAGE_TOKEN = 'REMOVAL-PAGE-TOKEN-VALUE';
const GONE = { subcode: 33 };

const ids = { org: '', a1: '', one: '' };
let alice: ContentClient;
let bob: ContentClient;
let dave: ContentClient;
let meta: FakeMeta;
let discord: FakeDiscord;
let mock: MockProvider;
let counter = 0;

function realProviders(db: Database): ProviderRegistry {
  const graph = createGraphClient({ fetch: meta.fetch });
  const options = { db, appSecret: SECRET, graph, logger: silentLogger };
  return new Map([
    ['facebook', createFacebookProvider({ ...options, sleep: () => Promise.resolve() })],
    ['instagram', createInstagramProvider(options)],
    [
      'discord',
      createDiscordProvider({
        db,
        secret: SECRET,
        client: createDiscordClient({ fetch: discord.fetch }),
        logger: silentLogger,
      }),
    ],
  ]);
}

function useReal(): void {
  for (const client of [alice, bob, dave]) client.providers = realProviders;
}
function useMock(): void {
  for (const client of [alice, bob, dave]) {
    client.providers = () =>
      new Map([
        ['facebook', mock],
        ['instagram', mock],
        ['discord', mock],
      ]);
  }
}

async function connection(): Promise<string> {
  const id = crypto.randomUUID();
  const ciphertext = await encryptToken(LOGIN_TOKEN, SECRET, id);
  await withDb((db) => {
    db.insert(schema.metaConnections)
      .values({
        id,
        organisationId: ids.org,
        tokenCiphertext: ciphertext,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .run();
  });
  return id;
}

interface Made {
  readonly pageId: string;
  readonly postId: string;
  readonly variantId: string;
  readonly accountId: string;
  readonly externalPostId: string;
}

/** A post with one variant. Linked accounts are published to by the app; others by hand. */
async function made(
  platform: Platform,
  status: VariantStatus = 'published',
  options: { linked?: boolean; postId?: string; externalPostId?: string | null } = {},
): Promise<Made> {
  counter += 1;
  const pageId = String(5_550_000 + counter);
  const linked = options.linked ?? (platform === 'facebook' || platform === 'instagram');
  const viaWebhook = platform === 'discord';
  const connectionId = linked && !viaWebhook ? await connection() : null;
  const accountUuid = crypto.randomUUID();
  const webhook =
    linked && viaWebhook ? await encryptWebhook(WEBHOOK_URL, SECRET, accountUuid) : null;
  const externalPostId =
    options.externalPostId === undefined
      ? platform === 'x'
        ? null
        : platform === 'facebook'
          ? `${pageId}_9990001`
          : platform === 'discord'
            ? `${WEBHOOK_ID}:44444444444${counter}`
            : `ig_${counter}`
      : options.externalPostId;
  return withDb((db) => {
    const accountId = db
      .insert(schema.socialAccounts)
      .values({
        id: accountUuid,
        workspaceId: ids.a1,
        brandId: ids.one,
        platform,
        handle: `removal_${counter}`,
        ...(webhook === null
          ? {}
          : {
              discordWebhookCiphertext: webhook,
              discordChannelId: '222222222222222222',
              discordGuildId: '333333333333333333',
              connectionStatus: 'connected' as const,
            }),
        ...(connectionId === null
          ? {}
          : {
              metaConnectionId: connectionId,
              platformAccountId: pageId,
              connectionStatus: 'connected' as const,
            }),
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
    const postId =
      options.postId ??
      db
        .insert(schema.posts)
        .values({ workspaceId: ids.a1, brandId: ids.one, title: `Removal ${counter}` })
        .returning({ id: schema.posts.id })
        .get().id;
    const variantId = db
      .insert(schema.publicationVariants)
      .values({
        workspaceId: ids.a1,
        postId,
        socialAccountId: accountId,
        caption: 'Caption',
        status,
        scheduledAt: new Date('2026-12-01T10:00:00Z'),
        publishedAt: status === 'published' ? new Date('2026-12-01T10:00:00Z') : null,
        externalPostId: status === 'published' ? externalPostId : null,
      })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
    return { pageId, postId, variantId, accountId, externalPostId: externalPostId ?? '' };
  });
}

const read = (variantId: string) =>
  withDb((db) => {
    const row = db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get();
    if (row === undefined) throw new Error('Variant not found');
    return row;
  });

const postExists = (postId: string) =>
  withDb(
    (db) => db.select().from(schema.posts).where(eq(schema.posts.id, postId)).get() !== undefined,
  );

const variantCount = (postId: string) =>
  withDb(
    (db) =>
      db
        .select()
        .from(schema.publicationVariants)
        .where(eq(schema.publicationVariants.postId, postId))
        .all().length,
  );

/** Meta answers for a Facebook Page: its own token, and the post's state. */
function facebookMeta(page: Made): void {
  meta.on('GET', page.pageId, { body: { id: page.pageId, access_token: PAGE_TOKEN } });
}

beforeAll(async () => {
  ids.org = await createOrganisation('Removal a');
  const orgB = await createOrganisation('Removal b');
  const aliceUser = await createUser('removal_alice', { organisationId: ids.org, role: 'owner' });
  const bobUser = await createUser('removal_bob', { organisationId: ids.org, role: 'member' });
  const daveUser = await createUser('removal_dave', { organisationId: orgB, role: 'owner' });
  ids.a1 = await createWorkspace(ids.org, 'removal a1');
  ids.one = await createBrand(ids.a1, 'Removal one');
  await addWorkspaceMember(ids.a1, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  dave = new ContentClient().as(daveUser.id);
});

beforeEach(() => {
  meta = new FakeMeta();
  discord = new FakeDiscord();
  mock = createMockProvider('facebook');
  useReal();
  scheduleSpy.reset();
});

const del = (variantId: string) => alice.post(`/api/v1/variants/${variantId}/delete-from-platform`);
const check = (variantId: string) => alice.post(`/api/v1/variants/${variantId}/check`);
const mark = (variantId: string) => alice.post(`/api/v1/variants/${variantId}/mark-deleted`);

describe('deleting a published post from Facebook', () => {
  it('deletes it with the Page token and records the time', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('DELETE', fb.externalPostId, { body: { success: true } });

    const response = await del(variantId);
    expect(response.status).toBe(200);
    expect(response.body.outcome).toBe('removed');
    const variant = response.body.post.variants[0];
    expect(variant).toMatchObject({ status: 'deleted', removal: 'api' });
    expect(variant.deletedAt).not.toBeNull();
    expect(variant.publishedAt).not.toBeNull();

    const call = meta.callsTo('DELETE', fb.externalPostId)[0];
    expect(call?.params.get('access_token')).toBe(PAGE_TOKEN);
    expect(JSON.stringify(response.body)).not.toContain(PAGE_TOKEN);
    expect(JSON.stringify(response.body)).not.toContain(LOGIN_TOKEN);
  });

  it('counts a post Facebook no longer has as deleted, and is safe to repeat', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('DELETE', fb.externalPostId, graphError(100, 'Unsupported delete request.', GONE));

    const first = await del(variantId);
    expect(first.body.outcome).toBe('already_gone');
    expect((await read(variantId)).status).toBe('deleted');

    const calls = meta.calls.length;
    const second = await del(variantId);
    expect(second.status).toBe(200);
    expect(second.body.outcome).toBe('already_gone');
    expect(meta.calls.length).toBe(calls);
  });

  it('leaves it published and says why when the connection is no longer accepted', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('DELETE', fb.externalPostId, graphError(190, 'Error validating access token.'));
    const response = await del(variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('Connect it again');
    expect((await read(variantId)).status).toBe('published');
    const connections = await withDb((db) => db.select().from(schema.metaConnections).all());
    expect(connections.some((item) => item.status === 'needs_attention')).toBe(true);
  });

  it('leaves it published when the app lacks the permission', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId, accountId } = fb;
    meta.on(
      'DELETE',
      fb.externalPostId,
      graphError(200, '(#200) Requires pages_manage_posts permission.'),
    );
    const response = await del(variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('permission');
    expect((await read(variantId)).status).toBe('published');
    const account = await withDb((db) =>
      db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, accountId)).get(),
    );
    expect(account?.connectionStatus).toBe('needs_attention');
  });

  it('leaves it published when Meta limits requests or has a temporary problem', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('DELETE', fb.externalPostId, graphError(4, 'Application request limit reached.'));
    const limited = await del(variantId);
    expect(limited.status).toBe(409);
    expect(limited.body.error.message).toContain('limiting requests');
    meta.on(
      'DELETE',
      fb.externalPostId,
      graphError(2, 'Service temporarily unavailable.', { status: 500 }),
    );
    const temporary = await del(variantId);
    expect(temporary.body.error.message).toContain('temporary problem');
    expect((await read(variantId)).status).toBe('published');
  });

  it('refuses when Meta refuses the request itself', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('DELETE', fb.externalPostId, graphError(100, 'Invalid parameter.'));
    const response = await del(variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('refused to delete');
    expect((await read(variantId)).status).toBe('published');
  });

  it('asks before giving up when there was no answer', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('DELETE', fb.externalPostId, { throws: 'timeout' });

    meta.on('GET', fb.externalPostId, graphError(100, 'Unsupported get request.', GONE));
    expect((await del(variantId)).body.outcome).toBe('removed');
    expect((await read(variantId)).status).toBe('deleted');

    const still = await made('facebook');
    facebookMeta(still);
    meta.on('DELETE', still.externalPostId, { throws: 'timeout' });
    meta.on('GET', still.externalPostId, { body: { id: still.externalPostId } });
    const response = await del(still.variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('Contact with Facebook was lost');
    expect((await read(still.variantId)).status).toBe('published');
  });

  it('refuses when the account is not connected', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    await withDb((db) => {
      db.update(schema.socialAccounts).set({ connectionStatus: 'not_connected' }).run();
    });
    const response = await del(variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('not connected');
    expect(meta.callsTo('DELETE', fb.externalPostId)).toHaveLength(0);
  });

  it('does not delete what is not published, or what the app cannot delete', async () => {
    const draft = await made('facebook', 'draft');
    expect((await del(draft.variantId)).status).toBe(409);

    // Instagram is tried, and Meta says the app has no permission to delete: the person does it.
    const instagram = await made('instagram');
    meta.on(
      'DELETE',
      instagram.externalPostId,
      graphError(10, 'Application does not have permission for this action'),
    );
    const refused = await del(instagram.variantId);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain(INSTAGRAM_DELETE_PERMISSION_MESSAGE);
    expect(refused.body.error.message).toContain('then use Mark as deleted');
    expect((await read(instagram.variantId)).status).toBe('published');

    const byHand = await made('x');
    expect((await del(byHand.variantId)).status).toBe(409);

    const unlinked = await made('facebook', 'published', {
      linked: false,
      externalPostId: null,
    });
    expect((await del(unlinked.variantId)).status).toBe(409);
    expect(meta.calls.every((call) => call.path === instagram.externalPostId)).toBe(true);
  });
});

describe('checking whether a post is still there', () => {
  it('reports Facebook and Instagram posts that exist, are gone, or cannot be checked', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const facebook = fb;
    meta.on('GET', fb.externalPostId, { body: { id: fb.externalPostId } });
    expect((await check(facebook.variantId)).body).toMatchObject({
      presence: 'exists',
      message: null,
    });
    expect(meta.callsTo('GET', fb.externalPostId)[0]?.params.get('fields')).toBe('id');
    expect(meta.callsTo('GET', fb.externalPostId)[0]?.params.get('access_token')).toBe(PAGE_TOKEN);

    meta.on('GET', fb.externalPostId, graphError(100, 'Unsupported get request.', GONE));
    expect((await check(facebook.variantId)).body.presence).toBe('gone');
    // Checking changes nothing.
    expect((await read(facebook.variantId)).status).toBe('published');

    meta.on('GET', fb.externalPostId, { throws: 'network' });
    const unknown = await check(facebook.variantId);
    expect(unknown.body.presence).toBe('unknown');
    expect(unknown.body.message).toEqual(expect.any(String));

    const instagram = await made('instagram');
    meta.on('GET', instagram.externalPostId, { body: { id: instagram.externalPostId } });
    expect((await check(instagram.variantId)).body.presence).toBe('exists');
    meta.on('GET', instagram.externalPostId, graphError(100, 'Unsupported get request.', GONE));
    expect((await check(instagram.variantId)).body.presence).toBe('gone');
    meta.on('GET', instagram.externalPostId, graphError(4, 'Too many calls.'));
    expect((await check(instagram.variantId)).body.presence).toBe('unknown');
  });

  it('reads error 10 as gone when the Page itself can still be read', async () => {
    // What Facebook answered for a deleted post on a real Page: error 10, the missing-permission code.
    const fb = await made('facebook');
    facebookMeta(fb);
    meta.on(
      'GET',
      fb.externalPostId,
      graphError(10, 'Object does not exist, cannot be loaded due to missing permission.'),
    );
    expect((await check(fb.variantId)).body.presence).toBe('gone');
    const account = await withDb((db) =>
      db
        .select()
        .from(schema.socialAccounts)
        .where(eq(schema.socialAccounts.id, fb.accountId))
        .get(),
    );
    expect(account?.connectionStatus).toBe('connected');

    // When the Page cannot be read either, it is a real permission problem: not "gone".
    meta.on('GET', fb.pageId, graphError(10, 'Missing permission.'));
    expect((await check(fb.variantId)).body.presence).toBe('unknown');
  });

  it('does not treat other errors as the post being gone', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('GET', fb.externalPostId, graphError(100, 'Invalid parameter.'));
    expect((await check(variantId)).body.presence).toBe('unknown');
    meta.on('GET', fb.externalPostId, graphError(190, 'Token expired.'));
    expect((await check(variantId)).body.presence).toBe('unknown');
  });

  it('is refused for posts the app cannot see, and for what is not published', async () => {
    expect((await check((await made('x')).variantId)).status).toBe(409);
    expect((await check((await made('facebook', 'draft')).variantId)).status).toBe(409);
    expect(meta.calls).toHaveLength(0);
  });
});

describe('marking a post as deleted', () => {
  it('refuses while Instagram still has the post', async () => {
    const { variantId, externalPostId } = await made('instagram');
    meta.on('GET', externalPostId, { body: { id: externalPostId } });
    const response = await mark(variantId);
    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({
      code: 'still_on_platform',
      message: 'This post is still on Instagram. Delete it there first.',
    });
    expect((await read(variantId)).status).toBe('published');
  });

  it('marks it once Instagram says it is gone, and is safe to repeat', async () => {
    const { variantId, externalPostId } = await made('instagram');
    meta.on('GET', externalPostId, graphError(100, 'Unsupported get request.', GONE));
    const response = await mark(variantId);
    expect(response.status).toBe(200);
    expect(response.body.checked).toBe('gone');
    expect(response.body.post.variants[0]).toMatchObject({ status: 'deleted' });
    expect(response.body.post.variants[0].deletedAt).not.toBeNull();
    expect((await mark(variantId)).status).toBe(200);
  });

  it('takes the person at their word when Instagram cannot be asked', async () => {
    const { variantId, externalPostId } = await made('instagram');
    meta.on('GET', externalPostId, { throws: 'timeout' });
    const response = await mark(variantId);
    expect(response.status).toBe(200);
    expect(response.body.checked).toBe('unknown');
    expect((await read(variantId)).status).toBe('deleted');
  });

  it('also checks Facebook, where the app could have deleted it itself', async () => {
    const fb = await made('facebook');
    facebookMeta(fb);
    const { variantId } = fb;
    meta.on('GET', fb.externalPostId, { body: { id: fb.externalPostId } });
    expect((await mark(variantId)).status).toBe(409);
    meta.on('GET', fb.externalPostId, graphError(100, 'Unsupported get request.', GONE));
    expect((await mark(variantId)).body.checked).toBe('gone');
  });

  it('marks posts made by hand without asking any platform', async () => {
    const x = await made('x');
    const response = await mark(x.variantId);
    expect(response.status).toBe(200);
    expect(response.body.checked).toBe('not_checked');
    expect((await read(x.variantId)).status).toBe('deleted');

    // A Facebook account that is not linked to a Page is posted to by hand too.
    const facebook = await made('facebook', 'published', { linked: false, externalPostId: null });
    expect((await mark(facebook.variantId)).body.checked).toBe('not_checked');
    expect(meta.calls).toHaveLength(0);
  });

  it('works with the stand-in platform, which can be told the post is gone', async () => {
    useMock();
    const { variantId, externalPostId } = await made('instagram');
    expect((await mark(variantId)).status).toBe(409);
    mock.deleteExternally(externalPostId);
    expect((await mark(variantId)).body.checked).toBe('gone');
  });

  it('refuses what is not published', async () => {
    expect((await mark((await made('x', 'scheduled')).variantId)).status).toBe(409);
  });
});

describe('deleting a whole post', () => {
  beforeEach(useMock);

  it('deletes from Facebook and Instagram, and removes the post and its variants', async () => {
    const facebook = await made('facebook');
    const instagram = await made('instagram', 'published', { postId: facebook.postId });
    const x = await made('x', 'published', { postId: facebook.postId });
    await made('linkedin', 'draft', { postId: facebook.postId });
    mock.deleteExternally(instagram.externalPostId);

    const response = await alice.delete(`/api/v1/posts/${facebook.postId}`);
    expect(response.status).toBe(204);
    expect(mock.removeCalls(facebook.variantId)).toBe(1);
    expect(mock.removeCalls(instagram.variantId)).toBe(1);
    expect(mock.existsCalls(instagram.variantId)).toBe(0);
    expect(mock.removeCalls(x.variantId)).toBe(0);
    expect(mock.existsCalls(x.variantId)).toBe(0);
    expect(await postExists(facebook.postId)).toBe(false);
    expect(await variantCount(facebook.postId)).toBe(0);
    expect(scheduleSpy.calls).toBe(1);
    expect((await alice.get(`/api/v1/posts/${facebook.postId}`)).status).toBe(404);
  });

  it('refuses while Instagram will not let the app delete, and carries on once it is gone', async () => {
    const facebook = await made('facebook');
    const instagram = await made('instagram', 'published', { postId: facebook.postId });
    mock.scriptRemove(instagram.variantId, [
      { kind: 'permission_refused', message: INSTAGRAM_DELETE_PERMISSION_MESSAGE },
    ]);
    const response = await alice.delete(`/api/v1/posts/${facebook.postId}`);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain(INSTAGRAM_DELETE_PERMISSION_MESSAGE);
    expect(response.body.error.message).toContain('Delete it on Instagram yourself');
    expect((await read(instagram.variantId)).status).toBe('published');
    expect(await postExists(facebook.postId)).toBe(true);

    // Once it is deleted there, the same request goes through.
    mock.deleteExternally(instagram.externalPostId);
    expect((await alice.delete(`/api/v1/posts/${facebook.postId}`)).status).toBe(204);
  });

  it('refuses when Facebook cannot delete, keeps what was deleted, and carries on when repeated', async () => {
    const facebookOne = await made('facebook');
    const facebookTwo = await made('facebook', 'published', {
      postId: facebookOne.postId,
      externalPostId: '5550001_9990002',
    });
    mock.scriptRemove(facebookTwo.variantId, [
      { kind: 'retry', message: 'Facebook is limiting requests from this app.' },
    ]);
    const response = await alice.delete(`/api/v1/posts/${facebookOne.postId}`);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('limiting requests');
    expect(await postExists(facebookOne.postId)).toBe(true);
    expect((await read(facebookOne.variantId)).status).toBe('deleted');
    expect((await read(facebookTwo.variantId)).status).toBe('published');

    expect((await alice.delete(`/api/v1/posts/${facebookOne.postId}`)).status).toBe(204);
    expect(mock.removeCalls(facebookOne.variantId)).toBe(1);
    expect(await postExists(facebookOne.postId)).toBe(false);
  });

  it('accepts an Instagram post that cannot be checked', async () => {
    const instagram = await made('instagram');
    mock.scriptExists(instagram.variantId, [{ kind: 'unknown', message: 'Could not be asked.' }]);
    expect((await alice.delete(`/api/v1/posts/${instagram.postId}`)).status).toBe(204);
  });

  it('removes posts made by hand without asking any platform', async () => {
    const x = await made('x');
    const response = await alice.delete(`/api/v1/posts/${x.postId}`);
    expect(response.status).toBe(204);
    expect(mock.existsCalls(x.variantId) + mock.removeCalls(x.variantId)).toBe(0);
  });

  it('treats variants that are already deleted as done', async () => {
    const facebook = await made('facebook', 'deleted');
    await made('x', 'cancelled', { postId: facebook.postId });
    expect((await alice.delete(`/api/v1/posts/${facebook.postId}`)).status).toBe(204);
    expect(mock.removeCalls(facebook.variantId)).toBe(0);
  });

  it('deletes a post that was never published, without asking any platform', async () => {
    const draft = await made('facebook', 'scheduled');
    expect((await alice.delete(`/api/v1/posts/${draft.postId}`)).status).toBe(204);
    expect(mock.removeCalls(draft.variantId) + mock.existsCalls(draft.variantId)).toBe(0);
  });

  it('is never done while a variant is publishing', async () => {
    const publishing = await made('facebook', 'publishing');
    const published = await made('facebook', 'published', { postId: publishing.postId });
    for (const attempt of [
      () => alice.delete(`/api/v1/posts/${publishing.postId}`),
      () => del(publishing.variantId),
      () => mark(publishing.variantId),
    ]) {
      expect((await attempt()).status).toBe(409);
    }
    expect(mock.removeCalls(published.variantId)).toBe(0);
    expect((await read(published.variantId)).status).toBe('published');
    expect(await postExists(publishing.postId)).toBe(true);
  });

  it('keeps the image for the existing clean-up to remove', async () => {
    const media = await withDb((db) =>
      db
        .insert(schema.mediaAssets)
        .values({
          workspaceId: ids.a1,
          filename: 'a.jpg',
          storageKey: `${ids.a1}/removal-${crypto.randomUUID()}.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 2,
          width: 1,
          height: 1,
        })
        .returning({ id: schema.mediaAssets.id })
        .get(),
    );
    const x = await made('x');
    await withDb((db) => {
      attachMedia(db, x.postId, [media.id]);
    });
    expect((await alice.delete(`/api/v1/posts/${x.postId}`)).status).toBe(204);
    const asset = await withDb((db) =>
      db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, media.id)).get(),
    );
    // No post uses it now, so the clean-up of unused uploads removes it.
    expect(asset).toBeDefined();
  });
});

describe('who may delete', () => {
  it('needs permission to manage the workspace, and is hidden from other organisations', async () => {
    useMock();
    const facebook = await made('facebook');
    const attempts = [
      (client: ContentClient) => client.delete(`/api/v1/posts/${facebook.postId}`),
      (client: ContentClient) => client.post(`/api/v1/variants/${facebook.variantId}/check`),
      (client: ContentClient) =>
        client.post(`/api/v1/variants/${facebook.variantId}/delete-from-platform`),
      (client: ContentClient) => client.post(`/api/v1/variants/${facebook.variantId}/mark-deleted`),
    ];
    for (const attempt of attempts) {
      expect((await attempt(bob)).status).toBe(403);
      expect((await attempt(dave)).status).toBe(404);
      expect((await attempt(new ContentClient())).status).toBe(401);
    }
    expect(mock.removeCalls(facebook.variantId) + mock.existsCalls(facebook.variantId)).toBe(0);
    expect((await read(facebook.variantId)).status).toBe('published');
    expect(await postExists(facebook.postId)).toBe(true);
  });

  it('answers 404 for a variant that does not exist', async () => {
    for (const action of ['check', 'delete-from-platform', 'mark-deleted']) {
      expect((await alice.post(`/api/v1/variants/${crypto.randomUUID()}/${action}`)).status).toBe(
        404,
      );
    }
  });
});

describe('deleted variants in the rest of the app', () => {
  it('count in the summary, appear on the calendar and are kept out of publishing', async () => {
    const x = await made('x', 'deleted');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ deletedAt: new Date(), publishedAt: new Date('2026-12-01T10:00:00Z') })
        .where(eq(schema.publicationVariants.id, x.variantId))
        .run();
    });
    const summary = (await alice.get('/api/v1/publishing/summary')).body.summary;
    expect(summary.deleted).toBeGreaterThanOrEqual(1);

    const calendar = await alice.get(
      '/api/v1/calendar?from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z',
    );
    const entry = calendar.body.entries.find(
      (item: { variantId: string }) => item.variantId === x.variantId,
    );
    expect(entry?.status).toBe('deleted');

    const publish = await alice.post(`/api/v1/variants/${x.variantId}/publish-now`, {});
    expect(publish.status).toBe(409);
    expect(publish.body.error.message).toContain('deleted');
    expect((await read(x.variantId)).status).toBe('deleted');

    const now = await alice.post(`/api/v1/posts/${x.postId}/publish-now`, {});
    expect(now.body.results[0]).toMatchObject({ outcome: 'skipped' });
    expect((await alice.post(`/api/v1/variants/${x.variantId}/cancel`)).status).toBe(409);
    expect((await read(x.variantId)).status).toBe('deleted');
  });

  it('can be removed from the post, and the account added again as a new variant', async () => {
    const x = await made('x', 'deleted');
    const original = await withDb((db) =>
      db.select().from(schema.posts).where(eq(schema.posts.id, x.postId)).get(),
    );
    const body = (variants: unknown[]) => ({
      brandId: ids.one,
      title: original?.title ?? '',
      mediaAssetId: null,
      variants,
    });
    const same = {
      socialAccountId: x.accountId,
      caption: 'Caption',
      scheduledAt: '2026-12-01T10:00:00.000Z',
    };

    // Sent back unchanged, it stays deleted.
    expect((await alice.put(`/api/v1/posts/${x.postId}`, body([same]))).status).toBe(200);
    expect((await read(x.variantId)).status).toBe('deleted');

    // It is not rescheduled in place.
    const changed = await alice.put(
      `/api/v1/posts/${x.postId}`,
      body([{ ...same, scheduledAt: '2099-01-01T10:00:00.000Z' }]),
    );
    expect(changed.status).toBe(409);
    expect((await read(x.variantId)).status).toBe('deleted');

    // Removed, then added again: a fresh variant.
    expect((await alice.put(`/api/v1/posts/${x.postId}`, body([]))).body.post.variants).toEqual([]);
    const again = await alice.put(
      `/api/v1/posts/${x.postId}`,
      body([{ ...same, caption: 'Again', scheduledAt: '2099-01-01T10:00:00.000Z' }]),
    );
    expect(again.status).toBe(200);
    expect(again.body.post.variants[0]).toMatchObject({
      status: 'scheduled',
      externalPostId: null,
      deletedAt: null,
      publishedAt: null,
    });
  });
});

describe('the platform adapters', () => {
  it('give Instagram a delete, which Meta may refuse for lack of a permission', async () => {
    const providers = await withDb((db) => realProviders(db));
    expect(providers.get('instagram')?.remove).toBeDefined();
    expect(providers.get('instagram')?.exists).toBeDefined();
    expect(providers.get('facebook')?.remove).toBeDefined();
    expect(providers.get('facebook')?.exists).toBeDefined();
  });

  it('never write a token to the log or into a message', async () => {
    const logged: string[] = [];
    const logger = {
      info: (message: string) => void logged.push(message),
      warn: (message: string, fields?: unknown) =>
        void logged.push(JSON.stringify([message, fields])),
      error: (message: string, fields?: unknown) =>
        void logged.push(JSON.stringify([message, fields])),
    };
    const fb = await made('facebook');
    // No Page token comes back, so the login token is the one used, and it fails.
    meta.on('GET', fb.pageId, { body: { id: fb.pageId } });
    meta.on('DELETE', fb.externalPostId, {
      status: 400,
      body: {
        error: {
          message: `Bad request: access_token=${LOGIN_TOKEN}`,
          code: 100,
          type: 'OAuthException',
        },
      },
    });
    const results = await withDb(async (db) => {
      const provider = createFacebookProvider({
        db,
        appSecret: SECRET,
        graph: createGraphClient({ fetch: meta.fetch }),
        logger,
      });
      return provider.remove?.({
        variantId: fb.variantId,
        account: {
          id: fb.accountId,
          platform: 'facebook',
          handle: 'removal',
          connectionStatus: 'connected',
        },
        externalPostId: fb.externalPostId,
      });
    });
    expect(results?.kind).toBe('failed');
    expect(JSON.stringify(results)).not.toContain(LOGIN_TOKEN);
    expect(logged.join('\n')).not.toContain(LOGIN_TOKEN);
    expect(meta.callsTo('DELETE', fb.externalPostId)[0]?.params.get('access_token')).toBe(
      LOGIN_TOKEN,
    );
  });
});

describe('deleting from accounts of a post', () => {
  beforeEach(useMock);
  const all = (postId: string) => alice.post(`/api/v1/posts/${postId}/delete-from-accounts`);
  const some = (postId: string, variantIds: readonly string[]) =>
    alice.post(`/api/v1/posts/${postId}/delete-from-accounts`, { variantIds });
  const resultFor = (
    body: {
      results: Array<{
        variantId: string;
        outcome: string;
        message: string | null;
        url: string | null;
      }>;
    },
    variantId: string,
  ) => body.results.find((item) => item.variantId === variantId);

  it('runs every account in one call, keeps the post, and reports each account', async () => {
    const facebookOne = await made('facebook');
    const facebookTwo = await made('facebook', 'published', {
      postId: facebookOne.postId,
      externalPostId: '5550001_9990002',
    });
    const instagramGone = await made('instagram', 'published', { postId: facebookOne.postId });
    const instagramHere = await made('instagram', 'published', { postId: facebookOne.postId });
    const instagramUnknown = await made('instagram', 'published', { postId: facebookOne.postId });
    const x = await made('x', 'published', { postId: facebookOne.postId });
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ externalUrl: 'https://x.com/someone/status/1' })
        .where(eq(schema.publicationVariants.id, x.variantId))
        .run();
    });
    await made('linkedin', 'draft', { postId: facebookOne.postId });
    mock.deleteExternally(facebookTwo.externalPostId);
    mock.deleteExternally(instagramGone.externalPostId);
    mock.scriptRemove(instagramHere.variantId, [
      { kind: 'permission_refused', message: INSTAGRAM_DELETE_PERMISSION_MESSAGE },
    ]);
    mock.scriptRemove(instagramUnknown.variantId, [
      { kind: 'retry', message: 'Instagram could not delete the post now.' },
    ]);

    const response = await all(facebookOne.postId);
    expect(response.status).toBe(200);
    expect(resultFor(response.body, facebookOne.variantId)).toMatchObject({ outcome: 'removed' });
    expect(resultFor(response.body, facebookTwo.variantId)).toMatchObject({
      outcome: 'already_gone',
    });
    expect(resultFor(response.body, instagramGone.variantId)?.outcome).toBe('already_gone');
    expect(resultFor(response.body, instagramHere.variantId)).toMatchObject({
      outcome: 'must_delete_yourself',
    });
    expect(resultFor(response.body, instagramHere.variantId)?.message).toContain(
      INSTAGRAM_DELETE_PERMISSION_MESSAGE,
    );
    expect(resultFor(response.body, instagramUnknown.variantId)).toMatchObject({
      outcome: 'failed',
      message: 'Instagram could not delete the post now.',
    });
    const byHand = resultFor(response.body, x.variantId);
    expect(byHand?.outcome).toBe('must_delete_yourself');
    expect(byHand?.url).toBe('https://x.com/someone/status/1');
    // The draft is not listed. Nothing was asked of X.
    expect(response.body.results).toHaveLength(6);
    expect(mock.existsCalls(x.variantId) + mock.removeCalls(x.variantId)).toBe(0);

    // The post stays, with deleted and published accounts as they are.
    expect(await postExists(facebookOne.postId)).toBe(true);
    const statuses = Object.fromEntries(
      response.body.post.variants.map((item: { id: string; status: string }) => [
        item.id,
        item.status,
      ]),
    );
    expect(statuses[facebookOne.variantId]).toBe('deleted');
    expect(statuses[facebookTwo.variantId]).toBe('deleted');
    expect(statuses[instagramGone.variantId]).toBe('deleted');
    expect(statuses[instagramHere.variantId]).toBe('published');
    expect(statuses[instagramUnknown.variantId]).toBe('published');
    expect(statuses[x.variantId]).toBe('published');
  });

  it('does not stop at an account that fails, and is safe to repeat', async () => {
    const one = await made('facebook');
    const two = await made('facebook', 'published', {
      postId: one.postId,
      externalPostId: '5550001_9990003',
    });
    mock.scriptRemove(one.variantId, [{ kind: 'retry', message: 'Facebook is busy.' }]);

    const first = await all(one.postId);
    expect(resultFor(first.body, one.variantId)).toMatchObject({
      outcome: 'failed',
      message: 'Facebook is busy.',
    });
    expect(resultFor(first.body, two.variantId)?.outcome).toBe('removed');
    expect((await read(one.variantId)).status).toBe('published');
    expect((await read(two.variantId)).status).toBe('deleted');

    const second = await all(one.postId);
    expect(resultFor(second.body, one.variantId)?.outcome).toBe('removed');
    expect(resultFor(second.body, two.variantId)?.outcome).toBe('already_gone');
    expect(mock.removeCalls(two.variantId)).toBe(1);

    const third = await all(one.postId);
    expect(
      third.body.results.every((item: { outcome: string }) => item.outcome === 'already_gone'),
    ).toBe(true);
  });

  it('deletes only the chosen accounts, and leaves the others published and untouched', async () => {
    const one = await made('facebook');
    const two = await made('facebook', 'published', {
      postId: one.postId,
      externalPostId: '5550001_9990011',
    });
    const three = await made('facebook', 'published', {
      postId: one.postId,
      externalPostId: '5550001_9990012',
    });
    const response = await some(one.postId, [one.variantId, three.variantId]);
    expect(response.status).toBe(200);
    expect(
      response.body.results.map((item: { variantId: string }) => item.variantId).sort(),
    ).toEqual([one.variantId, three.variantId].sort());
    expect(resultFor(response.body, one.variantId)?.outcome).toBe('removed');
    expect(resultFor(response.body, three.variantId)?.outcome).toBe('removed');
    expect((await read(one.variantId)).status).toBe('deleted');
    expect((await read(two.variantId)).status).toBe('published');
    expect((await read(three.variantId)).status).toBe('deleted');
    expect(mock.removeCalls(two.variantId)).toBe(0);
    expect(await postExists(one.postId)).toBe(true);
  });

  it('treats an omitted list as every account', async () => {
    const one = await made('facebook');
    const two = await made('facebook', 'published', {
      postId: one.postId,
      externalPostId: '5550001_9990013',
    });
    const response = await alice.post(`/api/v1/posts/${one.postId}/delete-from-accounts`, {});
    expect(response.status).toBe(200);
    expect(response.body.results).toHaveLength(2);
    expect((await read(one.variantId)).status).toBe('deleted');
    expect((await read(two.variantId)).status).toBe('deleted');
  });

  it('refuses ids that are not published accounts of this post, before touching any platform', async () => {
    const one = await made('facebook');
    const draft = await made('facebook', 'draft', { postId: one.postId });
    const other = await made('facebook');
    for (const ids of [
      [one.variantId, crypto.randomUUID()],
      [one.variantId, other.variantId],
      [one.variantId, draft.variantId],
    ]) {
      const response = await some(one.postId, ids);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('validation_failed');
    }
    expect((await some(one.postId, ['not-an-id'])).status).toBe(400);
    expect((await some(one.postId, [])).status).toBe(400);
    expect((await read(one.variantId)).status).toBe('published');
    expect(mock.removeCalls(one.variantId)).toBe(0);
    expect(mock.removeCalls(other.variantId)).toBe(0);
  });

  it('is safe to repeat with the same chosen accounts', async () => {
    const one = await made('facebook');
    const two = await made('facebook', 'published', {
      postId: one.postId,
      externalPostId: '5550001_9990014',
    });
    expect((await some(one.postId, [one.variantId])).body.results[0].outcome).toBe('removed');
    const again = await some(one.postId, [one.variantId]);
    expect(again.status).toBe(200);
    expect(again.body.results).toHaveLength(1);
    expect(again.body.results[0].outcome).toBe('already_gone');
    expect(mock.removeCalls(one.variantId)).toBe(1);
    expect((await read(two.variantId)).status).toBe('published');
  });

  it('leaves a variant that is publishing alone', async () => {
    const publishing = await made('facebook', 'publishing');
    const published = await made('facebook', 'published', { postId: publishing.postId });
    const response = await all(publishing.postId);
    expect(resultFor(response.body, publishing.variantId)?.outcome).toBe('skipped');
    expect(resultFor(response.body, published.variantId)?.outcome).toBe('removed');
    expect((await read(publishing.variantId)).status).toBe('publishing');
    expect(mock.removeCalls(publishing.variantId)).toBe(0);
  });

  it('turns a failing adapter into a failed account, not a failed request', async () => {
    const one = await made('facebook');
    mock.remove = () => Promise.reject(new Error('boom'));
    const response = await all(one.postId);
    expect(response.status).toBe(200);
    expect(resultFor(response.body, one.variantId)?.outcome).toBe('failed');
  });

  it('needs permission to manage the workspace', async () => {
    const one = await made('facebook');
    expect((await bob.post(`/api/v1/posts/${one.postId}/delete-from-accounts`)).status).toBe(403);
    expect((await dave.post(`/api/v1/posts/${one.postId}/delete-from-accounts`)).status).toBe(404);
    expect(
      (await new ContentClient().post(`/api/v1/posts/${one.postId}/delete-from-accounts`)).status,
    ).toBe(401);
    expect(
      (await alice.post(`/api/v1/posts/${crypto.randomUUID()}/delete-from-accounts`)).status,
    ).toBe(404);
    expect(mock.removeCalls(one.variantId)).toBe(0);
  });
});

const messageOf = (externalPostId: string): string => externalPostId.split(':')[1] ?? '';

describe('deleting from Discord', () => {
  const MESSAGE_URL = (externalPostId: string) =>
    `${WEBHOOK_URL}/messages/${externalPostId.split(':')[1] ?? ''}`;

  it('is offered, as "api", only for an account that has a webhook', async () => {
    const linked = await made('discord', 'published', { linked: true });
    const byHand = await made('discord', 'published', { linked: false });
    const fetched = await alice.get(`/api/v1/posts/${linked.postId}`);
    expect(fetched.body.post.variants[0]).toMatchObject({
      removal: 'api',
      publishMode: 'automatic',
    });
    const unlinked = await alice.get(`/api/v1/posts/${byHand.postId}`);
    expect(unlinked.body.post.variants[0]).toMatchObject({
      removal: 'by_hand',
      publishMode: 'manual',
    });
    const refused = await del(byHand.variantId);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('This app cannot delete posts on Discord');
    expect(discord.calls).toHaveLength(0);
  });

  it('deletes the message through the webhook and records the time', async () => {
    const post = await made('discord', 'published', { linked: true });
    discord.nextDeleted();
    const response = await del(post.variantId);
    expect(response.status).toBe(200);
    expect(response.body.outcome).toBe('removed');
    expect(response.body.post.variants[0]).toMatchObject({ status: 'deleted', removal: 'api' });
    expect(response.body.post.variants[0].deletedAt).not.toBeNull();
    expect(discord.calls).toHaveLength(1);
    expect(discord.calls[0]).toMatchObject({
      method: 'DELETE',
      url: MESSAGE_URL(post.externalPostId),
    });
    expect(JSON.stringify(response.body)).not.toContain(WEBHOOK_TOKEN);
  });

  it('counts a message Discord no longer has as deleted, and is safe to repeat', async () => {
    const post = await made('discord', 'published', { linked: true });
    discord.nextUnknownMessage();
    expect((await del(post.variantId)).body.outcome).toBe('already_gone');
    expect((await read(post.variantId)).status).toBe('deleted');
    const calls = discord.calls.length;
    expect((await del(post.variantId)).body.outcome).toBe('already_gone');
    expect(discord.calls).toHaveLength(calls);
  });

  it('leaves it published and asks for a new webhook when Discord no longer knows the webhook', async () => {
    const post = await made('discord', 'published', { linked: true });
    discord.nextUnknownWebhook();
    const response = await del(post.variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('webhook');
    expect((await read(post.variantId)).status).toBe('published');
    const account = await withDb((db) =>
      db
        .select()
        .from(schema.socialAccounts)
        .where(eq(schema.socialAccounts.id, post.accountId))
        .get(),
    );
    expect(account?.connectionStatus).toBe('needs_attention');
    // The next attempt does not call Discord at all, and says the same.
    const again = await del(post.variantId);
    expect(again.status).toBe(409);
    expect(discord.calls).toHaveLength(1);
  });

  it('leaves it published when Discord limits the webhook', async () => {
    const post = await made('discord', 'published', { linked: true });
    discord.next({ status: 429, body: { retry_after: 1 } });
    const response = await del(post.variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('Try again later');
    expect((await read(post.variantId)).status).toBe('published');
  });

  it('asks before giving up when there was no answer', async () => {
    const gone = await made('discord', 'published', { linked: true });
    discord.next({ throws: 'timeout' }).nextUnknownMessage();
    expect((await del(gone.variantId)).body.outcome).toBe('removed');
    expect((await read(gone.variantId)).status).toBe('deleted');

    const still = await made('discord', 'published', { linked: true });
    discord.next({ throws: 'network' }).nextMessage(still.externalPostId);
    const response = await del(still.variantId);
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('Contact with Discord was lost');
    expect((await read(still.variantId)).status).toBe('published');
  });

  it('checks whether the message is still there, and changes nothing', async () => {
    const post = await made('discord', 'published', { linked: true });
    discord.nextMessage(messageOf(post.externalPostId));
    expect((await check(post.variantId)).body.presence).toBe('exists');
    discord.nextUnknownMessage();
    expect((await check(post.variantId)).body.presence).toBe('gone');
    discord.next({ status: 500 });
    const unknown = await check(post.variantId);
    expect(unknown.body.presence).toBe('unknown');
    expect(unknown.body.message).not.toBeNull();
    expect((await read(post.variantId)).status).toBe('published');
    expect(discord.callsToMessage('GET', messageOf(post.externalPostId))).toHaveLength(3);
  });

  it('refuses to check an account with no webhook', async () => {
    const byHand = await made('discord', 'published', { linked: false });
    expect((await check(byHand.variantId)).status).toBe(409);
    expect(discord.calls).toHaveLength(0);
  });

  it('marks as deleted only once Discord says the message is gone', async () => {
    const post = await made('discord', 'published', { linked: true });
    discord.nextMessage(messageOf(post.externalPostId));
    const refused = await mark(post.variantId);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('still_on_platform');
    expect(refused.body.error.message).toBe(
      'This post is still on Discord. Delete it there first.',
    );
    discord.nextUnknownMessage();
    const done = await mark(post.variantId);
    expect(done.status).toBe(200);
    expect(done.body.checked).toBe('gone');
    expect((await read(post.variantId)).status).toBe('deleted');
  });

  it('takes the person at their word when Discord cannot be asked, or the account has no webhook', async () => {
    const asked = await made('discord', 'published', { linked: true });
    discord.next({ status: 500 });
    expect((await mark(asked.variantId)).body.checked).toBe('unknown');
    const byHand = await made('discord', 'published', { linked: false });
    expect((await mark(byHand.variantId)).body.checked).toBe('not_checked');
    expect(discord.calls).toHaveLength(1);
  });

  describe('a whole post', () => {
    it('deletes the message and removes the post and its variants', async () => {
      const discordPost = await made('discord', 'published', { linked: true });
      const facebook = await made('facebook', 'published', { postId: discordPost.postId });
      facebookMeta(facebook);
      meta.on('DELETE', facebook.externalPostId, { body: { success: true } });
      discord.nextDeleted();
      const response = await alice.delete(`/api/v1/posts/${discordPost.postId}`);
      expect(response.status).toBe(204);
      expect(discord.callsToMessage('DELETE', messageOf(discordPost.externalPostId))).toHaveLength(
        1,
      );
      expect(await postExists(discordPost.postId)).toBe(false);
    });

    it('refuses, keeps the post and says why, when the message cannot be deleted', async () => {
      const post = await made('discord', 'published', { linked: true });
      discord.next({ status: 429, body: { retry_after: 1 } });
      const response = await alice.delete(`/api/v1/posts/${post.postId}`);
      expect(response.status).toBe(409);
      expect(response.body.error.message).toContain('Discord');
      expect(await postExists(post.postId)).toBe(true);
      expect((await read(post.variantId)).status).toBe('published');
      discord.nextDeleted();
      expect((await alice.delete(`/api/v1/posts/${post.postId}`)).status).toBe(204);
    });

    it('removes a post whose Discord account has no webhook from the app only', async () => {
      const post = await made('discord', 'published', { linked: false });
      expect((await alice.delete(`/api/v1/posts/${post.postId}`)).status).toBe(204);
      expect(discord.calls).toHaveLength(0);
    });
  });

  describe('accounts of a post', () => {
    const all = (postId: string) => alice.post(`/api/v1/posts/${postId}/delete-from-accounts`);
    const resultFor = (
      body: { results: Array<{ variantId: string; outcome: string; message: string | null }> },
      variantId: string,
    ) => body.results.find((item) => item.variantId === variantId);

    it('deletes where there is a webhook, and leaves the others for the owner', async () => {
      const first = await made('discord', 'published', { linked: true });
      const gone = await made('discord', 'published', { linked: true, postId: first.postId });
      const failing = await made('discord', 'published', { linked: true, postId: first.postId });
      const byHand = await made('discord', 'published', { linked: false, postId: first.postId });
      discord.nextDeleted().nextUnknownMessage().nextUnknownWebhook();

      const response = await all(first.postId);
      expect(response.status).toBe(200);
      expect(resultFor(response.body, first.variantId)?.outcome).toBe('removed');
      expect(resultFor(response.body, gone.variantId)?.outcome).toBe('already_gone');
      expect(resultFor(response.body, failing.variantId)?.outcome).toBe('failed');
      expect(resultFor(response.body, byHand.variantId)?.outcome).toBe('must_delete_yourself');
      expect(discord.calls).toHaveLength(3);
      expect((await read(first.variantId)).status).toBe('deleted');
      expect((await read(gone.variantId)).status).toBe('deleted');
      expect((await read(failing.variantId)).status).toBe('published');
      expect((await read(byHand.variantId)).status).toBe('published');
      expect(await postExists(first.postId)).toBe(true);
      expect(JSON.stringify(response.body)).not.toContain(WEBHOOK_TOKEN);
    });
  });

  it('works with the stand-in platform for publish, delete and check', async () => {
    useMock();
    const post = await made('discord', 'published', { linked: true });
    expect((await check(post.variantId)).body.presence).toBe('exists');
    expect((await del(post.variantId)).body.outcome).toBe('removed');
    expect(mock.removeCalls(post.variantId)).toBe(1);
    expect(discord.calls).toHaveLength(0);
  });
});

describe('Discord messages sent by another webhook', () => {
  const EARLIER = '999999999999999999:444444444444444444';
  const UNKNOWN_SENDER = '444444444444444444';

  it.each([
    ['an earlier webhook', EARLIER],
    ['an unknown webhook', UNKNOWN_SENDER],
  ])('are never marked deleted by the app for %s, in any of the three flows', async (_n, ref) => {
    // Per account.
    const one = await made('discord', 'published', { linked: true, externalPostId: ref });
    const single = await del(one.variantId);
    expect(single.status).toBe(409);
    expect(single.body.error.message).toContain('earlier webhook');
    expect((await read(one.variantId)).status).toBe('published');
    const checked = await check(one.variantId);
    expect(checked.body.presence).toBe('unknown');

    // Delete from accounts: left published, listed for the owner with the reason.
    const second = await made('discord', 'published', {
      linked: true,
      postId: one.postId,
      externalPostId: `${WEBHOOK_ID}:5555`,
    });
    discord.nextDeleted();
    const all = await alice.post(`/api/v1/posts/${one.postId}/delete-from-accounts`);
    const result = (variantId: string) =>
      all.body.results.find((item: { variantId: string }) => item.variantId === variantId);
    expect(result(one.variantId)).toMatchObject({ outcome: 'must_delete_yourself' });
    expect(result(one.variantId).message).toContain('earlier webhook');
    expect(result(second.variantId).outcome).toBe('removed');
    expect((await read(one.variantId)).status).toBe('published');

    // Delete post: refused, and the post stays.
    const refused = await alice.delete(`/api/v1/posts/${one.postId}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('earlier webhook');
    expect(await postExists(one.postId)).toBe(true);
    expect((await read(one.variantId)).status).toBe('published');

    // No call ever went to Discord for the message from the other webhook.
    expect(discord.calls).toHaveLength(1);

    // The owner deletes it in Discord and says so; then the post can go.
    expect((await mark(one.variantId)).status).toBe(200);
    expect((await read(one.variantId)).status).toBe('deleted');
    expect((await alice.delete(`/api/v1/posts/${one.postId}`)).status).toBe(204);
  });

  it('are unaffected for a message sent by the stored webhook', async () => {
    const post = await made('discord', 'published', { linked: true });
    expect(post.externalPostId.startsWith(`${WEBHOOK_ID}:`)).toBe(true);
    discord.nextDeleted();
    expect((await del(post.variantId)).body.outcome).toBe('removed');
  });
});
