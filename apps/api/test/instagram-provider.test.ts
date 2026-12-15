import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import { createInstagramProvider } from '../src/publishing/instagram-provider.js';
import type { PublishOutcome, SocialProvider } from '../src/publishing/provider.js';
import { FakeMeta, graphError } from './fake-meta.js';
import { imagesOf } from './publish-request.js';
import type { RequestOverrides } from './publish-request.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';

const SECRET = 'provider-test-secret-not-real';
const TOKEN = 'IGQ-SECRET-TOKEN-VALUE';
const IG_ID = '17841000000000042';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const CAPTION = 'A caption for the test';

let organisationId: string;
let workspaceId: string;
let brandId: string;
let meta: FakeMeta;
let counter = 0;

beforeAll(async () => {
  organisationId = await createOrganisation('Provider Org');
  workspaceId = await createWorkspace(organisationId, 'Provider Workspace');
  brandId = await createBrand(workspaceId, 'Provider Brand');
});

beforeEach(() => {
  meta = new FakeMeta();
});

interface AccountOptions {
  readonly status?: ConnectionStatus;
  readonly expiresAt?: Date | null;
  readonly encryptedWith?: string;
  readonly linked?: boolean;
}

async function makeAccount(
  options: AccountOptions = {},
): Promise<{ accountId: string; connectionId: string; handle: string }> {
  counter += 1;
  const connectionId = crypto.randomUUID();
  const ciphertext = await encryptToken(TOKEN, options.encryptedWith ?? SECRET, connectionId);
  const handle = `provider_${counter}`;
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
        platform: 'instagram',
        handle,
        connectionStatus: options.status ?? 'connected',
        ...(options.linked === false
          ? {}
          : { platformAccountId: `${IG_ID}${counter}`, metaConnectionId: connectionId }),
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
  });
  return { accountId, connectionId, handle };
}

const igIdOf = (accountId: string): Promise<string> =>
  withDb(
    (db) =>
      db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, accountId)).get()
        ?.platformAccountId ?? '',
  );

const statusOf = (accountId: string): Promise<ConnectionStatus | undefined> =>
  withDb(
    (db) =>
      db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, accountId)).get()
        ?.connectionStatus,
  );

/** `null` stands for an app secret that is not set. */
function provider(db: Database, secret: string | null = SECRET): SocialProvider {
  return createInstagramProvider({
    db,
    appSecret: secret ?? undefined,
    graph: createGraphClient({ fetch: meta.fetch }),
    logger: silentLogger,
    now: () => NOW,
    sleep: () => Promise.resolve(),
    maxPolls: 4,
  });
}

interface Run {
  readonly outcome: PublishOutcome;
  readonly checkpoints: Array<Record<string, string>>;
}

async function publish(
  accountId: string,
  handle: string,
  overrides: RequestOverrides = {},
  secret: string | null = SECRET,
): Promise<Run> {
  const checkpoints: Array<Record<string, string>> = [];
  const outcome = await withDb((db) =>
    provider(db, secret).publish({
      variantId: 'variant-1',
      account: { id: accountId, platform: 'instagram', handle, connectionStatus: 'connected' },
      caption: CAPTION,
      checkpoint: null,
      saveCheckpoint: (checkpoint) => {
        checkpoints.push({ ...checkpoint });
        return Promise.resolve();
      },
      ...imagesOf(overrides, {
        url: 'https://app.test/media/abc',
        publiclyReachable: true,
        width: 1080,
        height: 1350,
      }),
    }),
  );
  return { outcome, checkpoints };
}

function recover(
  accountId: string,
  handle: string,
  checkpoint: Record<string, string> | null,
  secret: string | null = SECRET,
) {
  return withDb((db) =>
    provider(db, secret).recover({
      variantId: 'variant-1',
      account: { id: accountId, platform: 'instagram', handle, connectionStatus: 'connected' },
      caption: CAPTION,
      image: null,
      images: [],
      video: null,
      checkpoint,
    }),
  );
}

/** Meta answering every step of a normal publish. */
function happyMeta(accountIgId: string): void {
  meta
    .on('GET', `${accountIgId}/content_publishing_limit`, {
      body: { data: [{ quota_usage: 3, config: { quota_total: 50, quota_duration: 86400 } }] },
    })
    .on('POST', `${accountIgId}/media`, { body: { id: 'container-1' } })
    .on('GET', 'container-1', { body: { status_code: 'FINISHED' } })
    .on('POST', `${accountIgId}/media_publish`, { body: { id: 'media-1' } })
    .on('GET', 'media-1', { body: { permalink: 'https://www.instagram.com/p/abc/' } });
}

