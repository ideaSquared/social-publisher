import { eq, and, ne } from 'drizzle-orm';
import { TIKTOK_SCOPES } from '@sp/contracts';
import type { TiktokResult } from '@sp/contracts';
import type { Database, SocialAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import { isUniqueViolation } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { TiktokClient } from './client.js';
import type { ConfiguredTiktok } from './config.js';
import { factsFromCreator } from './dto.js';
import { encryptTiktokToken } from './token-crypto.js';

const { tiktokConnections, socialAccounts } = schema;

export interface ConnectRequest {
  readonly db: Database;
  readonly client: TiktokClient;
  readonly tiktok: ConfiguredTiktok;
  readonly logger: Logger;
  readonly now: Date;
  readonly account: SocialAccount;
  readonly userId: string;
  /** The code from the callback. Already URL-decoded by the router. */
  readonly code: string;
  readonly redirectUri: string;
}

const REQUIRED_SCOPE = 'video.publish';

/**
 * Exchanges the login code for tokens, reads who the TikTok account is, encrypts and stores the
 * tokens, and links the account. Connecting an account that already has a login replaces it, so
 * "Reconnect" is the same call.
 *
 * The name and @name come from TikTok (user info and creator info). Failing to read them does
 * not fail the login: the tokens work, and the account shows without them.
 */
export async function createdConnection(request: ConnectRequest): Promise<TiktokResult> {
  const { db, client, tiktok, logger, now, account } = request;
  const exchanged = await client.exchangeCode(tiktok, request.code, request.redirectUri);
  if (!exchanged.ok) {
    logger.warn('TikTok did not exchange the login code', {
      accountId: account.id,
      failure: exchanged.failure.kind === 'api' ? exchanged.failure.code : 'unreachable',
    });
    return 'exchange_failed';
  }
  const tokens = exchanged.data;
  if (!tokens.scope.split(',').includes(REQUIRED_SCOPE)) {
    // Without video.publish nothing can be posted. The login is not kept.
    await client.revoke(tiktok, tokens.accessToken);
    return 'scope_missing';
  }

  const [user, creator] = await Promise.all([
    client.userInfo(tokens.accessToken),
    client.creatorInfo(tokens.accessToken),
  ]);
  const nickname =
    (creator.ok && creator.data.nickname !== '' ? creator.data.nickname : undefined) ??
    (user.ok ? user.data.displayName : null) ??
    null;
  const username = creator.ok && creator.data.username !== '' ? creator.data.username : null;

  const taken = db
    .select({ id: tiktokConnections.id })
    .from(tiktokConnections)
    .where(
      and(
        eq(tiktokConnections.openId, tokens.openId),
        ne(tiktokConnections.socialAccountId, account.id),
      ),
    )
    .get();
  if (taken !== undefined) {
    await client.revoke(tiktok, tokens.accessToken);
    return 'already_used';
  }

  const existing = db
    .select()
    .from(tiktokConnections)
    .where(eq(tiktokConnections.socialAccountId, account.id))
    .get();
  const connectionId = existing?.id ?? crypto.randomUUID();
  const [access, refresh] = await Promise.all([
    encryptTiktokToken(tokens.accessToken, tiktok.clientSecret, connectionId, 'access'),
    encryptTiktokToken(tokens.refreshToken, tiktok.clientSecret, connectionId, 'refresh'),
  ]);
  const facts = creator.ok ? factsFromCreator(creator.data) : null;
  try {
    db.transaction((tx) => {
      const values = {
        openId: tokens.openId,
        nickname,
        username,
        scopes: tokens.scope,
        accessTokenCiphertext: access,
        refreshTokenCiphertext: refresh,
        accessExpiresAt: tokens.accessExpiresAt,
        refreshExpiresAt: tokens.refreshExpiresAt,
        status: 'connected' as const,
        statusMessage: null,
        // Kept from before when TikTok could not be asked now.
        ...(facts === null ? {} : { creatorFacts: facts, creatorCheckedAt: now }),
        updatedAt: now,
      };
      if (existing === undefined) {
        tx.insert(tiktokConnections)
          .values({
            id: connectionId,
            socialAccountId: account.id,
            createdBy: request.userId,
            ...values,
            createdAt: now,
          })
          .run();
      } else {
        tx.update(tiktokConnections)
          .set(values)
          .where(eq(tiktokConnections.id, connectionId))
          .run();
      }
      tx.update(socialAccounts)
        .set({
          tiktokConnectionId: connectionId,
          connectionStatus: 'connected',
          // Filled in only when the person left them empty.
          ...(account.profileUrl === null && username !== null
            ? { profileUrl: `https://www.tiktok.com/@${username}` }
            : {}),
          ...(account.displayName === '' && nickname !== null ? { displayName: nickname } : {}),
          updatedAt: now,
        })
        .where(eq(socialAccounts.id, account.id))
        .run();
    });
  } catch (error) {
    if (isUniqueViolation(error)) return 'already_used';
    throw error;
  }
  logger.info('TikTok login completed', {
    accountId: account.id,
    scopes: TIKTOK_SCOPES.length,
    namedByTiktok: username !== null,
  });
  return 'connected';
}
