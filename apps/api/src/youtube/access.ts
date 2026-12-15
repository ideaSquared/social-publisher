/**
 * A YouTube account's access token, kept fresh.
 *
 * Google's access token lasts about an hour. The refresh token has no expiry date: it works until
 * the person revokes access, the Google account's admin restricts the app, or it goes unused for
 * six months; with an External app in "Testing" it also ends after 7 days, which an Internal app
 * or an External app "In production" does not have (https://developers.google.com/identity/protocols/oauth2#expiration,
 * https://support.google.com/cloud/answer/15549945). A refresh gives a new access token and
 * normally no new refresh token. It is refreshed before use when under five minutes remain, and
 * once more when YouTube says the token is not valid. Only one refresh per account runs at a
 * time: a second caller waits for the first and uses its result.
 *
 * When Google refuses the refresh for good (`invalid_grant`), the account is marked as needing to
 * be connected again, with a plain message. A temporary failure changes nothing.
 */
import { and, eq } from 'drizzle-orm';
import { YOUTUBE_NOT_CONFIGURED_MESSAGE, YOUTUBE_RECONNECT_MESSAGE } from '@sp/contracts';
import type { Database, YoutubeConnection } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import type { YoutubeClient, YoutubeReply } from './client.js';
import type { ConfiguredYoutube } from './config.js';
import {
  YOUTUBE_CLIENT_REFUSED_MESSAGE,
  isAuthFailure,
  isClientRefused,
  isGrantGone,
} from './messages.js';
import { decryptYoutubeToken, encryptYoutubeToken } from './token-crypto.js';

const { youtubeConnections, socialAccounts } = schema;

/** A token with less than this left is refreshed before it is used. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** A login not used for this long is refreshed by the housekeeping, so Google never sees it as unused for six months. */
export const KEEP_ALIVE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const UNREADABLE_MESSAGE =
  'The stored YouTube login can no longer be read, because the YouTube client secret has changed. Connect this account to YouTube again.';

export type NoAccess =
  /** Definitely cannot be used until the person connects the account again (or the secret is set). */
  | { readonly kind: 'not_connected'; readonly message: string }
  /** A temporary problem: nothing is wrong with the login. */
  | { readonly kind: 'retry'; readonly message: string };

type Obtained = NoAccess | { readonly kind: 'ok'; readonly accessToken: string };

export type WithToken<T> = { readonly kind: 'reply'; readonly reply: YoutubeReply<T> } | NoAccess;