describe('publishing', () => {
  it('creates, waits for, publishes and reads the address, saving a checkpoint before each risky step', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    const { outcome, checkpoints } = await publish(accountId, handle);

    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: 'media-1',
      permalink: 'https://www.instagram.com/p/abc/',
    });
    expect(meta.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET ${ig}/content_publishing_limit`,
      `POST ${ig}/media`,
      'GET container-1',
      `POST ${ig}/media_publish`,
      'GET media-1',
    ]);
    const create = meta.callsTo('POST', `${ig}/media`)[0];
    expect(create?.params.get('image_url')).toBe('https://app.test/media/abc');
    expect(create?.params.get('caption')).toBe(CAPTION);
    expect(create?.params.get('access_token')).toBe(TOKEN);
    expect(meta.callsTo('POST', `${ig}/media_publish`)[0]?.params.get('creation_id')).toBe(
      'container-1',
    );
    expect(checkpoints.map((c) => c['stage'])).toEqual(['creating', 'container', 'publishing']);
    expect(checkpoints[2]?.['containerId']).toBe('container-1');
  });

  it('still succeeds when the address cannot be read', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    meta.on('GET', 'media-1', graphError(1, 'Unknown error', { status: 500 }));
    const { outcome } = await publish(accountId, handle);
    expect(outcome).toEqual({ kind: 'published', externalPostId: 'media-1', permalink: undefined });
  });

  it('waits while Instagram is processing the image', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    let polls = 0;
    meta.on('GET', 'container-1', () => {
      polls += 1;
      return { body: { status_code: polls < 3 ? 'IN_PROGRESS' : 'FINISHED' } };
    });
    expect((await publish(accountId, handle)).outcome.kind).toBe('published');
    expect(polls).toBe(3);
  });

  it('asks to try again later when processing never finishes', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    meta.on('GET', 'container-1', { body: { status_code: 'IN_PROGRESS' } });
    const { outcome } = await publish(accountId, handle);
    expect(outcome.kind).toBe('retry');
    expect(meta.callsTo('POST', `${ig}/media_publish`)).toHaveLength(0);
  });

  it('rejects, with Instagram detail, an image it could not process', async () => {
    const { accountId, handle } = await makeAccount();
    happyMeta(await igIdOf(accountId));
    meta.on('GET', 'container-1', {
      body: { status_code: 'ERROR', status: 'Error: aspect ratio not supported' },
    });
    const { outcome } = await publish(accountId, handle);
    expect(outcome).toMatchObject({ kind: 'rejected' });
    expect((outcome as { message: string }).message).toContain('aspect ratio not supported');
  });
});

describe('before anything is sent', () => {
  it('is not connected when the account was never linked', async () => {
    const { accountId, handle } = await makeAccount({ linked: false, status: 'not_connected' });
    const { outcome } = await publish(accountId, handle);
    expect(outcome.kind).toBe('not_connected');
    expect(meta.calls).toHaveLength(0);
  });

  it('is not connected, never a crash, when the app secret is missing', async () => {
    const { accountId, handle } = await makeAccount();
    const { outcome } = await publish(accountId, handle, {}, null);
    expect(outcome).toMatchObject({ kind: 'not_connected' });
    expect((outcome as { message: string }).message).toContain('app secret is not configured');
    expect(meta.calls).toHaveLength(0);
  });

  it('asks to reconnect when the account needs it, or the login has expired', async () => {
    const needs = await makeAccount({ status: 'needs_attention' });
    expect((await publish(needs.accountId, needs.handle)).outcome.kind).toBe('not_connected');
    const expired = await makeAccount({ expiresAt: new Date(NOW.getTime() - 1000) });
    expect((await publish(expired.accountId, expired.handle)).outcome.kind).toBe('not_connected');
    expect(await statusOf(expired.accountId)).toBe('needs_attention');
    expect(meta.calls).toHaveLength(0);
  });

  it('asks to reconnect when the stored token cannot be read after the secret changed', async () => {
    const { accountId, handle } = await makeAccount({ encryptedWith: 'the-old-secret' });
    const { outcome } = await publish(accountId, handle);
    expect(outcome.kind).toBe('not_connected');
    expect(await statusOf(accountId)).toBe('needs_attention');
    expect(meta.calls).toHaveLength(0);
  });

  it('rejects a post with no image, or an image Instagram cannot reach', async () => {
    const { accountId, handle } = await makeAccount();
    expect((await publish(accountId, handle, { image: null })).outcome.kind).toBe('rejected');
    const unreachable = await publish(accountId, handle, {
      image: { url: 'http://x', publiclyReachable: false, width: 1, height: 1 },
    });
    expect(unreachable.outcome.kind).toBe('rejected');
    expect(meta.calls).toHaveLength(0);
  });

  it('waits when the daily limit is full, with a plain message', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    meta.on('GET', `${ig}/content_publishing_limit`, {
      body: { data: [{ quota_usage: 50, config: { quota_total: 50, quota_duration: 86400 } }] },
    });
    const { outcome, checkpoints } = await publish(accountId, handle);
    expect(outcome.kind).toBe('retry');
    expect((outcome as { message: string }).message).toContain('limit');
    expect(meta.callsTo('POST', `${ig}/media`)).toHaveLength(0);
    expect(checkpoints).toHaveLength(0);
  });

  it('carries on when the limit check itself is refused for another reason', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    meta.on('GET', `${ig}/content_publishing_limit`, graphError(100, 'Unsupported get request.'));
    expect((await publish(accountId, handle)).outcome.kind).toBe('published');
  });
});

describe('errors while creating the upload', () => {
  const cases: Array<
    [string, ReturnType<typeof graphError> | { throws: 'network' | 'timeout' }, string]
  > = [
    [
      'an invalid token',
      graphError(190, 'Error validating access token: Session has expired', { subcode: 463 }),
      'not_connected',
    ],
    [
      'a missing permission',
      graphError(10, 'Application does not have permission for this action'),
      'not_connected',
    ],
    ['a rate limit', graphError(4, 'Application request limit reached'), 'retry'],
    [
      'an Instagram rate limit',
      graphError(80002, 'Too many calls to this Instagram account'),
      'retry',
    ],
    ['a server error', graphError(2, 'Service temporarily unavailable', { status: 503 }), 'retry'],
    ['a timeout', { throws: 'timeout' }, 'retry'],
    ['a network failure', { throws: 'network' }, 'retry'],
    [
      'a content error',
      graphError(9004, 'Only photo or video can be accepted as media type.', {
        userMessage: 'The image could not be downloaded.',
      }),
      'rejected',
    ],
  ];

  it.each(cases)('maps %s to %s', async (_name, reply, expected) => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    meta.on('GET', `${ig}/content_publishing_limit`, { body: { data: [] } });
    meta.on('POST', `${ig}/media`, reply);
    const { outcome } = await publish(accountId, handle);
    expect(outcome.kind).toBe(expected);
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  it('marks the account as needing a new connection when the token is refused', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    meta.on(
      'GET',
      `${ig}/content_publishing_limit`,
      graphError(190, 'Invalid OAuth access token.'),
    );
    const { outcome } = await publish(accountId, handle);
    expect(outcome.kind).toBe('not_connected');
    expect(await statusOf(accountId)).toBe('needs_attention');
  });

  it("shows Instagram's own message for a rejected post", async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    meta.on('GET', `${ig}/content_publishing_limit`, { body: { data: [] } });
    meta.on(
      'POST',
      `${ig}/media`,
      graphError(9004, 'Technical text', { userMessage: 'The image could not be downloaded.' }),
    );
    const { outcome } = await publish(accountId, handle);
    expect((outcome as { message: string }).message).toContain(
      'The image could not be downloaded.',
    );
  });
});

describe('errors while publishing the upload', () => {
  it('maps a refused token or a content error to a definite failure', async () => {
    const a = await makeAccount();
    happyMeta(await igIdOf(a.accountId));
    meta.on(
      'POST',
      `${await igIdOf(a.accountId)}/media_publish`,
      graphError(190, 'Session has expired'),
    );
    expect((await publish(a.accountId, a.handle)).outcome.kind).toBe('not_connected');

    const b = await makeAccount();
    happyMeta(await igIdOf(b.accountId));
    meta.on(
      'POST',
      `${await igIdOf(b.accountId)}/media_publish`,
      graphError(9007, 'The media is not ready for publishing.'),
    );
    expect((await publish(b.accountId, b.handle)).outcome.kind).toBe('rejected');

    const c = await makeAccount();
    happyMeta(await igIdOf(c.accountId));
    meta.on('POST', `${await igIdOf(c.accountId)}/media_publish`, graphError(4, 'Rate limit'));
    expect((await publish(c.accountId, c.handle)).outcome.kind).toBe('retry');
  });

  it('after a timeout, finds the post if Instagram published it', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    meta.on('POST', `${ig}/media_publish`, { throws: 'timeout' });
    let checks = 0;
    meta.on('GET', 'container-1', () => {
      checks += 1;
      return { body: { status_code: checks === 1 ? 'FINISHED' : 'PUBLISHED' } };
    });
    meta.on('GET', `${ig}/media`, {
      body: {
        data: [
          {
            id: 'old',
            caption: 'Something else',
            timestamp: NOW.toISOString(),
            permalink: 'https://x/old',
          },
          {
            id: 'media-9',
            caption: CAPTION,
            timestamp: NOW.toISOString(),
            permalink: 'https://x/9',
          },
        ],
      },
    });
    const { outcome } = await publish(accountId, handle);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: 'media-9',
      permalink: 'https://x/9',
    });
    expect(meta.callsTo('POST', `${ig}/media_publish`)).toHaveLength(1);
  });

  it('after a timeout, retries only when Instagram says the upload is unpublished', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    meta.on('POST', `${ig}/media_publish`, { throws: 'network' });
    const { outcome } = await publish(accountId, handle);
    expect(outcome.kind).toBe('retry');
  });

  it('is uncertain only when it cannot tell', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    happyMeta(ig);
    let checks = 0;
    meta.on('GET', 'container-1', () => {
      checks += 1;
      return checks === 1 ? { body: { status_code: 'FINISHED' } } : { throws: 'timeout' };
    });
    meta.on('POST', `${ig}/media_publish`, { throws: 'timeout' });
    meta.on('GET', `${ig}/media`, graphError(2, 'Service unavailable', { status: 503 }));
    expect((await publish(accountId, handle)).outcome.kind).toBe('uncertain');
  });
});

describe('recovering an interrupted attempt', () => {
  it('says nothing was published when nothing had been sent', async () => {
    const { accountId, handle } = await makeAccount();
    expect(await recover(accountId, handle, null)).toEqual({ kind: 'not_published' });
    expect(await recover(accountId, handle, { stage: 'creating', startedAt: '1' })).toEqual({
      kind: 'not_published',
    });
    expect(
      await recover(accountId, handle, {
        stage: 'container',
        startedAt: '1',
        containerId: 'container-1',
      }),
    ).toEqual({ kind: 'not_published' });
    expect(meta.calls).toHaveLength(0);
  });

  const publishing = (): Record<string, string> => ({
    stage: 'publishing',
    startedAt: String(NOW.getTime() - 60_000),
    containerId: 'container-1',
  });

  it('finds a post that went out', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    meta.on('GET', 'container-1', { body: { status_code: 'PUBLISHED' } });
    meta.on('GET', `${ig}/media`, {
      body: {
        data: [
          {
            id: 'media-7',
            caption: CAPTION,
            timestamp: NOW.toISOString(),
            permalink: 'https://x/7',
          },
        ],
      },
    });
    expect(await recover(accountId, handle, publishing())).toEqual({
      kind: 'published',
      externalPostId: 'media-7',
      permalink: 'https://x/7',
    });
  });

  it('still reports it published when only the container can confirm it', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    meta.on('GET', 'container-1', { body: { status_code: 'PUBLISHED' } });
    meta.on('GET', `${ig}/media`, { body: { data: [] } });
    expect(await recover(accountId, handle, publishing())).toEqual({
      kind: 'published',
      externalPostId: 'container-1',
    });
  });

  it('says it was not published when the upload is still waiting', async () => {
    const { accountId, handle } = await makeAccount();
    meta.on('GET', 'container-1', { body: { status_code: 'FINISHED' } });
    expect(await recover(accountId, handle, publishing())).toEqual({ kind: 'not_published' });
  });

  it('is uncertain when Instagram cannot be asked', async () => {
    const { accountId, handle } = await makeAccount();
    const ig = await igIdOf(accountId);
    meta.on('GET', 'container-1', { throws: 'network' });
    meta.on('GET', `${ig}/media`, { throws: 'network' });
    expect((await recover(accountId, handle, publishing())).kind).toBe('uncertain');
  });

  it('is uncertain when the connection is unusable or the record is unreadable', async () => {
    const lost = await makeAccount({ encryptedWith: 'the-old-secret' });
    expect((await recover(lost.accountId, lost.handle, publishing())).kind).toBe('uncertain');
    const fine = await makeAccount();
    expect((await recover(fine.accountId, fine.handle, { stage: 'publishing' })).kind).toBe(
      'uncertain',
    );
  });
});
