import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import { createFacebookProvider } from '../src/publishing/facebook-provider.js';
import type { PublishOutcome, SocialProvider } from '../src/publishing/provider.js';
import { FakeMeta, graphError } from './fake-meta.js';
import type { FakeReply } from './fake-meta.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';
import { imagesOf } from './publish-request.js';
import type { RequestOverrides } from './publish-request.js';

const SECRET = 'facebook-carousel-secret-not-real';
const LOGIN_TOKEN = 'LOGIN-TOKEN-CAROUSEL';
const PAGE_TOKEN = 'PAGE-TOKEN-CAROUSEL';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const CAPTION = 'A multi-photo caption';

let organisationId: string;
let workspaceId: string;
let brandId: string;
let meta: FakeMeta;
let counter = 0;

beforeAll(async () => {
  organisationId = await createOrganisation('Facebook Carousel Org');
  workspaceId = await createWorkspace(organisationId, 'Facebook Carousel Workspace');
  brandId = await createBrand(workspaceId, 'Facebook Carousel Brand');
});

beforeEach(() => {
  meta = new FakeMeta();
});

async function makeAccount() {
  counter += 1;
  const connectionId = crypto.randomUUID();
  const ciphertext = await encryptToken(LOGIN_TOKEN, SECRET, connectionId);
  const handle = `Carousel Page ${counter}`;
  const pageId = `2090000000${counter}`;
  const accountId = await withDb((db) => {
    db.insert(schema.metaConnections)
      .values({
        id: connectionId,
        organisationId,
        tokenCiphertext: ciphertext,
        expiresAt: new Date(NOW.getTime() + 86_400_000),
      })
      .run();
    return db
      .insert(schema.socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform: 'facebook',
        handle,
        connectionStatus: 'connected',
        platformAccountId: pageId,
        metaConnectionId: connectionId,
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
  });
  return { accountId, handle, pageId };
}

function provider(db: Database): SocialProvider {
  return createFacebookProvider({
    db,
    appSecret: SECRET,
    graph: createGraphClient({ fetch: meta.fetch }),
    logger: silentLogger,
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
}

const slide = (n: number) => ({
  id: `asset-${n}`,
  url: `https://app.test/media/slide-${n}`,
  publiclyReachable: true,
  width: 1200,
  height: 800,
});
const slides = (count: number) => Array.from({ length: count }, (_, index) => slide(index + 1));

type Account = Awaited<ReturnType<typeof makeAccount>>;

async function publish(
  account: Account,
  overrides: RequestOverrides = {},
): Promise<{ outcome: PublishOutcome; checkpoints: Array<Record<string, string>> }> {
  const checkpoints: Array<Record<string, string>> = [];
  const outcome = await withDb((db) =>
    provider(db).publish({
      variantId: 'variant-f',
      account: {
        id: account.accountId,
        platform: 'facebook',
        handle: account.handle,
        connectionStatus: 'connected',
      },
      caption: CAPTION,
      checkpoint: null,
      saveCheckpoint: (checkpoint) => {
        checkpoints.push({ ...checkpoint });
        return Promise.resolve();
      },
      ...imagesOf({ images: slides(3), ...overrides }, null),
    }),
  );
  return { outcome, checkpoints };
}

const multiPhotoMeta = (account: Account, photoReply?: (n: number) => FakeReply | undefined) =>
  meta.onMultiPhotoPost(account.pageId, PAGE_TOKEN, photoReply);

describe('a multi-photo post', () => {
  it('uploads each photo unpublished, then makes one feed post that attaches them in order', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    const { outcome, checkpoints } = await publish(account);

    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: `${account.pageId}_900`,
      permalink: 'https://www.facebook.com/somepage/posts/900',
    });
    const photos = meta.callsTo('POST', `${account.pageId}/photos`);
    expect(photos.map((call) => call.params.get('url'))).toEqual([
      'https://app.test/media/slide-1',
      'https://app.test/media/slide-2',
      'https://app.test/media/slide-3',
    ]);
    for (const call of photos) {
      expect(call.params.get('published')).toBe('false');
      expect(call.params.has('caption')).toBe(false);
      expect(call.params.get('access_token')).toBe(PAGE_TOKEN);
    }
    const feed = meta.callsTo('POST', `${account.pageId}/feed`);
    expect(feed).toHaveLength(1);
    expect(feed[0]?.params.get('message')).toBe(CAPTION);
    expect(feed[0]?.params.get('attached_media[0]')).toBe('{"media_fbid":"photo-1"}');
    expect(feed[0]?.params.get('attached_media[1]')).toBe('{"media_fbid":"photo-2"}');
    expect(feed[0]?.params.get('attached_media[2]')).toBe('{"media_fbid":"photo-3"}');

    // The photo IDs are saved before the call that makes the post public.
    expect(checkpoints.at(-1)).toMatchObject({
      stage: 'publishing',
      kind: 'multi',
      photos: 'photo-1,photo-2,photo-3',
      mediaKey: 'asset-1,asset-2,asset-3',
    });
    expect(checkpoints.filter((c) => c['stage'] === 'uploading').map((c) => c['photos'])).toEqual([
      '',
      'photo-1',
      'photo-1',
      'photo-1,photo-2',
      'photo-1,photo-2',
      'photo-1,photo-2,photo-3',
    ]);
  });

  it('keeps the single-photo post as it was', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    meta.on('POST', `${account.pageId}/photos`, {
      body: { id: 'photo-1', post_id: `${account.pageId}_55` },
    });
    meta.on('GET', `${account.pageId}_55`, { body: {} });
    const { checkpoints } = await publish(account, { images: [slide(1)] });
    expect(meta.callsTo('POST', `${account.pageId}/photos`)[0]?.params.get('caption')).toBe(
      CAPTION,
    );
    expect(meta.callsTo('POST', `${account.pageId}/photos`)[0]?.params.has('published')).toBe(
      false,
    );
    expect(checkpoints.map((c) => c['kind'])).toEqual(['photo']);
  });

  it('rejects more than 10 photos, and an unreachable image, before sending', async () => {
    const account = await makeAccount();
    expect((await publish(account, { images: slides(11) })).outcome.kind).toBe('rejected');
    expect(
      (await publish(account, { images: [slide(1), { ...slide(2), publiclyReachable: false }] }))
        .outcome.kind,
    ).toBe('rejected');
    expect(meta.calls).toHaveLength(0);
  });
});

