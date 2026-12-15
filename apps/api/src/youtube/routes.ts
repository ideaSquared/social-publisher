import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { formatAccountName } from '@sp/contracts';
import type { YoutubeStatusDto } from '@sp/contracts';
import { getAccountDto } from '../accounts/routes.js';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database, SocialAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import { conflict, forbidden, notFound, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { AssignmentRefused, refuseWhileActive } from '../meta/assignment.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { getYoutubeConnectionFor } from './access.js';
import type { YoutubeClient } from './client.js';
import { configuredYoutube } from './config.js';
import type { YoutubeConfig } from './config.js';
import { decryptYoutubeToken } from './token-crypto.js';

const { socialAccounts, youtubeConnections } = schema;

export interface YoutubeRoutesDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: YoutubeConfig;
  readonly client: YoutubeClient;
  /** True when the stand-in YouTube is used. */
  readonly mock: boolean;
  readonly now?: () => Date;
}

/**
 * Mounted behind `requireUser`: what the server can say about YouTube, and disconnecting.
 * Connecting is the OAuth route, which runs before the sign-in check.
 */
export function youtubeRoutes(deps: YoutubeRoutesDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  function youtubeAccount(accountId: string, userId: string): SocialAccount {
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined ? undefined : getWorkspaceAccess(db, userId, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) throw forbidden('You cannot change this account.');
    if (account.platform !== 'youtube') {
      throw conflict('Only YouTube accounts have a YouTube connection.');
    }
    return account;
  }

  router.get('/youtube', (c) => {
    const body: YoutubeStatusDto = {
      configured: configuredYoutube(deps.config) !== undefined,
      mock: deps.mock,
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.delete('/accounts/:accountId/youtube', async (c) => {
    const account = youtubeAccount(uuidParam(c, 'accountId'), currentUser(c).id);
    const connection = getYoutubeConnectionFor(db, account.id);
    if (connection === undefined) return c.json({ account: getAccountDto(db, account.id) });
    try {
      refuseWhileActive(db, account, 'disconnect');
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    // Ask Google to stop honouring the login. Revoking the refresh token also ends the access
    // token (https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps). A
    // refusal does not stop the disconnection: the stored login is deleted either way.
    const youtube = configuredYoutube(deps.config);
    if (youtube !== undefined) {
      try {
        const token = await decryptYoutubeToken(
          connection.refreshTokenCiphertext,
          youtube.clientSecret,
          connection.id,
          'refresh',
        );
        const revoked = await deps.client.revoke(token);
        if (!revoked.ok)
          logger.warn('Google did not revoke a YouTube login', { accountId: account.id });
      } catch {
        logger.warn('A YouTube login could not be revoked', { accountId: account.id });
      }
    }
    db.transaction((tx) => {
      tx.delete(youtubeConnections).where(eq(youtubeConnections.id, connection.id)).run();
      tx.update(socialAccounts)
        .set({ youtubeConnectionId: null, connectionStatus: 'not_connected', updatedAt: now() })
        .where(eq(socialAccounts.id, account.id))
        .run();
    });
    logger.info('YouTube account disconnected', {
      account: formatAccountName(account.platform, account.handle),
    });
    return c.json({ account: getAccountDto(db, account.id) });
  });

  return router;
}
