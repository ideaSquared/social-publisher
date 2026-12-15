/**
 * A TikTok account's access token, kept fresh.
 *
 * The access token lasts 2 hours and the refresh token 180 days; a refresh returns a different
 * refresh token that must be stored every time, and a replaced one stops working
 * (https://developers.tiktok.com/doc/oauth-user-access-token-management). So a refresh is the one
 * thing that must never run twice at once for one account: a second caller waits for the first and
 * uses its result. The token is refreshed before use when under five minutes remain, and once more
 * when TikTok says the access token is invalid.
 *
 * When TikTok refuses the refresh for good, the account is marked as needing to be connected
 * again, with a plain message. A temporary failure changes nothing.
 */
import { and, eq } from 'drizzle-orm';
import { TIKTOK_NOT_CONFIGURED_MESSAGE, TIKTOK_RECONNECT_MESSAGE } from '@sp/contracts';
import type { Database, TiktokConnection } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import type { TiktokClient, TiktokReply } from './client.js';
import type { ConfiguredTiktok } from './config.js';
import { decryptTiktokToken, encryptTiktokToken } from './token-crypto.js';

const { tiktokConnections, socialAccounts } = schema;

/** A token with less than this left is refreshed before it is used. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;

const UNREADABLE_MESSAGE =
  'The stored TikTok login can no longer be read, because the TikTok client secret has changed. Connect this account to TikTok again.';

export type NoAccess =
  /** Definitely cannot be used until the person connects the account again (or the secret is set). */
  | { readonly kind: 'not_connected'; readonly message: string }
  /** A temporary problem: nothing is wrong with the login. */
  | { readonly kind: 'retry'; readonly message: string };

export type WithToken<T> = { readonly kind: 'reply'; readonly reply: TiktokReply<T> } | NoAccess;

