import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import { createInstagramProvider } from '../src/publishing/instagram-provider.js';
import type { PublishOutcome, SocialProvider } from '../src/publishing/provider.js';
import { FakeMeta, graphError } from './fake-meta.js';
import type { FakeReply } from './fake-meta.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';
import { imagesOf } from './publish-request.js';
import type { RequestOverrides } from './publish-request.js';

const SECRET = 'carousel-test-secret-not-real';
const TOKEN = 'IGQ-CAROUSEL-TOKEN';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const CAPTION = 'A carousel caption';

let organisationId: string;
let workspaceId: string;
let brandId: string;
let meta: FakeMeta;
let counter = 0;

beforeAll(async () => {
  organisationId = await createOrganisation('Carousel Org');
  workspaceId = await createWorkspace(organisationId, 'Carousel Workspace');
  brandId = await createBrand(workspaceId, 'Carousel Brand');
});

beforeEach(() => {
  meta = new FakeMeta();
});

async function makeAccount(): Promise<{ accountId: string; handle: string; ig: string }> {
  counter += 1;
  const connectionId = crypto.randomUUID();
  const ciphertext = await encryptToken(TOKEN, SECRET, connectionId);
  const handle = `carousel_${counter}`;
  const ig = `1784100000${counter}`;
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
        platform: 'instagram',
        handle,
        connectionStatus: 'connected',
        platformAccountId: ig,
        metaConnectionId: connectionId,
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
  });
  return { accountId, handle, ig };
}

function provider(db: Database): SocialProvider {
  return createInstagramProvider({
    db,
    appSecret: SECRET,
    graph: createGraphClient({ fetch: meta.fetch }),
    logger: silentLogger,
    now: () => NOW,
    sleep: () => Promise.resolve(),
    maxPolls: 3,
  });
}

const slide = (n: number) => ({
  id: `asset-${n}`,
  url: `https://app.test/media/slide-${n}`,
  publiclyReachable: true,
  width: 1080,
  height: 1350,
});
const slides = (count: number) => Array.from({ length: count }, (_, index) => slide(index + 1));

interface Run {
  readonly outcome: PublishOutcome;
  readonly checkpoints: Array<Record<string, string>>;
}

