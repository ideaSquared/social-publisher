import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import type { LogFields, Logger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import { createFacebookProvider } from '../src/publishing/facebook-provider.js';
import type { PublishOutcome, SocialProvider } from '../src/publishing/provider.js';
import { FakeMeta, graphError } from './fake-meta.js';
import { imagesOf } from './publish-request.js';
import type { RequestOverrides } from './publish-request.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';

const SECRET = 'facebook-provider-secret-not-real';
const LOGIN_TOKEN = 'LOGIN-TOKEN-SECRET-VALUE';
const PAGE_TOKEN = 'PAGE-TOKEN-SECRET-VALUE';
const PAGE_ID = '10900000000000';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const CAPTION = 'A caption for the Page';
const IMAGE = {
  url: 'https://app.test/media/abc',
  publiclyReachable: true,
  width: 1200,
  height: 800,
};

let organisationId: string;
let workspaceId: string;
let brandId: string;
let meta: FakeMeta;
let counter = 0;
let logged: string[] = [];

const capturingLogger: Logger = {
  info: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  warn: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  error: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
};

beforeAll(async () => {
  organisationId = await createOrganisation('Facebook Provider Org');
  workspaceId = await createWorkspace(organisationId, 'Facebook Provider Workspace');
  brandId = await createBrand(workspaceId, 'Facebook Provider Brand');
});

beforeEach(() => {
  meta = new FakeMeta();
  logged = [];
});

interface AccountOptions {
  readonly status?: ConnectionStatus;
  readonly expiresAt?: Date | null;
  readonly encryptedWith?: string;
  readonly linked?: boolean;
}

async function makeAccount(options: AccountOptions = {}) {
  counter += 1;
  const connectionId = crypto.randomUUID();
  const ciphertext = await encryptToken(LOGIN_TOKEN, options.encryptedWith ?? SECRET, connectionId);
  const handle = `Provider Page ${counter}`;
  const pageId = `${PAGE_ID}${counter}`;
  const accountId = await withDb((db) => {
    db.insert(schema.metaConnections)
      .values({
        id: connectionId,
        organisationId,
        tokenCiphertext: ciphertext,
        expiresAt:
          options.expiresAt === undefined
            ? new Date(NOW.getTime() + 86_400_000)
            : options.expiresAt,
      })
      .run();
    return db
      .insert(schema.socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform: 'facebook',
        handle,
        connectionStatus: options.status ?? 'connected',
        ...(options.linked === false
          ? {}
          : { platformAccountId: pageId, metaConnectionId: connectionId }),
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
  });
  return { accountId, connectionId, handle, pageId };
}

const read = (accountId: string) =>
  withDb((db) =>
    db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, accountId)).get(),
  );

const connectionStatus = (connectionId: string) =>
  withDb(
    (db) =>
      db
        .select()
        .from(schema.metaConnections)
        .where(eq(schema.metaConnections.id, connectionId))
        .get()?.status,
  );

/** `null` stands for an app secret that is not set. */
function provider(db: Database, secret: string | null = SECRET): SocialProvider {
  return createFacebookProvider({
    db,
    appSecret: secret ?? undefined,
    graph: createGraphClient({ fetch: meta.fetch }),
    logger: capturingLogger,
    now: () => NOW,
    sleep: () => Promise.resolve(),
  });
}

interface Run {
  readonly outcome: PublishOutcome;
  readonly checkpoints: Array<Record<string, string>>;
}

async function publish(
  account: { accountId: string; handle: string },
  overrides: RequestOverrides = {},
  secret: string | null = SECRET,
): Promise<Run> {
  const checkpoints: Array<Record<string, string>> = [];
  const outcome = await withDb((db) =>
    provider(db, secret).publish({
      variantId: 'variant-1',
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
      ...imagesOf(overrides, IMAGE),
    }),
  );
  return { outcome, checkpoints };
}

