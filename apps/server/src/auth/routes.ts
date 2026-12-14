import { eq } from 'drizzle-orm';
import { Router } from 'express';
import type { CookieOptions } from 'express';
import { loginRequestSchema } from '@sp/contracts';
import type { SessionDto } from '@sp/contracts';
import type { Database, User } from '@sp/database';
import { schema } from '@sp/database';
import { HttpError, parseBody } from '../http/errors.js';
import { currentSessionToken, currentUser, requireUser } from './middleware.js';
import { verifyAgainstDummy, verifyPassword } from './passwords.js';
import type { AttemptLimiter } from './rate-limit.js';
import { SESSION_COOKIE, createSession, deleteSession } from './sessions.js';

export interface AuthDeps {
  readonly db: Database;
  readonly loginLimiter: AttemptLimiter;
  /** Send the session cookie only over HTTPS. Off for plain-HTTP development. */
  readonly secureCookies: boolean;
}

async function buildSession(db: Database, user: User): Promise<SessionDto> {
  const organisations = await db
    .select({
      id: schema.organisations.id,
      name: schema.organisations.name,
      slug: schema.organisations.slug,
      role: schema.organisationMemberships.role,
    })
    .from(schema.organisationMemberships)
    .innerJoin(
      schema.organisations,
      eq(schema.organisations.id, schema.organisationMemberships.organisationId),
    )
    .where(eq(schema.organisationMemberships.userId, user.id))
    .orderBy(schema.organisations.name);
  return { user: { id: user.id, email: user.email, name: user.name }, organisations };
}

export function authRouter(deps: AuthDeps): Router {
  const { db, loginLimiter } = deps;
  const router = Router();

  const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: deps.secureCookies,
    path: '/',
  };

  router.post('/auth/login', async (req, res) => {
    const { email, password } = parseBody(loginRequestSchema, req);
    // Limit per address and per account, so neither one address trying many accounts
    // nor many addresses trying one account gets unlimited guesses.
    const keys = [`ip:${req.ip ?? 'unknown'}`, `email:${email}`];
    const retryAfter = Math.max(...keys.map((key) => loginLimiter.retryAfterSeconds(key)));
    if (retryAfter > 0) {
      res.set('Retry-After', String(retryAfter));
      throw new HttpError(
        429,
        'too_many_attempts',
        `Too many failed sign-in attempts. Try again in ${Math.ceil(retryAfter / 60)} minutes.`,
      );
    }

    const rows = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
    const user = rows[0];
    let valid = false;
    if (user === undefined) await verifyAgainstDummy(password);
    else valid = await verifyPassword(password, user.passwordHash);

    if (user === undefined || !valid) {
      for (const key of keys) loginLimiter.recordFailure(key);
      // One message for both cases: do not reveal whether the email has an account.
      throw new HttpError(401, 'invalid_credentials', 'The email or password is not correct.');
    }

    loginLimiter.reset(`email:${email}`);
    const session = await createSession(db, user.id);
    res.cookie(SESSION_COOKIE, session.token, { ...cookieOptions, expires: session.expiresAt });
    res.json(await buildSession(db, user));
  });

  router.post('/auth/logout', async (req, res) => {
    const token = currentSessionToken(req);
    if (token !== undefined) await deleteSession(db, token);
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  router.get('/auth/session', requireUser, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await buildSession(db, currentUser(req)));
  });

  return router;
}