async function publish(
  account: { accountId: string; handle: string },
  overrides: RequestOverrides = {},
): Promise<Run> {
  const checkpoints: Array<Record<string, string>> = [];
  const outcome = await withDb((db) =>
    provider(db).publish({
      variantId: 'variant-c',
      account: {
        id: account.accountId,
        platform: 'instagram',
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

const carouselMeta = (ig: string, options: Parameters<FakeMeta['onCarouselPublishing']>[1] = {}) =>
  meta.onCarouselPublishing(ig, options);

describe('publishing a carousel', () => {
  it('creates a child for each image, then the parent, then publishes it', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    const { outcome, checkpoints } = await publish(account);

    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: 'media-1',
      permalink: 'https://www.instagram.com/p/carousel/',
    });
    const children = meta.callsTo('POST', `${account.ig}/media`);
    expect(children).toHaveLength(4);
    // Children in the order of the images, each marked as a carousel item, with no caption.
    for (const [index, call] of children.slice(0, 3).entries()) {
      expect(call.params.get('image_url')).toBe(`https://app.test/media/slide-${index + 1}`);
      expect(call.params.get('is_carousel_item')).toBe('true');
      expect(call.params.get('caption')).toBeNull();
    }
    const parent = children[3];
    expect(parent?.params.get('media_type')).toBe('CAROUSEL');
    expect(parent?.params.get('children')).toBe('child-1,child-2,child-3');
    expect(parent?.params.get('caption')).toBe(CAPTION);
    expect(meta.callsTo('POST', `${account.ig}/media_publish`)[0]?.params.get('creation_id')).toBe(
      'parent-1',
    );
    expect(meta.callsTo('POST', `${account.ig}/media_publish`)).toHaveLength(1);

    const stages = checkpoints.map((checkpoint) => checkpoint['stage']);
    expect(stages[0]).toBe('creating');
    expect(stages).toContain('children');
    expect(stages.indexOf('container')).toBeLessThan(stages.indexOf('publishing'));
    expect(stages.at(-1)).toBe('publishing');
    const last = checkpoints.at(-1);
    expect(last).toMatchObject({
      containerId: 'parent-1',
      kind: 'carousel',
      children: 'child-1,child-2,child-3',
      mediaKey: 'asset-1,asset-2,asset-3',
    });
    // The publish request is never sent before its checkpoint: the checkpoint list is complete.
    expect(meta.calls.at(-2)?.path).toBe(`${account.ig}/media_publish`);
  });

  it('saves the list of children after each one, so an interruption keeps them', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    const { checkpoints } = await publish(account);
    const creating = checkpoints.filter((checkpoint) => checkpoint['stage'] === 'creating');
    expect(creating.map((checkpoint) => checkpoint['children'])).toEqual([
      '',
      'child-1',
      'child-1',
      'child-1,child-2',
      'child-1,child-2',
      'child-1,child-2,child-3',
    ]);
  });

  it('waits for every child to be processed before making the parent', async () => {
    const account = await makeAccount();
    const polls = new Map<string, number>();
    carouselMeta(account.ig, {
      statusOf: (id) => {
        const seen = (polls.get(id) ?? 0) + 1;
        polls.set(id, seen);
        return { body: { status_code: id === 'child-2' && seen < 3 ? 'IN_PROGRESS' : 'FINISHED' } };
      },
    });
    expect((await publish(account)).outcome.kind).toBe('published');
    expect(polls.get('child-2')).toBe(3);
  });

  it('rejects, naming the image, when Instagram cannot process one of them', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig, {
      statusOf: (id) =>
        id === 'child-2'
          ? { body: { status_code: 'ERROR', status: 'Error: aspect ratio not supported' } }
          : { body: { status_code: 'FINISHED' } },
    });
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe('rejected');
    expect((outcome as { message: string }).message).toContain('image 2 of 3');
    expect((outcome as { message: string }).message).toContain('aspect ratio not supported');
    expect(meta.callsTo('POST', `${account.ig}/media_publish`)).toHaveLength(0);
  });

  it('rejects more than 20 images, and any image Instagram cannot reach, before sending', async () => {
    const account = await makeAccount();
    expect((await publish(account, { images: slides(21) })).outcome.kind).toBe('rejected');
    expect(
      (
        await publish(account, {
          images: [slide(1), { ...slide(2), publiclyReachable: false }],
        })
      ).outcome.kind,
    ).toBe('rejected');
    expect(meta.calls).toHaveLength(0);
  });

  it('keeps one image exactly as before: one container, no carousel', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    const { outcome } = await publish(account, { images: [slide(1)] });
    expect(outcome.kind).toBe('published');
    const create = meta.callsTo('POST', `${account.ig}/media`);
    expect(create).toHaveLength(1);
    expect(create[0]?.params.get('is_carousel_item')).toBeNull();
    expect(create[0]?.params.get('caption')).toBe(CAPTION);
  });
});

describe('errors while building a carousel', () => {
  const cases: Array<[string, FakeReply | { throws: 'network' | 'timeout' }, string]> = [
    ['an invalid token', graphError(190, 'Session has expired', { subcode: 463 }), 'not_connected'],
    ['a missing permission', graphError(10, 'No permission'), 'not_connected'],
    ['a rate limit', graphError(4, 'Application request limit reached'), 'retry'],
    ['a server error', graphError(2, 'Service temporarily unavailable', { status: 503 }), 'retry'],
    ['a timeout', { throws: 'timeout' }, 'retry'],
    ['a content error', graphError(9004, 'The image could not be downloaded.'), 'rejected'],
  ];

  it.each(cases)('maps %s on the second child to %s', async (_name, reply, expected) => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    let created = 0;
    meta.on('POST', `${account.ig}/media`, () => {
      created += 1;
      return created === 1 ? { body: { id: 'child-1' } } : reply;
    });
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe(expected);
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
    expect(meta.callsTo('POST', `${account.ig}/media_publish`)).toHaveLength(0);
    if (expected === 'retry') {
      // What was made is kept, in order, for the next attempt.
      expect(outcome).toMatchObject({
        keepCheckpoint: {
          stage: 'creating',
          children: 'child-1',
          mediaKey: 'asset-1,asset-2,asset-3',
        },
      });
    }
  });

  it('maps errors on the parent and on publishing like any other publish', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    meta.on('POST', `${account.ig}/media`, (call) =>
      call.params.get('media_type') === 'CAROUSEL'
        ? graphError(4, 'Rate limit')
        : { body: { id: 'child-x' } },
    );
    meta.on('GET', 'child-x', { body: { status_code: 'FINISHED' } });
    const parentFailure = await publish(account);
    expect(parentFailure.outcome.kind).toBe('retry');
    expect(parentFailure.outcome).toMatchObject({ keepCheckpoint: { stage: 'children' } });

    const other = await makeAccount();
    carouselMeta(other.ig);
    meta.on('POST', `${other.ig}/media_publish`, graphError(190, 'Session has expired'));
    expect((await publish(other)).outcome.kind).toBe('not_connected');
    const third = await makeAccount();
    carouselMeta(third.ig);
    meta.on('POST', `${third.ig}/media_publish`, graphError(9007, 'The media is not ready.'));
    expect((await publish(third)).outcome.kind).toBe('rejected');
  });
});

