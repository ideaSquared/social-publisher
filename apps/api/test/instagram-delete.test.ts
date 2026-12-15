import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { INSTAGRAM_DELETE_PERMISSION_MESSAGE } from '@sp/contracts';
import type { ConnectionStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { createGraphClient } from '../src/meta/graph.js';
import { encryptToken } from '../src/meta/token-crypto.js';
import { createInstagramProvider } from '../src/publishing/instagram-provider.js';
import type { RemoveOutcome, SocialProvider } from '../src/publishing/provider.js';
import { FakeMeta, graphError } from './fake-meta.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';

const SECRET = 'provider-test-secret-not-real';
const TOKEN = 'IGQ-SECRET-TOKEN-VALUE';
const IG_ID = '17841000000000042';
const NOW = new Date('2026-12-14T12:00:00.000Z');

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

const connectionOf = (connectionId: string) =>
  withDb((db) => {
    const row = db
      .select()
      .from(schema.metaConnections)
      .where(eq(schema.metaConnections.id, connectionId))
      .get();
    if (row === undefined) throw new Error('No connection');
    return row;
  });

async function remove(
  accountId: string,
  handle: string,
  mediaId = 'media-1',
): Promise<RemoveOutcome> {
  const outcome = await withDb((db) =>
    provider(db).remove?.({
      variantId: 'variant-1',
      account: { id: accountId, platform: 'instagram', handle, connectionStatus: 'connected' },
      externalPostId: mediaId,
      checkpoint: null,
    }),
  );
  if (outcome === undefined) throw new Error('Instagram has no remove');
  return outcome;
}

describe('deleting an Instagram post', () => {
  it('sends DELETE to the media ID and records that deleting works', async () => {
    const { accountId, connectionId, handle } = await makeAccount();
    meta.on('DELETE', 'media-1', { body: { success: true } });
    expect(await remove(accountId, handle)).toEqual({ kind: 'removed' });
    expect(meta.callsTo('DELETE', 'media-1')).toHaveLength(1);
    const connection = await connectionOf(connectionId);
    expect(connection.instagramDeleteState).toBe('works');
    expect(connection.instagramDeleteCheckedAt).not.toBeNull();
  });

  it('says so, literally, when Meta has not given the app permission, and keeps the login', async () => {
    const { accountId, connectionId, handle } = await makeAccount();
    meta.on(
      'DELETE',
      'media-1',
      graphError(10, 'Application does not have permission for this action', { status: 403 }),
    );
    const outcome = await remove(accountId, handle);
    expect(outcome).toEqual({
      kind: 'permission_refused',
      message: INSTAGRAM_DELETE_PERMISSION_MESSAGE,
    });
    expect((await connectionOf(connectionId)).instagramDeleteState).toBe('refused');
    // The login works: nothing needs connecting again.
    expect((await connectionOf(connectionId)).status).toBe('connected');
    expect(await statusOf(accountId)).toBe('connected');
  });

  it('reads error 3, "capability", as a missing permission too', async () => {
    const { accountId, handle } = await makeAccount();
    meta.on('DELETE', 'media-1', graphError(3, 'Capability or permission needed'));
    expect((await remove(accountId, handle)).kind).toBe('permission_refused');
  });

  it('does not take error 100 / 33 as "gone" while the post can still be read', async () => {
    const { accountId, connectionId, handle } = await makeAccount();
    meta.on('DELETE', 'media-1', graphError(100, 'Unsupported delete request', { subcode: 33 }));
    meta.on('GET', 'media-1', { body: { id: 'media-1' } });
    expect((await remove(accountId, handle)).kind).toBe('permission_refused');
    expect((await connectionOf(connectionId)).instagramDeleteState).toBe('refused');
  });

  it('calls a post gone only when it cannot be read either', async () => {
    const { accountId, connectionId, handle } = await makeAccount();
    meta.on('DELETE', 'media-1', graphError(100, 'Unsupported delete request', { subcode: 33 }));
    meta.on('GET', 'media-1', graphError(100, 'Unsupported get request', { subcode: 33 }));
    expect(await remove(accountId, handle)).toEqual({ kind: 'already_gone' });
    expect((await connectionOf(connectionId)).instagramDeleteState).toBe('unknown');
  });

  it('settles an answer that never came by asking, and says what it does not know', async () => {
    const { accountId, handle } = await makeAccount();
    meta.on('DELETE', 'media-1', { throws: 'timeout' });
    meta.on('GET', 'media-1', graphError(100, 'Unsupported get request', { subcode: 33 }));
    expect(await remove(accountId, handle)).toEqual({ kind: 'removed' });

    meta.on('GET', 'media-1', { body: { id: 'media-1' } });
    const unclear = await remove(accountId, handle);
    expect(unclear.kind).toBe('retry');
  });

  it('needs the login to be made again when the token is rejected', async () => {
    const { accountId, handle } = await makeAccount();
    meta.on('DELETE', 'media-1', graphError(190, 'Error validating access token', { status: 401 }));
    const outcome = await remove(accountId, handle);
    expect(outcome.kind).toBe('not_connected');
    expect(await statusOf(accountId)).toBe('needs_attention');
  });

  it('treats a rate limit as temporary', async () => {
    const { accountId, handle } = await makeAccount();
    meta.on('DELETE', 'media-1', graphError(4, 'Too many calls'));
    expect((await remove(accountId, handle)).kind).toBe('retry');
  });

  it('does not send anything for an account that is not connected', async () => {
    const { accountId, handle } = await makeAccount({ status: 'not_connected' });
    expect((await remove(accountId, handle)).kind).toBe('not_connected');
    expect(meta.calls).toHaveLength(0);
  });
});
