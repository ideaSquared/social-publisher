import type { Request, RequestHandler } from 'express';
import type { Database, User } from '@sp/database';
import { HttpError } from '../http/errors.js';
import { SESSION_COOKIE, findSessionUser } from './sessions.js';

interface RequestAuth {
  readonly user: User;
  readonly sessionToken: string;
}

/** Who each request belongs to. Keyed by the request object, so it is freed with it. */
const requestAuth = new WeakMap<Request, RequestAuth>();

/** The session token of a signed-in request, for signing it out. */
export function currentSessionToken(req: Request): string | undefined {
  return requestAuth.get(req)?.sessionToken;
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Attaches the signed-in user, if any. Never rejects a request by itself. */
export function authenticate(db: Database): RequestHandler {
  return async (req, _res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token !== undefined && token.length <= 200) {
      const user = await findSessionUser(db, token);
      if (user !== undefined) requestAuth.set(req, { user, sessionToken: token });
    }
    next();
  };
}

export const requireUser: RequestHandler = (req, _res, next) => {
  if (!requestAuth.has(req)) {
    next(new HttpError(401, 'unauthenticated', 'Sign in to continue.'));
    return;
  }
  next();
};

/** The signed-in user. Only call in handlers mounted behind `requireUser`. */
export function currentUser(req: Request): User {
  const auth = requestAuth.get(req);
  if (auth === undefined) throw new HttpError(401, 'unauthenticated', 'Sign in to continue.');
  return auth.user;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cross-site request forgery defence for cookie sessions: a state-changing request that
 * names its origin must come from this site. Browsers always send Origin on cross-site
 * POST, PATCH and DELETE; tools such as curl send none and carry no ambient cookie.
 */
export const requireSameOrigin: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }
  const origin = req.headers.origin;
  if (origin === undefined) {
    next();
    return;
  }
  let originHost: string | undefined;
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = undefined;
  }
  // req.host honours X-Forwarded-Host only when the proxy is trusted.
  if (originHost === undefined || originHost !== req.host) {
    next(new HttpError(403, 'bad_origin', 'This request did not come from the app.'));
    return;
  }
  next();
};