describe('interrupted while building a carousel', () => {
  it('reuses the children that were made, in order, and creates only the missing ones', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    const checkpoint = {
      stage: 'creating',
      startedAt: String(NOW.getTime() - 60_000),
      kind: 'carousel',
      mediaKey: 'asset-1,asset-2,asset-3',
      children: 'child-1,child-2',
    };
    let made = 2;
    meta.on('POST', `${account.ig}/media`, (call) => {
      if (call.params.get('media_type') === 'CAROUSEL') return { body: { id: 'parent-1' } };
      made += 1;
      return { body: { id: `child-${made}` } };
    });
    const { outcome } = await publish(account, { checkpoint });
    expect(outcome.kind).toBe('published');
    const created = meta.callsTo('POST', `${account.ig}/media`);
    // One new child (the third image) and the parent.
    expect(created).toHaveLength(2);
    expect(created[0]?.params.get('image_url')).toBe('https://app.test/media/slide-3');
    expect(created[1]?.params.get('children')).toBe('child-1,child-2,child-3');
  });

  it('does not reuse children made for different images, or in a different order', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    const checkpoint = {
      stage: 'children',
      startedAt: String(NOW.getTime() - 60_000),
      kind: 'carousel',
      mediaKey: 'asset-2,asset-1,asset-3',
      children: 'child-1,child-2,child-3',
    };
    const { outcome } = await publish(account, { checkpoint });
    expect(outcome.kind).toBe('published');
    expect(meta.callsTo('POST', `${account.ig}/media`)).toHaveLength(4);
  });

  it('makes a child again when Instagram no longer has it, and every one after it', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig, {
      statusOf: (id) =>
        id === 'child-2'
          ? { body: { status_code: 'EXPIRED' } }
          : { body: { status_code: 'FINISHED' } },
    });
    const checkpoint = {
      stage: 'children',
      startedAt: String(NOW.getTime() - 60_000),
      kind: 'carousel',
      mediaKey: 'asset-1,asset-2,asset-3',
      children: 'child-1,child-2,child-3',
    };
    let made = 10;
    meta.on('POST', `${account.ig}/media`, (call) => {
      if (call.params.get('media_type') === 'CAROUSEL') return { body: { id: 'parent-1' } };
      made += 1;
      return { body: { id: `child-${made}` } };
    });
    for (const id of ['child-11', 'child-12']) {
      meta.on('GET', id, { body: { status_code: 'FINISHED' } });
    }
    const { outcome } = await publish(account, { checkpoint });
    expect(outcome.kind).toBe('published');
    const created = meta.callsTo('POST', `${account.ig}/media`);
    expect(created[0]?.params.get('image_url')).toBe('https://app.test/media/slide-2');
    expect(created[1]?.params.get('image_url')).toBe('https://app.test/media/slide-3');
    expect(created[2]?.params.get('children')).toBe('child-1,child-11,child-12');
  });

  it('reuses a parent that was made for the same children', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    const checkpoint = {
      stage: 'container',
      startedAt: String(NOW.getTime() - 60_000),
      kind: 'carousel',
      mediaKey: 'asset-1,asset-2,asset-3',
      children: 'child-1,child-2,child-3',
      parentId: 'parent-1',
      containerId: 'parent-1',
    };
    const { outcome } = await publish(account, { checkpoint });
    expect(outcome.kind).toBe('published');
    expect(meta.callsTo('POST', `${account.ig}/media`)).toHaveLength(0);
    expect(meta.callsTo('POST', `${account.ig}/media_publish`)).toHaveLength(1);
  });
});