describe('errors in a multi-photo post', () => {
  const cases: Array<[string, FakeReply | { throws: 'network' | 'timeout' }, string]> = [
    ['an invalid token', graphError(190, 'Session has expired', { subcode: 463 }), 'not_connected'],
    [
      'a missing permission',
      graphError(200, 'Requires pages_manage_posts permission'),
      'not_connected',
    ],
    ['a rate limit', graphError(4, 'Application request limit reached'), 'retry'],
    ['a server error', graphError(2, 'Service temporarily unavailable', { status: 503 }), 'retry'],
    ['a timeout', { throws: 'timeout' }, 'retry'],
    ['a content error', graphError(324, 'Missing or invalid image file'), 'rejected'],
  ];

  it.each(cases)('maps %s while uploading the second photo to %s', async (_n, reply, expected) => {
    const account = await makeAccount();
    multiPhotoMeta(account, (n) => (n === 2 ? reply : undefined));
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe(expected);
    expect(JSON.stringify(outcome)).not.toContain(PAGE_TOKEN);
    expect(meta.callsTo('POST', `${account.pageId}/feed`)).toHaveLength(0);
    if (expected === 'retry') {
      expect(outcome).toMatchObject({
        keepCheckpoint: {
          stage: 'uploading',
          photos: 'photo-1',
          mediaKey: 'asset-1,asset-2,asset-3',
        },
      });
    }
  });
});