function recover(
  account: { accountId: string; handle: string },
  checkpoint: Record<string, string> | null,
  secret: string | null = SECRET,
) {
  return withDb((db) =>
    provider(db, secret).recover({
      variantId: 'variant-1',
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
      checkpoint,
    }),
  );
}

/** Meta handing out the Page's own token. */
function pageToken(pageId: string): void {
  meta.on('GET', pageId, { body: { access_token: PAGE_TOKEN, id: pageId } });
}

const publishing = (kind: 'photo' | 'feed' = 'feed'): Record<string, string> => ({
  stage: 'publishing',
  startedAt: String(NOW.getTime()),
  kind,
});

/** The Page's published posts, as Meta lists them. */
function listing(pageId: string, rows: Array<Record<string, unknown>>): void {
  meta.on('GET', `${pageId}/published_posts`, { body: { data: rows } });
}

const justNow = NOW.toISOString().replace('Z', '+0000');

describe('a photo post', () => {
  it('posts the image address and caption to /photos with the Page token, then reads the address', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/photos`, {
      body: { id: 'photo-1', post_id: `${account.pageId}_55` },
    });
    meta.on(`GET`, `${account.pageId}_55`, {
      body: { permalink_url: 'https://www.facebook.com/somepage/posts/55' },
    });
    const { outcome, checkpoints } = await publish(account);

    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: `${account.pageId}_55`,
      permalink: 'https://www.facebook.com/somepage/posts/55',
    });
    const photo = meta.callsTo('POST', `${account.pageId}/photos`)[0];
    expect(photo?.params.get('url')).toBe(IMAGE.url);
    expect(photo?.params.get('caption')).toBe(CAPTION);
    expect(photo?.params.has('message')).toBe(false);
    expect(photo?.params.get('access_token')).toBe(PAGE_TOKEN);
    // The Page token is fetched with the login token.
    expect(meta.callsTo('GET', account.pageId)[0]?.params.get('access_token')).toBe(LOGIN_TOKEN);
    expect(meta.callsTo('GET', account.pageId)[0]?.params.get('fields')).toBe('access_token');
    expect(meta.callsTo('POST', `${account.pageId}/feed`)).toHaveLength(0);
    expect(checkpoints).toEqual([
      { stage: 'publishing', startedAt: String(NOW.getTime()), kind: 'photo' },
    ]);
  });

  it('falls back to the photo ID when Meta gives no post_id', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/photos`, { body: { id: 'photo-1' } });
    meta.on('GET', 'photo-1', {
      body: { permalink_url: 'https://www.facebook.com/photo/?fbid=1' },
    });
    expect((await publish(account)).outcome).toMatchObject({
      kind: 'published',
      externalPostId: 'photo-1',
    });
  });
});

describe('a text post', () => {
  it('posts the text to /feed as message', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/feed`, { body: { id: `${account.pageId}_77` } });
    meta.on('GET', `${account.pageId}_77`, {
      body: { permalink_url: 'https://www.facebook.com/somepage/posts/77' },
    });
    const { outcome, checkpoints } = await publish(account, { image: null });
    expect(outcome).toMatchObject({
      kind: 'published',
      externalPostId: `${account.pageId}_77`,
      permalink: 'https://www.facebook.com/somepage/posts/77',
    });
    const feed = meta.callsTo('POST', `${account.pageId}/feed`)[0];
    expect(feed?.params.get('message')).toBe(CAPTION);
    expect(feed?.params.has('url')).toBe(false);
    expect(feed?.params.get('access_token')).toBe(PAGE_TOKEN);
    expect(meta.callsTo('POST', `${account.pageId}/photos`)).toHaveLength(0);
    expect(checkpoints[0]?.['kind']).toBe('feed');
  });

  it('uses the plain facebook.com address when the permalink cannot be read or is not on Facebook', async () => {
    const a = await makeAccount();
    pageToken(a.pageId);
    meta.on('POST', `${a.pageId}/feed`, { body: { id: `${a.pageId}_1` } });
    meta.on('GET', `${a.pageId}_1`, graphError(1, 'Unknown error', { status: 500 }));
    expect((await publish(a, { image: null })).outcome).toEqual({
      kind: 'published',
      externalPostId: `${a.pageId}_1`,
      permalink: `https://www.facebook.com/${a.pageId}_1`,
    });

    const b = await makeAccount();
    pageToken(b.pageId);
    meta.on('POST', `${b.pageId}/feed`, { body: { id: `${b.pageId}_2` } });
    meta.on('GET', `${b.pageId}_2`, { body: { permalink_url: 'https://evil.test/x' } });
    expect((await publish(b, { image: null })).outcome).toMatchObject({
      permalink: `https://www.facebook.com/${b.pageId}_2`,
    });
  });

  it('rejects a post with no text and no image without calling Meta', async () => {
    const account = await makeAccount();
    const { outcome } = await publish(account, { image: null, caption: '  ' });
    expect(outcome).toMatchObject({ kind: 'rejected' });
    expect(meta.calls).toHaveLength(0);
  });
});

