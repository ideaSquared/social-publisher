import { createHash, randomBytes } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { LINKEDIN_SCOPES } from '@sp/contracts';
import type { LinkedinResult } from '@sp/contracts';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { canManageOrganisation, listManagedOrganisationIds } from '../workspaces/access.js';
import { LINKEDIN_AUTHORIZE_URL } from './client.js';
import type { LinkedInClient } from './client.js';
import { LINKEDIN_CALLBACK_PATH, LINKEDIN_RETURN_PATH, configuredLinkedin } from './config.js';
import type { LinkedinConfig } from './config.js';
import { createdConnection } from './connect.js';

const { linkedinOauthStates } = schema;

export const LINKEDIN_STATE_LIFETIME_MS = 10 * 60 * 1000;

export interface LinkedinOAuthDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: LinkedinConfig;
  readonly client: LinkedInClient;
  /**
   * True when MOCK_PUBLISHING is on: the login goes straight to the callback with a made-up code
   * instead of to LinkedIn, so the whole flow can be tried without a LinkedIn app.
   */
  readonly mock: boolean;
  readonly now?: () => Date;
}

const hashState = (state: string): string => createHash('sha256').update(state).digest('hex');

/**
 * The two routes the LinkedIn login uses (3-legged OAuth, authorization code flow:
 * https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow).
 * They are mounted outside the sign-in check because Cloudflare Access does not cover
 * `/api/v1/oauth/*`, and they check the session themselves. Neither ever answers with anything
 * but a redirect, and a redirect to the app carries only one of a fixed list of result words,
 * never text that came from LinkedIn.
 *
 * One login per organisation, by an owner or admin of the app's organisation, as for Meta: the
 * LinkedIn member who logs in must be an admin of every page the app posts to.
 *
 * State: 32 random bytes, only the hash stored, bound to the signed-in user and the organisation,
 * single use, ten minutes. LinkedIn documents `state` as the CSRF protection and uses the client
 * secret to redeem the code (the page does not offer PKCE for this flow).
 */
export function linkedinOAuthRoutes(deps: LinkedinOAuthDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  const go = (c: Context<AppEnv>, location: string): Response => {
    c.header('Cache-Control', 'no-store');
    return c.redirect(location, 302);
  };
  const back = (result: LinkedinResult): string => `${LINKEDIN_RETURN_PATH}?linkedin=${result}`;

  router.get('/oauth/linkedin/start', (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');
    // Only an organisation owner or admin may connect. Anyone else is sent to the accounts
    // without being told why.
    const managed = listManagedOrganisationIds(db, user.id);
    const requested = (c.req.query('organisationId') ?? '').toLowerCase();
    const organisationId =
      requested === ''
        ? managed.length === 1
          ? managed[0]
          : undefined
        : managed.find((id) => id === requested);
    if (organisationId === undefined) return go(c, '/accounts');

    const linkedin = configuredLinkedin(deps.config);
    if (linkedin === undefined) return go(c, back('not_configured'));

    const issuedAt = now();
    db.delete(linkedinOauthStates).where(lt(linkedinOauthStates.expiresAt, issuedAt)).run();
    const state = randomBytes(32).toString('base64url');
    db.insert(linkedinOauthStates)
      .values({
        id: hashState(state),
        userId: user.id,
        organisationId,
        expiresAt: new Date(issuedAt.getTime() + LINKEDIN_STATE_LIFETIME_MS),
      })
      .run();

    const redirectUri = new URL(LINKEDIN_CALLBACK_PATH, c.req.url).href;
    if (deps.mock) {
      // The stand-in login: straight back with a made-up code. `mockCode` picks which kind of
      // login the stand-in LinkedIn gives (see mock-linkedin.ts), so failures can be tried.
      const target = new URL(redirectUri);
      target.searchParams.set('code', c.req.query('mockCode') ?? 'mock-code');
      target.searchParams.set('state', state);
      return go(c, target.href);
    }
    const target = new URL(LINKEDIN_AUTHORIZE_URL);
    target.searchParams.set('response_type', 'code');
    target.searchParams.set('client_id', linkedin.clientId);
    target.searchParams.set('redirect_uri', redirectUri);
    target.searchParams.set('state', state);
    target.searchParams.set('scope', LINKEDIN_SCOPES.join(' '));
    return go(c, target.href);
  });

  router.get('/oauth/linkedin/callback', async (c) => {
    const user = c.get('user');
    if (user === undefined) return go(c, '/login');

    // Validate and use up the state first. Every later outcome depends on it.
    const state = c.req.query('state') ?? '';
    if (state === '' || state.length > 200) return go(c, back('state_invalid'));
    const stateId = hashState(state);
    const row = db
      .select()
      .from(linkedinOauthStates)
      .where(eq(linkedinOauthStates.id, stateId))
      .get();
    // Another user's state is not consumed, so that it cannot be used up by someone else.
    if (row === undefined || row.userId !== user.id) return go(c, back('state_invalid'));
    const consumed = db
      .delete(linkedinOauthStates)
      .where(and(eq(linkedinOauthStates.id, stateId), eq(linkedinOauthStates.userId, user.id)))
      .returning({ id: linkedinOauthStates.id })
      .get();
    if (consumed === undefined || row.expiresAt.getTime() <= now().getTime()) {
      return go(c, back('state_invalid'));
    }
    if (!canManageOrganisation(db, user.id, row.organisationId)) {
      return go(c, back('state_invalid'));
    }

    const code = c.req.query('code');
    // LinkedIn sends `error=user_cancelled_login` or `user_cancelled_authorize` when the person
    // stops, and other `error` words for a refusal. Any of them: nothing is changed.
    if (c.req.query('error') !== undefined || code === undefined || code === '') {
      return go(c, back('denied'));
    }
    const linkedin = configuredLinkedin(deps.config);
    if (linkedin === undefined) return go(c, back('not_configured'));

    try {
      const result = await createdConnection({
        db,
        client: deps.client,
        linkedin,
        logger,
        now: now(),
        organisationId: row.organisationId,
        userId: user.id,
        code,
        redirectUri: new URL(LINKEDIN_CALLBACK_PATH, c.req.url).href,
      });
      return go(c, back(result));
    } catch (error) {
      // The error never carries a token or the code.
      logger.error('LinkedIn login failed', { error });
      return go(c, back('exchange_failed'));
    }
  });

  return router;
}
