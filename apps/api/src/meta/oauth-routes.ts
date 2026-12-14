import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { MetaResult } from '@sp/contracts';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { META_CALLBACK_PATH, configuredMeta } from './config.js';
import type { MetaConfig } from './config.js';
import { removeStalePendingConnections } from './connections.js';
import { discoverAccounts, exchangeCode } from './discovery.js';
import type { GraphClient } from './graph.js';
import { encryptToken } from './token-crypto.js';

const { metaOauthStates, metaConnections } = schema;

export const STATE_LIFETIME_MS = 10 * 60 * 1000;
const LOGIN_DIALOG = 'https://www.facebook.com/dialog/oauth';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MetaOAuthDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: MetaConfig;
  readonly graph: GraphClient;
  readonly now?: () => Date;
}

function hashState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

function resultPath(result: MetaResult, workspaceId: string | undefined): string {
  const base = workspaceId === undefined ? '/workspaces' : `/workspaces/${workspaceId}`;
  return `${base}?meta=${result}`;
}

/**
 * The two routes Meta's login uses. They are mounted outside the sign-in check on purpose,
 * because Cloudflare Access does not cover them, and they check the session themselves.
 * Neither ever answers with anything but a redirect, and a redirect to the app carries
 * only one of a fixed list of result words, never text that came from Meta.
 */
export function metaOAuthRoutes(deps: MetaOAuthDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  const go = (c: Context<AppEnv>, location: string): Response => {
    c.header('Cache-Control', 'no-store');
    return c.redirect(location, 302);
  };

  router.get('/oauth/meta/start', (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');
    const requested = c.req.query('workspaceId') ?? '';
    const access = UUID_PATTERN.test(requested)
      ? getWorkspaceAccess(db, user.id, requested.toLowerCase())
      : undefined;
    if (access === undefined || !access.canManage) return go(c, '/workspaces');
    const workspaceId = access.workspace.id;

    const meta = configuredMeta(deps.config);
    if (meta === undefined) return go(c, resultPath('not_configured', workspaceId));

    const issuedAt = now();
    db.delete(metaOauthStates).where(lt(metaOauthStates.expiresAt, issuedAt)).run();
    const state = randomBytes(32).toString('base64url');
    db.insert(metaOauthStates)
      .values({
        id: hashState(state),
        userId: user.id,
        workspaceId,
        expiresAt: new Date(issuedAt.getTime() + STATE_LIFETIME_MS),
      })
      .run();

    const redirectUri = new URL(META_CALLBACK_PATH, c.req.url).href;
    const target = new URL(LOGIN_DIALOG);
    target.searchParams.set('client_id', meta.appId);
    target.searchParams.set('config_id', meta.configId);
    target.searchParams.set('redirect_uri', redirectUri);
    target.searchParams.set('response_type', 'code');
    target.searchParams.set('state', state);
    return go(c, target.href);
  });

  router.get('/oauth/meta/callback', async (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');

    // Validate and use up the state first. Every later outcome depends on it.
    const state = c.req.query('state') ?? '';
    if (state === '' || state.length > 200) return go(c, resultPath('state_invalid', undefined));
    const stateId = hashState(state);
    const row = db.select().from(metaOauthStates).where(eq(metaOauthStates.id, stateId)).get();
    // Another user's state is not consumed, so that it cannot be used up by someone else.
    if (row === undefined || row.userId !== user.id) {
      return go(c, resultPath('state_invalid', undefined));
    }
    const consumed = db
      .delete(metaOauthStates)
      .where(and(eq(metaOauthStates.id, stateId), eq(metaOauthStates.userId, user.id)))
      .returning({ id: metaOauthStates.id })
      .get();
    if (consumed === undefined || row.expiresAt.getTime() <= now().getTime()) {
      return go(c, resultPath('state_invalid', undefined));
    }

    const workspaceId = row.workspaceId;
    const access = getWorkspaceAccess(db, user.id, workspaceId);
    if (access === undefined || !access.canManage) {
      return go(c, resultPath('state_invalid', undefined));
    }

    const code = c.req.query('code');
    if (c.req.query('error') !== undefined || code === undefined || code === '') {
      return go(c, resultPath('denied', workspaceId));
    }
    const meta = configuredMeta(deps.config);
    if (meta === undefined) return go(c, resultPath('not_configured', workspaceId));

    try {
      const redirectUri = new URL(META_CALLBACK_PATH, c.req.url).href;
      const token = await exchangeCode(deps.graph, meta, code, redirectUri, now());
      const accounts = await discoverAccounts(deps.graph, token.accessToken);
      if (accounts.length === 0) return go(c, resultPath('no_accounts', workspaceId));

      const connectionId = crypto.randomUUID();
      const tokenCiphertext = await encryptToken(token.accessToken, meta.appSecret, connectionId);
      db.transaction((tx) => {
        removeStalePendingConnections(tx, now());
        tx.insert(metaConnections)
          .values({
            id: connectionId,
            workspaceId,
            createdBy: user.id,
            tokenCiphertext,
            expiresAt: token.expiresAt,
            discovered: accounts,
            createdAt: now(),
          })
          .run();
      });
      logger.info('Meta login completed', { workspaceId, accounts: accounts.length });
      return go(c, resultPath('connected', workspaceId));
    } catch (error) {
      // The error carries Meta's message, which never contains the token or the code.
      logger.error('Meta login failed', { workspaceId, error });
      return go(c, resultPath('exchange_failed', workspaceId));
    }
  });

  return router;
}