describe('interrupted while uploading, or publishing, a multi-photo post', () => {
  const earlier = (extra: Record<string, string> = {}) => ({
    stage: 'uploading',
    startedAt: String(NOW.getTime() - 60_000),
    kind: 'multi',
    mediaKey: 'asset-1,asset-2,asset-3',
    photos: 'photo-1,photo-2',
    ...extra,
  });

  it('reuses the photos already uploaded for the same images, in order', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    let made = 2;
    meta.on('POST', `${account.pageId}/photos`, () => {
      made += 1;
      return { body: { id: `photo-${made}` } };
    });
    const { outcome } = await publish(account, { checkpoint: earlier() });
    expect(outcome.kind).toBe('published');
    const photos = meta.callsTo('POST', `${account.pageId}/photos`);
    expect(photos).toHaveLength(1);
    expect(photos[0]?.params.get('url')).toBe('https://app.test/media/slide-3');
    expect(meta.callsTo('POST', `${account.pageId}/feed`)[0]?.params.get('attached_media[2]')).toBe(
      '{"media_fbid":"photo-3"}',
    );
  });

  it('uploads again when the images, or their order, changed', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    await publish(account, { checkpoint: earlier({ mediaKey: 'asset-3,asset-2,asset-1' }) });
    expect(meta.callsTo('POST', `${account.pageId}/photos`)).toHaveLength(3);
  });

  it('uploads again from the first photo Facebook no longer has', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    meta.on('GET', 'photo-2', graphError(100, 'Unsupported get request', { subcode: 33 }));
    await publish(account, { checkpoint: earlier() });
    const photos = meta.callsTo('POST', `${account.pageId}/photos`);
    expect(photos.map((call) => call.params.get('url'))).toEqual([
      'https://app.test/media/slide-2',
      'https://app.test/media/slide-3',
    ]);
  });

  it('finds the post when Facebook published it after an unclear answer, and never posts again', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    meta.on('POST', `${account.pageId}/feed`, { throws: 'timeout' });
    meta.on('GET', `${account.pageId}/published_posts`, {
      body: {
        data: [
          {
            id: `${account.pageId}_901`,
            message: CAPTION,
            created_time: NOW.toISOString().replace('Z', '+0000'),
            permalink_url: 'https://www.facebook.com/somepage/posts/901',
          },
        ],
      },
    });
    const { outcome } = await publish(account);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: `${account.pageId}_901`,
      permalink: 'https://www.facebook.com/somepage/posts/901',
    });
    expect(meta.callsTo('POST', `${account.pageId}/feed`)).toHaveLength(1);
  });

  it('retries, keeping the photos, when the Page shows no new post', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    meta.on('POST', `${account.pageId}/feed`, { throws: 'timeout' });
    meta.on('GET', `${account.pageId}/published_posts`, { body: { data: [] } });
    const { outcome } = await publish(account);
    expect(outcome).toMatchObject({
      kind: 'retry',
      keepCheckpoint: { stage: 'uploaded', photos: 'photo-1,photo-2,photo-3' },
    });
  });

  it('is uncertain when the Page cannot be asked', async () => {
    const account = await makeAccount();
    multiPhotoMeta(account);
    meta.on('POST', `${account.pageId}/feed`, { throws: 'timeout' });
    meta.on(
      'GET',
      `${account.pageId}/published_posts`,
      graphError(2, 'Unavailable', { status: 503 }),
    );
    expect((await publish(account)).outcome.kind).toBe('uncertain');
  });

  it.each(['uploading', 'uploaded'])(
    'recovers an attempt that stopped at %s as not published',
    async (stage) => {
      const account = await makeAccount();
      const result = await withDb((db) =>
        provider(db).recover({
          variantId: 'variant-f',
          account: {
            id: account.accountId,
            platform: 'facebook',
            handle: account.handle,
            connectionStatus: 'connected',
          },
          caption: CAPTION,
          image: null,
          images: [],
          video: null,
          checkpoint: earlier({ stage }),
        }),
      );
      expect(result).toEqual({ kind: 'not_published' });
      expect(meta.calls).toHaveLength(0);
    },
  );

  it('recovers an attempt that stopped while publishing by asking the Page, never by posting', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, { body: { access_token: PAGE_TOKEN } });
    meta.on('GET', `${account.pageId}/published_posts`, {
      body: {
        data: [
          {
            id: `${account.pageId}_902`,
            message: CAPTION,
            created_time: NOW.toISOString().replace('Z', '+0000'),
          },
        ],
      },
    });
    meta.on('GET', `${account.pageId}_902`, { body: {} });
    const result = await withDb((db) =>
      provider(db).recover({
        variantId: 'variant-f',
        account: {
          id: account.accountId,
          platform: 'facebook',
          handle: account.handle,
          connectionStatus: 'connected',
        },
        caption: CAPTION,
        image: null,
        images: [],
        video: null,
        checkpoint: earlier({ stage: 'publishing' }),
      }),
    );
    expect(result).toMatchObject({ kind: 'published', externalPostId: `${account.pageId}_902` });
    expect(meta.callsTo('POST', `${account.pageId}/feed`)).toHaveLength(0);
  });
});