export interface YoutubeAccessDeps {
  readonly db: Database;
  readonly client: YoutubeClient;
  /** The ID and secret, or undefined when they are not set. Read on every call. */
  readonly youtube: () => ConfiguredYoutube | undefined;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface YoutubeAccess {
  /** Calls YouTube with the account's token, refreshing it first if needed, and once more if YouTube refuses it. */
  withToken<T>(
    accountId: string,
    call: (accessToken: string) => Promise<YoutubeReply<T>>,
  ): Promise<WithToken<T>>;
  /** Refreshes the login of every connected account that has not been used for a month. */
  refreshDue(): Promise<number>;
}

export function getYoutubeConnectionFor(
  db: Database,
  accountId: string,
): YoutubeConnection | undefined {
  return db
    .select()
    .from(youtubeConnections)
    .where(eq(youtubeConnections.socialAccountId, accountId))
    .get();
}

/** Marks the connection, and its account, as needing to be connected again. */
export function markYoutubeNeedsAttention(
  db: Database,
  connection: Pick<YoutubeConnection, 'id' | 'socialAccountId'>,
  message: string,
  now: Date,
): void {
  db.update(youtubeConnections)
    .set({ status: 'needs_attention', statusMessage: message, updatedAt: now })
    .where(eq(youtubeConnections.id, connection.id))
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

export function createYoutubeAccess(deps: YoutubeAccessDeps): YoutubeAccess {
  const { db, client, logger } = deps;
  const now = (): Date => deps.now?.() ?? new Date();
  const refreshing = new Map<string, Promise<Obtained>>();

  async function refreshNow(
    youtube: ConfiguredYoutube,
    connection: YoutubeConnection,
  ): Promise<Obtained> {
    let refreshToken: string;
    try {
      refreshToken = await decryptYoutubeToken(
        connection.refreshTokenCiphertext,
        youtube.clientSecret,
        connection.id,
        'refresh',
      );
    } catch {
      markYoutubeNeedsAttention(db, connection, UNREADABLE_MESSAGE, now());
      return { kind: 'not_connected', message: UNREADABLE_MESSAGE };
    }
    const reply = await client.refresh(youtube, refreshToken);
    if (!reply.ok) {
      if (isClientRefused(reply.failure)) {
        // The app's own credentials are wrong. Connecting again would not help, so the account is
        // left as it is and the post waits for the setting to be fixed.
        logger.error('Google refused the YouTube client credentials', {
          accountId: connection.socialAccountId,
        });
        return { kind: 'not_connected', message: YOUTUBE_CLIENT_REFUSED_MESSAGE };
      }
      if (!isGrantGone(reply.failure)) {
        return { kind: 'retry', message: 'Google could not be reached to refresh the login.' };
      }
      // `invalid_grant`: Google will not accept this refresh token again.
      logger.warn('Google refused to refresh a YouTube login', {
        accountId: connection.socialAccountId,
        code: reply.failure.kind === 'api' ? reply.failure.code : 'unreachable',
      });
      markYoutubeNeedsAttention(db, connection, YOUTUBE_RECONNECT_MESSAGE, now());
      return { kind: 'not_connected', message: YOUTUBE_RECONNECT_MESSAGE };
    }
    const tokens = reply.data;
    const access = await encryptYoutubeToken(
      tokens.accessToken,
      youtube.clientSecret,
      connection.id,
      'access',
    );
    // Google normally sends no new refresh token; when it does, the new one is kept.
    const refresh =
      tokens.refreshToken === null
        ? undefined
        : await encryptYoutubeToken(
            tokens.refreshToken,
            youtube.clientSecret,
            connection.id,
            'refresh',
          );
    db.update(youtubeConnections)
      .set({
        accessTokenCiphertext: access,
        ...(refresh === undefined ? {} : { refreshTokenCiphertext: refresh }),
        accessExpiresAt: tokens.accessExpiresAt,
        status: 'connected',
        statusMessage: null,
        updatedAt: now(),
      })
      .where(eq(youtubeConnections.id, connection.id))
      .run();
    return { kind: 'ok', accessToken: tokens.accessToken };
  }

  /** The token to use: the stored one, or a fresh one. Only one refresh per account runs at a time. */
  async function obtain(accountId: string, force: boolean): Promise<Obtained> {
    const youtube = deps.youtube();
    if (youtube === undefined) {
      return { kind: 'not_connected', message: YOUTUBE_NOT_CONFIGURED_MESSAGE };
    }
    const connection = getYoutubeConnectionFor(db, accountId);
    if (connection === undefined) {
      return {
        kind: 'not_connected',
        message: 'This YouTube account is not connected. Connect it to YouTube first.',
      };
    }
    if (connection.status !== 'connected') {
      return {
        kind: 'not_connected',
        message: connection.statusMessage ?? YOUTUBE_RECONNECT_MESSAGE,
      };
    }
    const fresh = connection.accessExpiresAt.getTime() - now().getTime() > REFRESH_MARGIN_MS;
    if (fresh && !force) {
      try {
        const accessToken = await decryptYoutubeToken(
          connection.accessTokenCiphertext,
          youtube.clientSecret,
          connection.id,
          'access',
        );
        return { kind: 'ok', accessToken };
      } catch {
        markYoutubeNeedsAttention(db, connection, UNREADABLE_MESSAGE, now());
        return { kind: 'not_connected', message: UNREADABLE_MESSAGE };
      }
    }
    const running = refreshing.get(connection.id);
    if (running !== undefined) return running;
    const started = refreshNow(youtube, connection).finally(() => refreshing.delete(connection.id));
    refreshing.set(connection.id, started);
    return started;
  }

  return {
    async withToken<T>(
      accountId: string,
      call: (accessToken: string) => Promise<YoutubeReply<T>>,
    ): Promise<WithToken<T>> {
      const first = await obtain(accountId, false);
      if (first.kind !== 'ok') return first;
      const reply = await call(first.accessToken);
      if (reply.ok || !isAuthFailure(reply.failure)) return { kind: 'reply', reply };
      // Google says the token is not valid although it had not expired: refresh once, then try again.
      const second = await obtain(accountId, true);
      if (second.kind !== 'ok') return second;
      return { kind: 'reply', reply: await call(second.accessToken) };
    },

    async refreshDue() {
      const rows = db
        .select()
        .from(youtubeConnections)
        .where(eq(youtubeConnections.status, 'connected'))
        .all();
      let count = 0;
      for (const row of rows) {
        if (now().getTime() - row.updatedAt.getTime() < KEEP_ALIVE_AFTER_MS) continue;
        const result = await obtain(row.socialAccountId, true);
        if (result.kind === 'ok') count += 1;
      }
      return count;
    },
  };
}
