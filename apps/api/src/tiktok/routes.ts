import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { formatAccountName, isPrivateOnly } from '@sp/contracts';
import type { TiktokCreatorInfoResponse, TiktokStatusDto } from '@sp/contracts';
import { getAccountDto } from '../accounts/routes.js';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database, SocialAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, forbidden, notFound, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { AssignmentRefused, refuseWhileActive } from '../meta/assignment.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { getTiktokConnectionFor } from './access.js';
import type { TiktokAccess } from './access.js';
import type { TiktokClient } from './client.js';
import { configuredTiktok } from './config.js';
import type { TiktokConfig } from './config.js';
import { factsFromCreator } from './dto.js';
import { decryptTiktokToken } from './token-crypto.js';
import { explainFailure } from './messages.js';

const { socialAccounts, tiktokConnections } = schema;

export interface TiktokRoutesDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: TiktokConfig;
  readonly client: TiktokClient;
  readonly access: TiktokAccess;
  /** True when the stand-in TikTok is used. */
  readonly mock: boolean;
  readonly now?: () => Date;
}

/**
 * Mounted behind `requireUser`: reading the TikTok account's creator info for the composer, and
 * disconnecting. Connecting is the OAuth route, which runs before the sign-in check.
 */
export function tiktokRoutes(deps: TiktokRoutesDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  function tiktokAccount(accountId: string, userId: string, needsManage: boolean): SocialAccount {
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined ? undefined : getWorkspaceAccess(db, userId, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (needsManage && !access.canManage) throw forbidden('You cannot change this account.');
    if (account.platform !== 'tiktok') throw conflict('Only TikTok accounts have a TikTok login.');
    return account;
  }

  router.get('/tiktok', (c) => {
    const body: TiktokStatusDto = {
      configured: configuredTiktok(deps.config) !== undefined,
      mock: deps.mock,
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  /**
   * What TikTok says about the account now. The guidelines ask for this every time the posting
   * screen is shown, so nothing is cached here beyond what scheduling checks use.
   */
  router.get('/accounts/:accountId/tiktok/creator-info', async (c) => {
    const account = tiktokAccount(uuidParam(c, 'accountId'), currentUser(c).id, false);
    c.header('Cache-Control', 'no-store');
    const result = await deps.access.withToken(account.id, (token) =>
      deps.client.creatorInfo(token),
    );
    if (result.kind !== 'reply') throw conflict(result.message);
    if (!result.reply.ok) {
      const explained = explainFailure(result.reply.failure);
      throw new HttpError(
        explained.disposition === 'retry' ? 502 : 409,
        explained.disposition === 'retry' ? 'internal_error' : 'conflict',
        explained.message,
      );
    }
    const info = result.reply.data;
    const facts = factsFromCreator(info);
    db.update(tiktokConnections)
      .set({
        creatorFacts: facts,
        creatorCheckedAt: now(),
        ...(info.username === '' ? {} : { username: info.username }),
        ...(info.nickname === '' ? {} : { nickname: info.nickname }),
      })
      .where(eq(tiktokConnections.socialAccountId, account.id))
      .run();
    const body: TiktokCreatorInfoResponse = {
      creator: {
        ...facts,
        nickname: info.nickname,
        username: info.username,
        privateOnly: isPrivateOnly(facts.privacyOptions),
      },
    };
    return c.json(body);
  });

  router.delete('/accounts/:accountId/tiktok', async (c) => {
    const account = tiktokAccount(uuidParam(c, 'accountId'), currentUser(c).id, true);
    const connection = getTiktokConnectionFor(db, account.id);
    if (connection === undefined) return c.json({ account: getAccountDto(db, account.id) });
    try {
      refuseWhileActive(db, account, 'disconnect');
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    // Ask TikTok to stop honouring the token. A refusal does not stop the disconnection:
    // the stored login is deleted either way.
    const tiktok = configuredTiktok(deps.config);
    if (tiktok !== undefined) {
      try {
        const token = await decryptTiktokToken(
          connection.accessTokenCiphertext,
          tiktok.clientSecret,
          connection.id,
          'access',
        );
        const revoked = await deps.client.revoke(tiktok, token);
        if (!revoked.ok) {
          logger.warn('TikTok did not revoke a login', { accountId: account.id });
        }
      } catch {
        logger.warn('A TikTok login could not be revoked', { accountId: account.id });
      }
    }
    db.transaction((tx) => {
      tx.delete(tiktokConnections).where(eq(tiktokConnections.id, connection.id)).run();
      tx.update(socialAccounts)
        .set({ tiktokConnectionId: null, connectionStatus: 'not_connected', updatedAt: now() })
        .where(eq(socialAccounts.id, account.id))
        .run();
    });
    logger.info('TikTok account disconnected', {
      account: formatAccountName(account.platform, account.handle),
    });
    return c.json({ account: getAccountDto(db, account.id) });
  });

  return router;
}