describe('deleting a multi-photo post', () => {
  const reference = (account: Account, checkpoint: Record<string, string> | null) => ({
    variantId: 'variant-f',
    account: {
      id: account.accountId,
      platform: 'facebook' as const,
      handle: account.handle,
      connectionStatus: 'connected' as const,
    },
    externalPostId: `${account.pageId}_900`,
    checkpoint,
  });
  const recorded = { stage: 'publishing', kind: 'multi', photos: 'photo-1,photo-2,photo-3' };

  it('deletes the post, then the photos uploaded for it', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, { body: { access_token: PAGE_TOKEN } });
    meta.on('DELETE', `${account.pageId}_900`, { body: { success: true } });
    for (const id of ['photo-1', 'photo-2', 'photo-3']) {
      meta.on('DELETE', id, { body: { success: true } });
    }
    const result = await withDb((db) => provider(db).remove?.(reference(account, recorded)));
    expect(result).toEqual({ kind: 'removed' });
    expect(meta.calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual([
      `${account.pageId}_900`,
      'photo-1',
      'photo-2',
      'photo-3',
    ]);
  });

  it('still reports the post removed when a photo cannot be deleted', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, { body: { access_token: PAGE_TOKEN } });
    meta.on('DELETE', `${account.pageId}_900`, { body: { success: true } });
    meta.on('DELETE', 'photo-1', graphError(200, 'Permission denied'));
    meta.on('DELETE', 'photo-2', { body: { success: true } });
    meta.on('DELETE', 'photo-3', { throws: 'network' });
    const result = await withDb((db) => provider(db).remove?.(reference(account, recorded)));
    expect(result).toEqual({ kind: 'removed' });
  });

  it('leaves photos alone when the post itself was not deleted', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, { body: { access_token: PAGE_TOKEN } });
    meta.on('DELETE', `${account.pageId}_900`, graphError(200, 'Permission denied'));
    const result = await withDb((db) => provider(db).remove?.(reference(account, recorded)));
    expect(result?.kind).not.toBe('removed');
    expect(meta.calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
  });

  it('does not touch any photo for a post with one image', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, { body: { access_token: PAGE_TOKEN } });
    meta.on('DELETE', `${account.pageId}_900`, { body: { success: true } });
    const result = await withDb((db) =>
      provider(db).remove?.(reference(account, { stage: 'publishing', kind: 'photo' })),
    );
    expect(result).toEqual({ kind: 'removed' });
    expect(meta.calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
  });
});
