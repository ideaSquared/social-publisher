import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { MetaResult } from '@sp/contracts';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { canManageOrganisation, listManagedOrganisationIds } from '../workspaces/access.js';
import { META_CALLBACK_PATH, configuredMeta } from './config.js';
import type { MetaConfig } from './config.js';
import {
  applyDiscovery,
  applyPagesDiscovery,
  getOrganisationConnection,
  recordPagesState,
} from './connections.js';
import { discoverAccounts, exchangeCode } from './discovery.js';
import type { GraphClient } from './graph.js';
import { readFacebookPages } from './pages.js';
import { encryptToken } from './token-crypto.js';

const { metaOauthStates, metaConnections } = schema;

/** Where every login ends: the page that shows the result. */
export const META_ACCOUNTS_PAGE_PATH = '/accounts/meta';

export const STATE_LIFETIME_MS = 10 * 60 * 1000;
const LOGIN_DIALOG = 'https://www.facebook.com/dialog/oauth';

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

function resultPath(result: MetaResult): string {
  return `${META_ACCOUNTS_PAGE_PATH}?meta=${result}`;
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
    // Only an organisation owner or admin may connect. Anyone else is sent to the workspaces
    // without being told why.
    const managed = listManagedOrganisationIds(db, user.id);
    const requested = (c.req.query('organisationId') ?? '').toLowerCase();
    const organisationId =
      requested === ''
        ? managed.length === 1
          ? managed[0]
          : undefined
        : managed.find((id) => id === requested);
    if (organisationId === undefined) return go(c, '/workspaces');

    const meta = configuredMeta(deps.config);
    if (meta === undefined) return go(c, resultPath('not_configured'));

    const issuedAt = now();
    db.delete(metaOauthStates).where(lt(metaOauthStates.expiresAt, issuedAt)).run();
    const state = randomBytes(32).toString('base64url');
    db.insert(metaOauthStates)
      .values({
        id: hashState(state),
        userId: user.id,
        organisationId,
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
    if (state === '' || state.length > 200) return go(c, resultPath('state_invalid'));
    const stateId = hashState(state);
    const row = db.select().from(metaOauthStates).where(eq(metaOauthStates.id, stateId)).get();
    // Another user's state is not consumed, so that it cannot be used up by someone else.
    if (row === undefined || row.userId !== user.id) {
      return go(c, resultPath('state_invalid'));
    }
    const consumed = db
      .delete(metaOauthStates)
      .where(and(eq(metaOauthStates.id, stateId), eq(metaOauthStates.userId, user.id)))
      .returning({ id: metaOauthStates.id })
      .get();
    if (consumed === undefined || row.expiresAt.getTime() <= now().getTime()) {
      return go(c, resultPath('state_invalid'));
    }

    const organisationId = row.organisationId;
    if (!canManageOrganisation(db, user.id, organisationId)) {
      return go(c, resultPath('state_invalid'));
    }

    const code = c.req.query('code');
    if (c.req.query('error') !== undefined || code === undefined || code === '') {
      return go(c, resultPath('denied'));
    }
    const meta = configuredMeta(deps.config);
    if (meta === undefined) return go(c, resultPath('not_configured'));

    try {
      const redirectUri = new URL(META_CALLBACK_PATH, c.req.url).href;
      const token = await exchangeCode(deps.graph, meta, code, redirectUri, now());
      const accounts = await discoverAccounts(deps.graph, token.accessToken);
      // Facebook Pages are read with the same token. This never fails the login: without the
      // Page permissions it becomes a state the accounts page explains.
      const pages = await readFacebookPages(deps.graph, token.accessToken);
      if (accounts.length === 0 && !(pages.state === 'available' && pages.pages.length > 0)) {
        return go(c, resultPath('no_accounts'));
      }

      // Logging in again updates the organisation's existing connection, so assignments stay.
      const existing = getOrganisationConnection(db, organisationId);
      const connectionId = existing?.id ?? crypto.randomUUID();
      const tokenCiphertext = await encryptToken(token.accessToken, meta.appSecret, connectionId);
      const savedAt = now();
      db.transaction((tx) => {
        const current = getOrganisationConnection(tx, organisationId);
        if ((current?.id ?? connectionId) !== connectionId) {
          throw new Error('The connection changed while the login was being saved.');
        }
        if (current === undefined) {
          tx.insert(metaConnections)
            .values({
              id: connectionId,
              organisationId,
              createdBy: user.id,
              tokenCiphertext,
              expiresAt: token.expiresAt,
              status: 'connected',
              refreshedAt: savedAt,
              createdAt: savedAt,
              updatedAt: savedAt,
            })
            .run();
        } else {
          tx.update(metaConnections)
            .set({
              tokenCiphertext,
              expiresAt: token.expiresAt,
              status: 'connected',
              refreshedAt: savedAt,
              // A new login may carry a new permission: what was learned about deleting is stale.
              instagramDeleteState: 'unknown',
              instagramDeleteCheckedAt: null,
              updatedAt: savedAt,
            })
            .where(eq(metaConnections.id, connectionId))
            .run();
        }
        applyDiscovery(tx, { id: connectionId }, accounts, savedAt);
        if (pages.state === 'available') {
          applyPagesDiscovery(tx, { id: connectionId }, pages.pages, savedAt);
        } else {
          recordPagesState(tx, connectionId, pages.state, pages.message, savedAt);
        }
      });
      logger.info('Meta login completed', {
        organisationId,
        accounts: accounts.length,
        pages: pages.state === 'available' ? pages.pages.length : pages.state,
      });
      return go(c, resultPath('connected'));
    } catch (error) {
      // The error carries Meta's message, which never contains the token or the code.
      logger.error('Meta login failed', { organisationId, error });
      return go(c, resultPath('exchange_failed'));
    }
  });

  return router;
}
