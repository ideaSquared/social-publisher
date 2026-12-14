import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Database, User } from '../db/index.js';
import { HttpError } from '../http/errors.js';
import { SESSION_COOKIE, findSessionUser } from './sessions.js';

/** What the middleware attaches to a request. */
export interface AppVariables {
  user?: User;
  sessionToken?: string;
}
export type AppEnv = { Variables: AppVariables };
export type AppContext = Context<AppEnv>;

/** Attaches the signed-in user, if any. Never rejects a request by itself. */
export function authenticate(db: Database): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token !== undefined && token.length <= 200) {
      const user = findSessionUser(db, token);
      if (user !== undefined) {
        c.set('user', user);
        c.set('sessionToken', token);
      }
    }
    await next();
  };
}

const unauthenticated = (): HttpError =>
  new HttpError(401, 'unauthenticated', 'Sign in to continue.');

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('user') === undefined) throw unauthenticated();
  await next();
};

/** The signed-in user. Only call in handlers mounted behind `requireUser`. */
export function currentUser(c: AppContext): User {
  const user = c.get('user');
  if (user === undefined) throw unauthenticated();
  return user;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cross-site request forgery defence for cookie sessions: a state-changing request that
 * names its origin must come from this site. Browsers always send Origin on cross-site
 * POST, PUT, PATCH and DELETE; tools such as curl send none and carry no ambient cookie.
 */
export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    const origin = c.req.header('origin');
    if (origin !== undefined) {
      let originHost: string | undefined;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = undefined;
      }
      if (originHost === undefined || originHost !== new URL(c.req.url).host) {
        throw new HttpError(403, 'bad_origin', 'This request did not come from the app.');
      }
    }
  }
  await next();
};