describe('the Page access token', () => {
  it('uses the login token when Meta returns no Page token', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, { body: { id: account.pageId } });
    meta.on('POST', `${account.pageId}/feed`, { body: { id: `${account.pageId}_9` } });
    meta.on('GET', `${account.pageId}_9`, { body: {} });
    expect((await publish(account, { image: null })).outcome.kind).toBe('published');
    expect(meta.callsTo('POST', `${account.pageId}/feed`)[0]?.params.get('access_token')).toBe(
      LOGIN_TOKEN,
    );
  });

  it('uses the login token when the Page token request is refused for another reason', async () => {
    for (const reply of [
      graphError(100, 'Tried accessing nonexisting field (access_token)'),
      graphError(200, 'Requires pages_show_list permission'),
    ]) {
      meta = new FakeMeta();
      const account = await makeAccount();
      meta.on('GET', account.pageId, reply);
      meta.on('POST', `${account.pageId}/feed`, { body: { id: `${account.pageId}_9` } });
      meta.on('GET', `${account.pageId}_9`, { body: {} });
      expect((await publish(account, { image: null })).outcome.kind).toBe('published');
      expect(meta.callsTo('POST', `${account.pageId}/feed`)[0]?.params.get('access_token')).toBe(
        LOGIN_TOKEN,
      );
    }
  });

  it('asks to reconnect when the login token is refused while fetching it', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, graphError(190, 'Session has expired'));
    const { outcome, checkpoints } = await publish(account);
    expect(outcome.kind).toBe('not_connected');
    expect(await connectionStatus(account.connectionId)).toBe('needs_attention');
    expect(checkpoints).toHaveLength(0);
    expect(meta.calls).toHaveLength(1);
  });

  it('tries again later when Meta is limiting requests or failing while fetching it', async () => {
    for (const reply of [
      graphError(4, 'Application request limit reached'),
      graphError(2, 'Service temporarily unavailable', { status: 503 }),
      { throws: 'timeout' as const },
    ]) {
      meta = new FakeMeta();
      const account = await makeAccount();
      meta.on('GET', account.pageId, reply);
      const { outcome, checkpoints } = await publish(account);
      expect(outcome.kind).toBe('retry');
      expect(checkpoints).toHaveLength(0);
      expect(meta.callsTo('POST', `${account.pageId}/photos`)).toHaveLength(0);
    }
  });

  it('never stores a Page token', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/feed`, { body: { id: `${account.pageId}_9` } });
    meta.on('GET', `${account.pageId}_9`, { body: {} });
    await publish(account, { image: null });
    const stored = await withDb((db) => ({
      accounts: JSON.stringify(db.select().from(schema.socialAccounts).all()),
      connections: JSON.stringify(db.select().from(schema.metaConnections).all()),
    }));
    expect(stored.accounts).not.toContain(PAGE_TOKEN);
    expect(stored.connections).not.toContain(PAGE_TOKEN);
  });
});

describe('before anything is sent', () => {
  it('is not connected when the account was never linked', async () => {
    const account = await makeAccount({ linked: false, status: 'not_connected' });
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe('not_connected');
    expect(meta.calls).toHaveLength(0);
  });

  it('is not connected, never a crash, when the app secret is missing', async () => {
    const account = await makeAccount();
    const { outcome } = await publish(account, {}, null);
    expect(outcome).toMatchObject({ kind: 'not_connected' });
    expect(meta.calls).toHaveLength(0);
  });

  it('asks to reconnect when the account needs it, or the login has expired or cannot be read', async () => {
    const needs = await makeAccount({ status: 'needs_attention' });
    expect((await publish(needs)).outcome.kind).toBe('not_connected');
    const expired = await makeAccount({ expiresAt: new Date(NOW.getTime() - 1000) });
    expect((await publish(expired)).outcome.kind).toBe('not_connected');
    expect(await connectionStatus(expired.connectionId)).toBe('needs_attention');
    const lost = await makeAccount({ encryptedWith: 'the-old-secret' });
    expect((await publish(lost)).outcome.kind).toBe('not_connected');
    expect(meta.calls).toHaveLength(0);
  });

  it('rejects an image Facebook cannot reach', async () => {
    const account = await makeAccount();
    const { outcome } = await publish(account, {
      image: { url: 'http://x', publiclyReachable: false, width: 1, height: 1 },
    });
    expect(outcome.kind).toBe('rejected');
    expect(meta.calls).toHaveLength(0);
  });
});

describe('errors from the publishing call', () => {
  const cases: Array<[string, ReturnType<typeof graphError>, string]> = [
    [
      'an invalid token',
      graphError(190, 'Error validating access token', { subcode: 463 }),
      'not_connected',
    ],
    ['a token problem with code 102', graphError(102, 'Session key invalid'), 'not_connected'],
    ['permission code 10', graphError(10, 'Application does not have permission'), 'not_connected'],
    ['permission code 200', graphError(200, '(#200) Requires pages_manage_posts'), 'not_connected'],
    ['permission code 283', graphError(283, 'Requires pages_read_engagement'), 'not_connected'],
    ['rate limit 4', graphError(4, 'Application request limit reached'), 'retry'],
    ['rate limit 17', graphError(17, 'User request limit reached'), 'retry'],
    ['rate limit 32', graphError(32, 'Page request limit reached'), 'retry'],
    ['rate limit 341', graphError(341, 'Application limit reached'), 'retry'],
    ['rate limit 613', graphError(613, 'Calls to this api have exceeded the rate limit'), 'retry'],
    ['rate limit 80001', graphError(80001, 'Too many calls'), 'retry'],
    ['HTTP 429', graphError(1999, 'Slow down', { status: 429 }), 'retry'],
    ['a bad image (324)', graphError(324, 'Missing or invalid image file'), 'rejected'],
    ['an invalid parameter (100)', graphError(100, 'Invalid parameter'), 'rejected'],
    [
      'a temporary block (368)',
      graphError(368, 'You are temporarily blocked from posting', {
        userMessage: 'This action was blocked for now.',
      }),
      'rejected',
    ],
  ];

  it.each(cases)(
    'maps %s to %s without asking Facebook what was published',
    async (_name, reply, expected) => {
      const account = await makeAccount();
      pageToken(account.pageId);
      meta.on('POST', `${account.pageId}/photos`, reply);
      const { outcome } = await publish(account);
      expect(outcome.kind).toBe(expected);
      expect(JSON.stringify(outcome)).not.toContain(LOGIN_TOKEN);
      expect(JSON.stringify(outcome)).not.toContain(PAGE_TOKEN);
      expect(meta.callsTo('GET', `${account.pageId}/published_posts`)).toHaveLength(0);
      expect(meta.callsTo('POST', `${account.pageId}/photos`)).toHaveLength(1);
    },
  );

  it('marks only this account, not the login, when a permission is missing, and says what to add', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on(
      'POST',
      `${account.pageId}/feed`,
      graphError(200, '(#200) Requires pages_manage_posts'),
    );
    const { outcome } = await publish(account, { image: null });
    expect(outcome.kind).toBe('not_connected');
    const message = (outcome as { message: string }).message;
    expect(message).toContain('pages_manage_posts');
    expect(message).toContain('Requires pages_manage_posts');
    expect((await read(account.accountId))?.connectionStatus).toBe('needs_attention');
    expect(await connectionStatus(account.connectionId)).toBe('connected');
  });

  it('marks the login when the token is refused', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/feed`, graphError(190, 'Invalid OAuth access token.'));
    expect((await publish(account, { image: null })).outcome.kind).toBe('not_connected');
    expect(await connectionStatus(account.connectionId)).toBe('needs_attention');
    expect((await read(account.accountId))?.connectionStatus).toBe('needs_attention');
  });

  it("shows Meta's own message for a refused post", async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on(
      'POST',
      `${account.pageId}/photos`,
      graphError(324, 'Technical text', { userMessage: 'The photo could not be used.' }),
    );
    const { outcome } = await publish(account);
    expect((outcome as { message: string }).message).toContain('The photo could not be used.');
  });
});

