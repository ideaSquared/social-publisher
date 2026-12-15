import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { YOUTUBE_SCOPES } from '@sp/contracts';
import type { YoutubeResult } from '@sp/contracts';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { createdConnection } from './connect.js';
import type { YoutubeClient } from './client.js';
import { GOOGLE_AUTHORIZE_URL } from './client.js';
import { YOUTUBE_CALLBACK_PATH, YOUTUBE_RETURN_PATH, configuredYoutube } from './config.js';
import type { YoutubeConfig } from './config.js';

const { youtubeOauthStates, socialAccounts } = schema;

export const YOUTUBE_STATE_LIFETIME_MS = 10 * 60 * 1000;

export interface YoutubeOAuthDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: YoutubeConfig;
  readonly client: YoutubeClient;
  /**
   * True when MOCK_PUBLISHING is on: the login goes straight to the callback with a made-up code
   * instead of to YouTube, so the whole flow can be tried without a YouTube account.
   */
  readonly mock: boolean;
  readonly now?: () => Date;
}

const hashState = (state: string): string => createHash('sha256').update(state).digest('hex');

/**
 * The two routes the Google login uses. They are mounted outside the sign-in check because
 * Cloudflare Access does not cover `/api/v1/oauth/*`, and they check the session themselves.
 * Neither ever answers with anything but a redirect, and a redirect to the app carries only one
 * of a fixed list of result words, never text that came from Google.
 *
 * State: 32 random bytes, only the hash stored, bound to the signed-in user and the account,
 * single use, ten minutes. Google's web server flow documents `state` as the anti-forgery value
 * and uses the client secret to redeem the code (the page does not mention PKCE for it, so none
 * is used: UNVERIFIED whether Google would also accept it):
 * https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps
 *
 * The authorisation address asks for `access_type=offline` (a refresh token) and
 * `prompt=consent select_account`: consent so a refresh token is sent every time, and the account
 * chooser so the person picks the Google account or Brand Account that owns the channel.
 * `include_granted_scopes` is left out: the app needs exactly one scope and no earlier grant.
 */
export function youtubeOAuthRoutes(deps: YoutubeOAuthDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  const go = (c: Context<AppEnv>, location: string): Response => {
    c.header('Cache-Control', 'no-store');
    return c.redirect(location, 302);
  };
  const back = (accountId: string | undefined, result: YoutubeResult): string =>
    `${YOUTUBE_RETURN_PATH}?${accountId === undefined ? '' : `account=${accountId}&`}youtube=${result}`;

  router.get('/oauth/youtube/start', (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');
    const accountId = z.uuid().safeParse((c.req.query('accountId') ?? '').toLowerCase());
    if (!accountId.success) return go(c, YOUTUBE_RETURN_PATH);
    const account = db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, accountId.data))
      .get();
    const access =
      account === undefined ? undefined : getWorkspaceAccess(db, user.id, account.workspaceId);
    // Anyone who cannot manage the account is sent to the list without being told why.
    if (account === undefined || access === undefined || !access.canManage) {
      return go(c, YOUTUBE_RETURN_PATH);
    }
    if (account.platform !== 'youtube') return go(c, YOUTUBE_RETURN_PATH);

    const youtube = configuredYoutube(deps.config);
    if (youtube === undefined) return go(c, back(account.id, 'not_configured'));

    const issuedAt = now();
    db.delete(youtubeOauthStates).where(lt(youtubeOauthStates.expiresAt, issuedAt)).run();
    const state = randomBytes(32).toString('base64url');
    db.insert(youtubeOauthStates)
      .values({
        id: hashState(state),
        userId: user.id,
        socialAccountId: account.id,
        expiresAt: new Date(issuedAt.getTime() + YOUTUBE_STATE_LIFETIME_MS),
      })
      .run();

    const redirectUri = new URL(YOUTUBE_CALLBACK_PATH, c.req.url).href;
    if (deps.mock) {
      // The stand-in login: straight back with a made-up code. `mockCode` picks which kind of
      // login the stand-in YouTube gives (see mock-youtube.ts), so failures can be tried.
      const target = new URL(redirectUri);
      target.searchParams.set('code', c.req.query('mockCode') ?? 'mock-code');
      target.searchParams.set('scope', YOUTUBE_SCOPES.join(' '));
      target.searchParams.set('state', state);
      return go(c, target.href);
    }
    const target = new URL(GOOGLE_AUTHORIZE_URL);
    target.searchParams.set('client_id', youtube.clientId);
    target.searchParams.set('response_type', 'code');
    target.searchParams.set('scope', YOUTUBE_SCOPES.join(' '));
    target.searchParams.set('access_type', 'offline');
    target.searchParams.set('prompt', 'consent select_account');
    target.searchParams.set('redirect_uri', redirectUri);
    target.searchParams.set('state', state);
    return go(c, target.href);
  });

  router.get('/oauth/youtube/callback', async (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');

    // Validate and use up the state first. Every later outcome depends on it.
    const state = c.req.query('state') ?? '';
    if (state === '' || state.length > 200) return go(c, back(undefined, 'state_invalid'));
    const stateId = hashState(state);
    const row = db
      .select()
      .from(youtubeOauthStates)
      .where(eq(youtubeOauthStates.id, stateId))
      .get();
    // Another user's state is not consumed, so that it cannot be used up by someone else.
    if (row === undefined || row.userId !== user.id) return go(c, back(undefined, 'state_invalid'));
    const consumed = db
      .delete(youtubeOauthStates)
      .where(and(eq(youtubeOauthStates.id, stateId), eq(youtubeOauthStates.userId, user.id)))
      .returning({ id: youtubeOauthStates.id })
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
    const youtube = configuredYoutube(deps.config);
    if (youtube === undefined) return go(c, back(account.id, 'not_configured'));

    try {
      const redirectUri = new URL(YOUTUBE_CALLBACK_PATH, c.req.url).href;
      const result = await createdConnection({
        db,
        client: deps.client,
        youtube,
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
      logger.error('YouTube login failed', { accountId: account.id, error });
      return go(c, back(account.id, 'exchange_failed'));
    }
  });

  return router;
}
