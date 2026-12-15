/**
 * The organisation's LinkedIn login, kept usable, and what an account needs to post with it.
 *
 * LinkedIn's access token lasts 60 days ("Currently, all access tokens are issued with a 60-day
 * lifespan"). "Programmatic refresh tokens are available for a limited set of partners"
 * (https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow); the
 * refresh token page says "all approved Marketing Developer Platform (MDP) partners"
 * (https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens).
 * Whether this app gets one is UNVERIFIED until the first real login, so both cases work:
 *
 * - With a refresh token (valid a year, not extended by use): the access token is refreshed when
 *   fewer than seven days are left, by the hourly housekeeping or before a post. The login ends
 *   when the refresh token does.
 * - Without one: the login ends with the access token. The Accounts page and This week warn seven
 *   days before, and the owner presses Reconnect LinkedIn (LinkedIn skips the consent screen when
 *   the person is still signed in and the token has not expired).
 *
 * An ended login, a refused refresh, or a token LinkedIn no longer accepts marks the connection
 * and every account linked to it as needing reconnection. A temporary failure changes nothing.
 */
import { and, eq } from 'drizzle-orm';
import {
  LINKEDIN_NOT_CONFIGURED_MESSAGE,
  LINKEDIN_PAGE_REFUSED_MESSAGE,
  LINKEDIN_RECONNECT_MESSAGE,
} from '@sp/contracts';
import type { Database, LinkedinConnection, SocialAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { LinkedInError } from './client.js';
import type { LinkedInClient } from './client.js';
import type { ConfiguredLinkedin } from './config.js';
import { decryptLinkedinToken, encryptLinkedinToken } from './token-crypto.js';

const { linkedinConnections, socialAccounts } = schema;

/** With a refresh token, the access token is refreshed when less than this is left. */
export const REFRESH_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

const UNREADABLE_MESSAGE =
  'The stored LinkedIn login can no longer be read, because the LinkedIn client secret has changed. Press Reconnect LinkedIn on the LinkedIn page.';
const CLIENT_REFUSED_MESSAGE =
  'LinkedIn refused the app’s own client ID or secret. Check LINKEDIN_CLIENT_ID and the Worker secret LINKEDIN_CLIENT_SECRET against the LinkedIn app’s Auth tab.';
const NOT_LINKED_MESSAGE =
  'This account is not linked to a LinkedIn page. Link it on the LinkedIn page, or post it by hand.';

/** What publishing needs for one account. Never log it. */
export interface LinkedinCredentials {
  /** `urn:li:organization:123`: a company page or a showcase page. */
  readonly organisationUrn: string;
  readonly accessToken: string;
}

export type LinkedinNoAccess =
  /** Definitely cannot be used until the person reconnects, links the page or sets the secret. */
  | { readonly kind: 'not_connected'; readonly message: string }
  /** A temporary problem: nothing is wrong with the login. */
  | { readonly kind: 'retry'; readonly message: string };

export interface LinkedinAccessDeps {
  readonly db: Database;
  readonly client: LinkedInClient;
  /** The ID and secret, or undefined when they are not set. Read on every call. */
  readonly linkedin: () => ConfiguredLinkedin | undefined;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface LinkedinAccess {
  /** The page and a usable token for an account, refreshing the token first if it can and should. */
  credentials(accountId: string): Promise<LinkedinCredentials | LinkedinNoAccess>;
  /** A usable token for the organisation's login (for listing pages). */
  tokenFor(connection: LinkedinConnection): Promise<string | LinkedinNoAccess>;
  /** Told by the provider when LinkedIn refused the token, or refused the page. */
  reportProblem(accountId: string, problem: 'token' | 'permission'): void;
  /** Refreshes logins that can be, and marks ended ones. Run by the hourly housekeeping. */
  housekeeping(): Promise<{ readonly refreshed: number; readonly ended: number }>;
}

/** When the login stops working unless it is reconnected (or refreshed, with a refresh token). */
export function loginEndsAt(
  connection: Pick<
    LinkedinConnection,
    'accessExpiresAt' | 'refreshTokenCiphertext' | 'refreshExpiresAt'
  >,
): Date {
  if (connection.refreshTokenCiphertext !== null && connection.refreshExpiresAt !== null) {
    return connection.refreshExpiresAt;
  }
  return connection.accessExpiresAt;
}

export function getLinkedinConnection(
  db: Database,
  organisationId: string,
): LinkedinConnection | undefined {
  return db
    .select()
    .from(linkedinConnections)
    .where(eq(linkedinConnections.organisationId, organisationId))
    .get();
}

/** Marks the login, and every account linked to it, as needing reconnection. */
export function markLinkedinNeedsAttention(
  db: Database,
  connectionId: string,
  message: string,
  now: Date,
): void {
  db.transaction((tx) => {
    tx.update(linkedinConnections)
      .set({ status: 'needs_attention', statusMessage: message, updatedAt: now })
      .where(eq(linkedinConnections.id, connectionId))
      .run();
    tx.update(socialAccounts)
      .set({ connectionStatus: 'needs_attention', updatedAt: now })
      .where(
        and(
          eq(socialAccounts.linkedinConnectionId, connectionId),
          eq(socialAccounts.connectionStatus, 'connected'),
        ),
      )
      .run();
  });
}

/** Marks one account: LinkedIn refused this page, while the login itself is fine. */
export function markLinkedinPageRefused(db: Database, accountId: string, now: Date): void {
  db.update(socialAccounts)
    .set({ connectionStatus: 'needs_attention', updatedAt: now })
    .where(
      and(
        eq(socialAccounts.id, accountId),
        eq(socialAccounts.platform, 'linkedin'),
        eq(socialAccounts.connectionStatus, 'connected'),
      ),
    )
    .run();
}

/** Why an account linked to this login cannot post, in words, or null when it can. */
export function linkedinAccountProblem(
  account: Pick<SocialAccount, 'connectionStatus'>,
  connection: Pick<
    LinkedinConnection,
    'status' | 'statusMessage' | 'accessExpiresAt' | 'refreshTokenCiphertext' | 'refreshExpiresAt'
  >,
  now: Date,
): string | null {
  if (connection.status !== 'connected') {
    return connection.statusMessage ?? LINKEDIN_RECONNECT_MESSAGE;
  }
  if (loginEndsAt(connection).getTime() <= now.getTime()) return LINKEDIN_RECONNECT_MESSAGE;
  if (account.connectionStatus === 'needs_attention') return LINKEDIN_PAGE_REFUSED_MESSAGE;
  return null;
}

export function createLinkedinAccess(deps: LinkedinAccessDeps): LinkedinAccess {
  const { db, client, logger } = deps;
  const now = (): Date => deps.now?.() ?? new Date();
  const refreshing = new Map<string, Promise<string | LinkedinNoAccess>>();

  async function refreshNow(
    linkedin: ConfiguredLinkedin,
    connection: LinkedinConnection,
  ): Promise<string | LinkedinNoAccess> {
    const stored = connection.refreshTokenCiphertext;
    if (stored === null) return { kind: 'not_connected', message: LINKEDIN_RECONNECT_MESSAGE };
    let refreshToken: string;
    try {
      refreshToken = await decryptLinkedinToken(
        stored,
        linkedin.clientSecret,
        connection.id,
        'refresh',
      );
    } catch {
      markLinkedinNeedsAttention(db, connection.id, UNREADABLE_MESSAGE, now());
      return { kind: 'not_connected', message: UNREADABLE_MESSAGE };
    }
    try {
      const tokens = await client.refresh(linkedin, refreshToken, now());
      const access = await encryptLinkedinToken(
        tokens.accessToken,
        linkedin.clientSecret,
        connection.id,
        'access',
      );
      const refresh =
        tokens.refreshToken === null
          ? undefined
          : await encryptLinkedinToken(
              tokens.refreshToken,
              linkedin.clientSecret,
              connection.id,
              'refresh',
            );
      db.update(linkedinConnections)
        .set({
          accessTokenCiphertext: access,
          accessExpiresAt: tokens.accessExpiresAt,
          // The refresh token's life is not extended by use; LinkedIn sends what is left.
          ...(refresh === undefined
            ? {}
            : { refreshTokenCiphertext: refresh, refreshExpiresAt: tokens.refreshExpiresAt }),
          updatedAt: now(),
        })
        .where(eq(linkedinConnections.id, connection.id))
        .run();
      return tokens.accessToken;
    } catch (error) {
      if (!(error instanceof LinkedInError) || error.kind !== 'api') {
        return { kind: 'retry', message: 'LinkedIn could not be reached to renew the login.' };
      }
      if (error.httpStatus === 401 || error.oauthError === 'invalid_client') {
        logger.error('LinkedIn refused the client credentials');
        return { kind: 'not_connected', message: CLIENT_REFUSED_MESSAGE };
      }
      if (error.httpStatus !== undefined && error.httpStatus >= 500) {
        return { kind: 'retry', message: 'LinkedIn could not renew the login just now.' };
      }
      // 400 invalid_request: "The provided authorization grant or refresh token is invalid,
      // expired or revoked". Asking again would get the same answer.
      logger.warn('LinkedIn refused to renew the login', { connectionId: connection.id });
      markLinkedinNeedsAttention(db, connection.id, LINKEDIN_RECONNECT_MESSAGE, now());
      return { kind: 'not_connected', message: LINKEDIN_RECONNECT_MESSAGE };
    }
  }

  async function tokenFor(connection: LinkedinConnection): Promise<string | LinkedinNoAccess> {
    const linkedin = deps.linkedin();
    if (linkedin === undefined) {
      return { kind: 'not_connected', message: LINKEDIN_NOT_CONFIGURED_MESSAGE };
    }
    if (connection.status !== 'connected') {
      return {
        kind: 'not_connected',
        message: connection.statusMessage ?? LINKEDIN_RECONNECT_MESSAGE,
      };
    }
    const at = now().getTime();
    if (loginEndsAt(connection).getTime() <= at) {
      markLinkedinNeedsAttention(db, connection.id, LINKEDIN_RECONNECT_MESSAGE, now());
      return { kind: 'not_connected', message: LINKEDIN_RECONNECT_MESSAGE };
    }
    const due =
      connection.refreshTokenCiphertext !== null &&
      connection.accessExpiresAt.getTime() - at < REFRESH_BEFORE_MS;
    if (!due) {
      try {
        return await decryptLinkedinToken(
          connection.accessTokenCiphertext,
          linkedin.clientSecret,
          connection.id,
          'access',
        );
      } catch {
        markLinkedinNeedsAttention(db, connection.id, UNREADABLE_MESSAGE, now());
        return { kind: 'not_connected', message: UNREADABLE_MESSAGE };
      }
    }
    const running = refreshing.get(connection.id);
    if (running !== undefined) return running;
    const started = refreshNow(linkedin, connection).finally(() =>
      refreshing.delete(connection.id),
    );
    refreshing.set(connection.id, started);
    return started;
  }

  return {
    tokenFor,

    async credentials(accountId) {
      const row = db
        .select({ account: socialAccounts, connection: linkedinConnections })
        .from(socialAccounts)
        .leftJoin(
          linkedinConnections,
          eq(linkedinConnections.id, socialAccounts.linkedinConnectionId),
        )
        .where(eq(socialAccounts.id, accountId))
        .get();
      if (deps.linkedin() === undefined) {
        return { kind: 'not_connected', message: LINKEDIN_NOT_CONFIGURED_MESSAGE };
      }
      const connection = row?.connection ?? null;
      const pageId = row?.account.platformAccountId ?? null;
      if (row === undefined || connection === null || pageId === null || !/^\d+$/.test(pageId)) {
        return { kind: 'not_connected', message: NOT_LINKED_MESSAGE };
      }
      if (row.account.connectionStatus === 'needs_attention' && connection.status === 'connected') {
        return { kind: 'not_connected', message: LINKEDIN_PAGE_REFUSED_MESSAGE };
      }
      const token = await tokenFor(connection);
      if (typeof token !== 'string') return token;
      return { organisationUrn: `urn:li:organization:${pageId}`, accessToken: token };
    },

    reportProblem(accountId, problem) {
      const account = db
        .select({ connectionId: socialAccounts.linkedinConnectionId })
        .from(socialAccounts)
        .where(eq(socialAccounts.id, accountId))
        .get();
      if (account === undefined || account.connectionId === null) return;
      if (problem === 'token') {
        markLinkedinNeedsAttention(db, account.connectionId, LINKEDIN_RECONNECT_MESSAGE, now());
      } else {
        markLinkedinPageRefused(db, accountId, now());
      }
    },

    async housekeeping() {
      if (deps.linkedin() === undefined) return { refreshed: 0, ended: 0 };
      const rows = db
        .select()
        .from(linkedinConnections)
        .where(eq(linkedinConnections.status, 'connected'))
        .all();
      let refreshed = 0;
      let ended = 0;
      for (const row of rows) {
        const before = row.accessExpiresAt.getTime();
        const result = await tokenFor(row);
        if (typeof result !== 'string') {
          if (result.kind === 'not_connected') ended += 1;
          continue;
        }
        const after = getLinkedinConnection(db, row.organisationId)?.accessExpiresAt.getTime();
        if (after !== undefined && after !== before) refreshed += 1;
      }
      return { refreshed, ended };
    },
  };
}