describe('an unclear result', () => {
  const unclear = [
    ['a timeout', { throws: 'timeout' as const }],
    ['a network failure', { throws: 'network' as const }],
    ['a server error', graphError(2, 'Service temporarily unavailable', { status: 503 })],
    ['a transient error', graphError(1, 'An unknown error occurred', { transient: true })],
    ['an answer with no ID', { body: {} }],
  ] as const;

  it.each(unclear)(
    'after %s, a text post found on the Page is reported as published',
    async (_n, reply) => {
      const account = await makeAccount();
      pageToken(account.pageId);
      meta.on('POST', `${account.pageId}/feed`, reply);
      listing(account.pageId, [
        { id: 'older', message: 'Something else', created_time: '2020-01-01T00:00:00+0000' },
        {
          id: `${account.pageId}_88`,
          message: ` ${CAPTION} `,
          created_time: justNow,
          permalink_url: 'https://www.facebook.com/somepage/posts/88',
        },
      ]);
      const { outcome } = await publish(account, { image: null });
      expect(outcome).toEqual({
        kind: 'published',
        externalPostId: `${account.pageId}_88`,
        permalink: 'https://www.facebook.com/somepage/posts/88',
      });
      expect(meta.callsTo('POST', `${account.pageId}/feed`)).toHaveLength(1);
    },
  );

  it('finds a photo post by its caption, and prefers the newest of two matches', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/photos`, { throws: 'timeout' });
    listing(account.pageId, [
      { id: 'a', message: CAPTION, created_time: '2026-12-14T11:59:30+0000' },
      { id: 'b', message: CAPTION, created_time: '2026-12-14T12:00:20+0000' },
    ]);
    expect((await publish(account)).outcome).toMatchObject({
      kind: 'published',
      externalPostId: 'b',
    });
  });

  it('is retried, looking twice, only when nothing at all appeared on the Page since the attempt began', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/photos`, { throws: 'timeout' });
    listing(account.pageId, [
      { id: 'old', message: CAPTION, created_time: '2026-12-14T09:00:00+0000' },
    ]);
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe('retry');
    expect(meta.callsTo('GET', `${account.pageId}/published_posts`)).toHaveLength(2);
    expect(meta.callsTo('POST', `${account.pageId}/photos`)).toHaveLength(1);
  });

  it('for a text post, other posts since the attempt began do not make it uncertain', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/feed`, { throws: 'network' });
    listing(account.pageId, [
      { id: 'x', message: 'Posted by someone else', created_time: justNow },
    ]);
    expect((await publish(account, { image: null })).outcome.kind).toBe('retry');
  });

  it('for a photo post, an unmatched new post means it cannot be told, so it is uncertain', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/photos`, { throws: 'timeout' });
    // Meta may show a photo post without its caption in `message`.
    listing(account.pageId, [{ id: 'x', created_time: justNow }]);
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe('uncertain');
    expect(meta.callsTo('POST', `${account.pageId}/photos`)).toHaveLength(1);
  });

  it('is uncertain when the Page cannot be asked, or answers with something unreadable', async () => {
    for (const reply of [
      { throws: 'timeout' as const },
      graphError(200, 'Requires pages_read_engagement'),
      { body: { nothing: true } },
    ]) {
      meta = new FakeMeta();
      const account = await makeAccount();
      pageToken(account.pageId);
      meta.on('POST', `${account.pageId}/feed`, { throws: 'timeout' });
      meta.on('GET', `${account.pageId}/published_posts`, reply);
      const { outcome } = await publish(account, { image: null });
      expect(outcome.kind).toBe('uncertain');
      expect(meta.callsTo('POST', `${account.pageId}/feed`)).toHaveLength(1);
    }
  });

  it('is uncertain for an empty caption when a new post appeared', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/photos`, { throws: 'timeout' });
    listing(account.pageId, [{ id: 'x', created_time: justNow }]);
    expect((await publish(account, { caption: '' })).outcome.kind).toBe('uncertain');
  });

  it('never sends again on its own', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    meta.on('POST', `${account.pageId}/feed`, { throws: 'timeout' });
    meta.on('GET', `${account.pageId}/published_posts`, { throws: 'timeout' });
    await publish(account, { image: null });
    expect(meta.callsTo('POST', `${account.pageId}/feed`)).toHaveLength(1);
  });
});

describe('recovering an interrupted attempt', () => {
  it('says it was not published when nothing was recorded', async () => {
    const account = await makeAccount();
    expect(await recover(account, null)).toEqual({ kind: 'not_published' });
    expect(meta.calls).toHaveLength(0);
  });

  it('finds the post if Facebook published it', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    listing(account.pageId, [
      {
        id: `${account.pageId}_7`,
        message: CAPTION,
        created_time: justNow,
        permalink_url: 'https://www.facebook.com/somepage/posts/7',
      },
    ]);
    expect(await recover(account, publishing())).toEqual({
      kind: 'published',
      externalPostId: `${account.pageId}_7`,
      permalink: 'https://www.facebook.com/somepage/posts/7',
    });
  });

  it('says it was not published when the Page shows nothing new', async () => {
    const account = await makeAccount();
    pageToken(account.pageId);
    listing(account.pageId, []);
    expect(await recover(account, publishing())).toEqual({ kind: 'not_published' });
  });

  it('is uncertain when a photo post cannot be told apart, when Facebook cannot be asked, or the record is unreadable', async () => {
    const photo = await makeAccount();
    pageToken(photo.pageId);
    listing(photo.pageId, [{ id: 'x', created_time: justNow }]);
    expect((await recover(photo, publishing('photo'))).kind).toBe('uncertain');

    const down = await makeAccount();
    pageToken(down.pageId);
    meta.on('GET', `${down.pageId}/published_posts`, { throws: 'network' });
    expect((await recover(down, publishing())).kind).toBe('uncertain');

    const lost = await makeAccount({ encryptedWith: 'the-old-secret' });
    expect((await recover(lost, publishing())).kind).toBe('uncertain');

    const fine = await makeAccount();
    expect((await recover(fine, { stage: 'publishing' })).kind).toBe('uncertain');
    expect((await recover(fine, { stage: 'surprise', startedAt: '1' })).kind).toBe('uncertain');
  });
});

describe('secrets', () => {
  it('puts no token in a logged line or an outcome, whatever happens', async () => {
    const account = await makeAccount();
    meta.on('GET', account.pageId, graphError(100, `Bad request access_token=${PAGE_TOKEN}`));
    meta.on('POST', `${account.pageId}/feed`, { throws: 'timeout' });
    meta.on('GET', `${account.pageId}/published_posts`, { throws: 'timeout' });
    const { outcome } = await publish(account, { image: null });
    const everything = JSON.stringify(outcome) + logged.join('\n');
    expect(everything).not.toContain(LOGIN_TOKEN);
    expect(everything).not.toContain(PAGE_TOKEN);
  });
});
