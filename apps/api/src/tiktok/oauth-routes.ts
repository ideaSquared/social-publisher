import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { TIKTOK_SCOPES } from '@sp/contracts';
import type { TiktokResult } from '@sp/contracts';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { createdConnection } from './connect.js';
import type { TiktokClient } from './client.js';
import { TIKTOK_AUTHORIZE_URL } from './client.js';
import { TIKTOK_CALLBACK_PATH, TIKTOK_RETURN_PATH, configuredTiktok } from './config.js';
import type { TiktokConfig } from './config.js';

const { tiktokOauthStates, socialAccounts } = schema;

export const TIKTOK_STATE_LIFETIME_MS = 10 * 60 * 1000;

export interface TiktokOAuthDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: TiktokConfig;
  readonly client: TiktokClient;
  /**
   * True when MOCK_PUBLISHING is on: the login goes straight to the callback with a made-up code
   * instead of to TikTok, so the whole flow can be tried without a TikTok account.
   */
  readonly mock: boolean;
  readonly now?: () => Date;
}

const hashState = (state: string): string => createHash('sha256').update(state).digest('hex');

/**
 * The two routes TikTok's login uses. They are mounted outside the sign-in check because
 * Cloudflare Access does not cover `/api/v1/oauth/*`, and they check the session themselves.
 * Neither ever answers with anything but a redirect, and a redirect to the app carries only one
 * of a fixed list of result words, never text that came from TikTok.
 *
 * State: 32 random bytes, only the hash stored, bound to the signed-in user and the account,
 * single use, ten minutes. TikTok's web login documents `state` as the anti-forgery value and no
 * PKCE for web (PKCE's `code_verifier` is documented as required "for mobile and desktop apps"):
 * https://developers.tiktok.com/doc/login-kit-web and
 * https://developers.tiktok.com/doc/oauth-get-a-user-access-token
 */
export function tiktokOAuthRoutes(deps: TiktokOAuthDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  const go = (c: Context<AppEnv>, location: string): Response => {
    c.header('Cache-Control', 'no-store');
    return c.redirect(location, 302);
  };
  const back = (accountId: string | undefined, result: TiktokResult): string =>
    `${TIKTOK_RETURN_PATH}?${accountId === undefined ? '' : `account=${accountId}&`}tiktok=${result}`;

  router.get('/oauth/tiktok/start', (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');
    const accountId = z.uuid().safeParse((c.req.query('accountId') ?? '').toLowerCase());
    if (!accountId.success) return go(c, TIKTOK_RETURN_PATH);
    const account = db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, accountId.data))
      .get();
    const access =
      account === undefined ? undefined : getWorkspaceAccess(db, user.id, account.workspaceId);
    // Anyone who cannot manage the account is sent to the list without being told why.
    if (account === undefined || access === undefined || !access.canManage) {
      return go(c, TIKTOK_RETURN_PATH);
    }
    if (account.platform !== 'tiktok') return go(c, TIKTOK_RETURN_PATH);

    const tiktok = configuredTiktok(deps.config);
    if (tiktok === undefined) return go(c, back(account.id, 'not_configured'));

    const issuedAt = now();
    db.delete(tiktokOauthStates).where(lt(tiktokOauthStates.expiresAt, issuedAt)).run();
    const state = randomBytes(32).toString('base64url');
    db.insert(tiktokOauthStates)
      .values({
        id: hashState(state),
        userId: user.id,
        socialAccountId: account.id,
        expiresAt: new Date(issuedAt.getTime() + TIKTOK_STATE_LIFETIME_MS),
      })
      .run();

    const redirectUri = new URL(TIKTOK_CALLBACK_PATH, c.req.url).href;
    if (deps.mock) {
      // The stand-in login: straight back with a made-up code. `mockCode` picks which kind of
      // login the stand-in TikTok gives (see mock-tiktok.ts), so failures can be tried.
      const target = new URL(redirectUri);
      target.searchParams.set('code', c.req.query('mockCode') ?? 'mock-code');
      target.searchParams.set('scopes', TIKTOK_SCOPES.join(','));
      target.searchParams.set('state', state);
      return go(c, target.href);
    }
    const target = new URL(TIKTOK_AUTHORIZE_URL);
    target.searchParams.set('client_key', tiktok.clientKey);
    target.searchParams.set('response_type', 'code');
    target.searchParams.set('scope', TIKTOK_SCOPES.join(','));
    target.searchParams.set('redirect_uri', redirectUri);
    target.searchParams.set('state', state);
    return go(c, target.href);
  });

  router.get('/oauth/tiktok/callback', async (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');

    // Validate and use up the state first. Every later outcome depends on it.
    const state = c.req.query('state') ?? '';
    if (state === '' || state.length > 200) return go(c, back(undefined, 'state_invalid'));
    const stateId = hashState(state);
    const row = db.select().from(tiktokOauthStates).where(eq(tiktokOauthStates.id, stateId)).get();
    // Another user's state is not consumed, so that it cannot be used up by someone else.
    if (row === undefined || row.userId !== user.id) return go(c, back(undefined, 'state_invalid'));
    const consumed = db
      .delete(tiktokOauthStates)
      .where(and(eq(tiktokOauthStates.id, stateId), eq(tiktokOauthStates.userId, user.id)))
      .returning({ id: tiktokOauthStates.id })
      .get();
    const accountId = row.socialAccountId;
    if (consumed === undefined || row.expiresAt.getTime() <= now().getTime()) {
      return go(c, back(undefined, 'state_invalid'));
    }
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined ? undefined : getWorkspaceAccess(db, user.id, account.workspaceId);
    if (account === undefined || access === undefined || !access.canManage) {
      return go(c, back(undefined, 'state_invalid'));
    }

    const code = c.req.query('code');
    if (c.req.query('error') !== undefined || code === undefined || code === '') {
      return go(c, back(account.id, 'denied'));
    }
    const tiktok = configuredTiktok(deps.config);
    if (tiktok === undefined) return go(c, back(account.id, 'not_configured'));

    try {
      const redirectUri = new URL(TIKTOK_CALLBACK_PATH, c.req.url).href;
      const result = await createdConnection({
        db,
        client: deps.client,
        tiktok,
        logger,
        now: now(),
        account,
        userId: user.id,
        code,
        redirectUri,
      });
      return go(c, back(account.id, result));
    } catch (error) {
      // The error never carries a token or the code.
      logger.error('TikTok login failed', { accountId: account.id, error });
      return go(c, back(account.id, 'exchange_failed'));
    }
  });

  return router;
}