export interface TiktokAccessDeps {
  readonly db: Database;
  readonly client: TiktokClient;
  /** The key and secret, or undefined when the secret is not set. Read on every call. */
  readonly tiktok: () => ConfiguredTiktok | undefined;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface TiktokAccess {
  /** Calls TikTok with the account's token, refreshing it first if needed, and once more if TikTok refuses it. */
  withToken<T>(
    accountId: string,
    call: (accessToken: string) => Promise<TiktokReply<T>>,
  ): Promise<WithToken<T>>;
  /** Refreshes the token of every connected account whose refresh token is running out. */
  refreshDue(): Promise<number>;
}

export function getTiktokConnectionFor(
  db: Database,
  accountId: string,
): TiktokConnection | undefined {
  return db
    .select()
    .from(tiktokConnections)
    .where(eq(tiktokConnections.socialAccountId, accountId))
    .get();
}

/** Marks the connection, and its account, as needing to be connected again. */
export function markTiktokNeedsAttention(
  db: Database,
  connection: Pick<TiktokConnection, 'id' | 'socialAccountId'>,
  message: string,
  now: Date,
): void {
  db.update(tiktokConnections)
    .set({ status: 'needs_attention', statusMessage: message, updatedAt: now })
    .where(eq(tiktokConnections.id, connection.id))
    .run();
  db.update(socialAccounts)
    .set({ connectionStatus: 'needs_attention', updatedAt: now })
    .where(
      and(
        eq(socialAccounts.id, connection.socialAccountId),
        eq(socialAccounts.connectionStatus, 'connected'),
      ),
    )
    .run();
}

export function createTiktokAccess(deps: TiktokAccessDeps): TiktokAccess {
  const { db, client, logger } = deps;
  const now = (): Date => deps.now?.() ?? new Date();
  const refreshing = new Map<
    string,
    Promise<NoAccess | { readonly kind: 'ok'; readonly accessToken: string }>
  >();

  async function refreshNow(
    tiktok: ConfiguredTiktok,
    connection: TiktokConnection,
  ): Promise<NoAccess | { readonly kind: 'ok'; readonly accessToken: string }> {
    let refreshToken: string;
    try {
      refreshToken = await decryptTiktokToken(
        connection.refreshTokenCiphertext,
        tiktok.clientSecret,
        connection.id,
        'refresh',
      );
    } catch {
      markTiktokNeedsAttention(db, connection, UNREADABLE_MESSAGE, now());
      return { kind: 'not_connected', message: UNREADABLE_MESSAGE };
    }
    if (connection.refreshExpiresAt.getTime() <= now().getTime()) {
      markTiktokNeedsAttention(db, connection, TIKTOK_RECONNECT_MESSAGE, now());
      return { kind: 'not_connected', message: TIKTOK_RECONNECT_MESSAGE };
    }
    const reply = await client.refresh(tiktok, refreshToken);
    if (!reply.ok) {
      if (reply.failure.kind === 'unreachable' || reply.failure.httpStatus >= 500) {
        return { kind: 'retry', message: 'TikTok could not be reached to refresh the login.' };
      }
      // 4xx: TikTok will not accept this refresh token again.
      logger.warn('TikTok refused to refresh a login', {
        accountId: connection.socialAccountId,
        code: reply.failure.code,
      });
      markTiktokNeedsAttention(db, connection, TIKTOK_RECONNECT_MESSAGE, now());
      return { kind: 'not_connected', message: TIKTOK_RECONNECT_MESSAGE };
    }
    const tokens = reply.data;
    const [access, refresh] = await Promise.all([
      encryptTiktokToken(tokens.accessToken, tiktok.clientSecret, connection.id, 'access'),
      encryptTiktokToken(tokens.refreshToken, tiktok.clientSecret, connection.id, 'refresh'),
    ]);
    // The new refresh token replaces the old one, which TikTok no longer accepts.
    db.update(tiktokConnections)
      .set({
        accessTokenCiphertext: access,
        refreshTokenCiphertext: refresh,
        accessExpiresAt: tokens.accessExpiresAt,
        refreshExpiresAt: tokens.refreshExpiresAt,
        scopes: tokens.scope === '' ? connection.scopes : tokens.scope,
        status: 'connected',
        statusMessage: null,
        updatedAt: now(),
      })
      .where(eq(tiktokConnections.id, connection.id))
      .run();
    return { kind: 'ok', accessToken: tokens.accessToken };
  }

  /** The token to use: the stored one, or a fresh one. Only one refresh per account runs at a time. */
  async function obtain(
    accountId: string,
    force: boolean,
  ): Promise<NoAccess | { readonly kind: 'ok'; readonly accessToken: string }> {
    const tiktok = deps.tiktok();
    if (tiktok === undefined) {
      return { kind: 'not_connected', message: TIKTOK_NOT_CONFIGURED_MESSAGE };
    }
    const connection = getTiktokConnectionFor(db, accountId);
    if (connection === undefined) {
      return {
        kind: 'not_connected',
        message: 'This TikTok account is not connected. Connect it to TikTok first.',
      };
    }
    if (connection.status !== 'connected') {
      return {
        kind: 'not_connected',
        message: connection.statusMessage ?? TIKTOK_RECONNECT_MESSAGE,
      };
    }
    const fresh = connection.accessExpiresAt.getTime() - now().getTime() > REFRESH_MARGIN_MS;
    if (fresh && !force) {
      try {
        const accessToken = await decryptTiktokToken(
          connection.accessTokenCiphertext,
          tiktok.clientSecret,
          connection.id,
          'access',
        );
        return { kind: 'ok', accessToken };
      } catch {
        markTiktokNeedsAttention(db, connection, UNREADABLE_MESSAGE, now());
        return { kind: 'not_connected', message: UNREADABLE_MESSAGE };
      }
    }
    const running = refreshing.get(connection.id);
    if (running !== undefined) return running;
    const started = refreshNow(tiktok, connection).finally(() => refreshing.delete(connection.id));
    refreshing.set(connection.id, started);
    return started;
  }

  return {
    async withToken<T>(
      accountId: string,
      call: (accessToken: string) => Promise<TiktokReply<T>>,
    ): Promise<WithToken<T>> {
      const first = await obtain(accountId, false);
      if (first.kind !== 'ok') return first;
      const reply = await call(first.accessToken);
      if (
        reply.ok ||
        reply.failure.kind !== 'api' ||
        reply.failure.code !== 'access_token_invalid'
      ) {
        return { kind: 'reply', reply };
      }
      // TikTok says the token is invalid although it had not expired: refresh once, then try again.
      const second = await obtain(accountId, true);
      if (second.kind !== 'ok') return second;
      return { kind: 'reply', reply: await call(second.accessToken) };
    },

    async refreshDue() {
      // A login nobody uses would otherwise run out after 180 days. Refreshing keeps it alive.
      const soon = new Date(now().getTime() + 30 * 24 * 60 * 60 * 1000);
      const rows = db
        .select()
        .from(tiktokConnections)
        .where(eq(tiktokConnections.status, 'connected'))
        .all();
      let count = 0;
      for (const row of rows) {
        if (row.refreshExpiresAt.getTime() > soon.getTime()) continue;
        // Not more than once a day, even if TikTok does not extend the refresh token's life
        // when it is refreshed (UNVERIFIED: the page says only that a new token is returned).
        if (now().getTime() - row.updatedAt.getTime() < 24 * 60 * 60 * 1000) continue;
        const result = await obtain(row.socialAccountId, true);
        if (result.kind === 'ok') count += 1;
      }
      return count;
    },
  };
}
