import { eq } from 'drizzle-orm';
import { LINKEDIN_SCOPES } from '@sp/contracts';
import type { LinkedinResult } from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { LinkedInError } from './client.js';
import type { LinkedInClient, LinkedInPage } from './client.js';
import type { ConfiguredLinkedin } from './config.js';
import { autoLink, markLinkedAccountsConnected, syncPages } from './pages.js';
import { encryptLinkedinToken } from './token-crypto.js';

const { linkedinConnections } = schema;

export interface ConnectRequest {
  readonly db: Database;
  readonly client: LinkedInClient;
  readonly linkedin: ConfiguredLinkedin;
  readonly logger: Logger;
  readonly now: Date;
  readonly organisationId: string;
  readonly userId: string;
  /** The code from the callback. Already URL-decoded by the router. */
  readonly code: string;
  readonly redirectUri: string;
}

/** The scopes LinkedIn said it granted. It separates them with commas or spaces. */
export function grantedScopes(scope: string): Set<string> {
  return new Set(scope.split(/[\s,]+/).filter((item) => item !== ''));
}

/**
 * Exchanges the login code for tokens, lists the pages the person may post to, encrypts and
 * stores the tokens, records the pages and, on a first connection, links accounts whose name
 * matches a page. Connecting again replaces the stored login in place, so every link stays
 * ("Reconnect" is the same call).
 */
export async function createdConnection(request: ConnectRequest): Promise<LinkedinResult> {
  const { db, client, linkedin, logger, now } = request;
  let tokens;
  try {
    tokens = await client.exchangeCode(linkedin, request.code, request.redirectUri, now);
  } catch (error) {
    logger.warn('LinkedIn did not exchange the login code', {
      status: error instanceof LinkedInError ? (error.httpStatus ?? error.kind) : 'unknown',
    });
    return 'exchange_failed';
  }
  const granted = grantedScopes(tokens.scope);
  // LinkedIn always sends `scope` (authorization code flow page). If it ever sends none, the page
  // listing below is the check.
  if (granted.size > 0 && !LINKEDIN_SCOPES.every((scope) => granted.has(scope))) {
    return 'scope_missing';
  }
  let pages: LinkedInPage[];
  try {
    pages = await client.administeredPages(tokens.accessToken);
  } catch (error) {
    logger.warn('LinkedIn did not list the pages of a login', {
      status: error instanceof LinkedInError ? (error.httpStatus ?? error.kind) : 'unknown',
    });
    if (error instanceof LinkedInError && error.httpStatus === 403) return 'scope_missing';
    return 'exchange_failed';
  }
  if (pages.length === 0) return 'no_pages';

  const existing = db
    .select()
    .from(linkedinConnections)
    .where(eq(linkedinConnections.organisationId, request.organisationId))
    .get();
  const connectionId = existing?.id ?? crypto.randomUUID();
  const access = await encryptLinkedinToken(
    tokens.accessToken,
    linkedin.clientSecret,
    connectionId,
    'access',
  );
  const refresh =
    tokens.refreshToken === null
      ? null
      : await encryptLinkedinToken(
          tokens.refreshToken,
          linkedin.clientSecret,
          connectionId,
          'refresh',
        );
  const values = {
    scopes: tokens.scope,
    accessTokenCiphertext: access,
    accessExpiresAt: tokens.accessExpiresAt,
    refreshTokenCiphertext: refresh,
    refreshExpiresAt: tokens.refreshExpiresAt,
    status: 'connected' as const,
    statusMessage: null,
    pagesCheckedAt: now,
    updatedAt: now,
  };
  if (existing === undefined) {
    db.insert(linkedinConnections)
      .values({
        id: connectionId,
        organisationId: request.organisationId,
        createdBy: request.userId,
        createdAt: now,
        ...values,
      })
      .run();
  } else {
    db.update(linkedinConnections)
      .set(values)
      .where(eq(linkedinConnections.id, connectionId))
      .run();
  }
  syncPages(db, connectionId, pages, now);
  markLinkedAccountsConnected(db, connectionId, now);
  const connection = db
    .select()
    .from(linkedinConnections)
    .where(eq(linkedinConnections.id, connectionId))
    .get();
  // Accounts are matched to pages only when LinkedIn is first connected (or connected again
  // after a disconnect), so a reconnect never undoes a link the person changed by hand.
  const linked =
    connection === undefined || existing !== undefined ? 0 : autoLink(db, connection, now);
  logger.info('LinkedIn login completed', {
    pages: pages.length,
    linked,
    refreshable: tokens.refreshToken !== null,
  });
  return 'connected';
}