describe('an unclear publish of a carousel', () => {
  it('finds the post when Instagram published it, and never sends again', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    meta.on('POST', `${account.ig}/media_publish`, { throws: 'timeout' });
    let checks = 0;
    meta.on('GET', 'parent-1', () => {
      checks += 1;
      return { body: { status_code: checks <= 1 ? 'FINISHED' : 'PUBLISHED' } };
    });
    meta.on('GET', `${account.ig}/media`, {
      body: {
        data: [
          {
            id: 'media-77',
            caption: CAPTION,
            timestamp: NOW.toISOString(),
            permalink: 'https://x/77',
          },
        ],
      },
    });
    const { outcome } = await publish(account);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: 'media-77',
      permalink: 'https://x/77',
    });
    expect(meta.callsTo('POST', `${account.ig}/media_publish`)).toHaveLength(1);
  });

  it('retries, keeping the containers, only when Instagram says the carousel is unpublished', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    meta.on('POST', `${account.ig}/media_publish`, { throws: 'network' });
    const { outcome } = await publish(account);
    expect(outcome).toMatchObject({
      kind: 'retry',
      keepCheckpoint: {
        stage: 'container',
        parentId: 'parent-1',
        children: 'child-1,child-2,child-3',
      },
    });
  });

  it('is uncertain only when it cannot tell', async () => {
    const account = await makeAccount();
    carouselMeta(account.ig);
    let checks = 0;
    meta.on('GET', 'parent-1', () => {
      checks += 1;
      return checks === 1 ? { body: { status_code: 'FINISHED' } } : { throws: 'timeout' };
    });
    meta.on('POST', `${account.ig}/media_publish`, { throws: 'timeout' });
    meta.on('GET', `${account.ig}/media`, graphError(2, 'Service unavailable', { status: 503 }));
    expect((await publish(account)).outcome.kind).toBe('uncertain');
  });
});

describe('recovering an interrupted carousel', () => {
  async function recover(
    account: { accountId: string; handle: string },
    checkpoint: Record<string, string> | null,
  ) {
    return withDb((db) =>
      provider(db).recover({
        variantId: 'variant-c',
        account: {
          id: account.accountId,
          platform: 'instagram',
          handle: account.handle,
          connectionStatus: 'connected',
        },
        caption: CAPTION,
        image: null,
        images: [],
        video: null,
        checkpoint,
      }),
    );
  }

  it.each(['creating', 'children', 'container'])(
    'says nothing was published when it stopped at %s, and sends nothing',
    async (stage) => {
      const account = await makeAccount();
      const result = await recover(account, {
        stage,
        startedAt: String(NOW.getTime()),
        kind: 'carousel',
        children: 'child-1',
      });
      expect(result).toEqual({ kind: 'not_published' });
      expect(meta.calls).toHaveLength(0);
    },
  );

  const publishing = {
    stage: 'publishing',
    startedAt: String(NOW.getTime() - 60_000),
    kind: 'carousel',
    containerId: 'parent-1',
    parentId: 'parent-1',
    children: 'child-1,child-2',
  };

  it('finds a carousel that went out', async () => {
    const account = await makeAccount();
    meta.on('GET', 'parent-1', { body: { status_code: 'PUBLISHED' } });
    meta.on('GET', `${account.ig}/media`, {
      body: {
        data: [
          {
            id: 'media-5',
            caption: CAPTION,
            timestamp: NOW.toISOString(),
            permalink: 'https://x/5',
          },
        ],
      },
    });
    expect(await recover(account, publishing)).toEqual({
      kind: 'published',
      externalPostId: 'media-5',
      permalink: 'https://x/5',
    });
    expect(meta.callsTo('POST', `${account.ig}/media_publish`)).toHaveLength(0);
  });

  it('says it was not published when the parent is still waiting, and is uncertain when it cannot ask', async () => {
    const account = await makeAccount();
    meta.on('GET', 'parent-1', { body: { status_code: 'FINISHED' } });
    expect(await recover(account, publishing)).toEqual({ kind: 'not_published' });
    const other = await makeAccount();
    meta.on('GET', 'parent-1', { throws: 'timeout' });
    meta.on('GET', `${other.ig}/media`, { throws: 'timeout' });
    expect((await recover(other, publishing)).kind).toBe('uncertain');
  });
});
