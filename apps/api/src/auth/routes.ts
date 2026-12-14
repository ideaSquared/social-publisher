import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { loginRequestSchema } from '@sp/contracts';
import type { SessionDto } from '@sp/contracts';
import type { Database, User } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, parseBody } from '../http/errors.js';
import { currentUser, requireUser } from './middleware.js';
import type { AppContext, AppEnv } from './middleware.js';
import { verifyAgainstDummy, verifyPassword } from './passwords.js';
import type { AttemptLimiter } from './rate-limit.js';
import { SESSION_COOKIE, createSession, deleteSession } from './sessions.js';

export interface AuthDeps {
  readonly db: Database;
  readonly loginLimiter: AttemptLimiter;
}

function buildSession(db: Database, user: User): SessionDto {
  const organisations = db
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
    .orderBy(schema.organisations.name)
    .all();
  return { user: { id: user.id, email: user.email, name: user.name }, organisations };
}

/** The cookie is HTTPS-only wherever the app is reached over HTTPS, which is everywhere but local development. */
const cookieOptions = (c: AppContext) =>
  ({
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    path: '/',
  }) as const;

export function authRoutes({ db, loginLimiter }: AuthDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.post('/auth/login', async (c) => {
    const { email, password } = await parseBody(loginRequestSchema, c);
    // Limit per address and per account, so neither one address trying many accounts
    // nor many addresses trying one account gets unlimited guesses.
    const address = c.req.header('cf-connecting-ip') ?? 'unknown';
    const keys = [`ip:${address}`, `email:${email}`];
    const retryAfter = Math.max(...keys.map((key) => loginLimiter.retryAfterSeconds(key)));
    if (retryAfter > 0) {
      throw new HttpError(
        429,
        'too_many_attempts',
        `Too many failed sign-in attempts. Try again in ${Math.ceil(retryAfter / 60)} minutes.`,
        undefined,
        { 'Retry-After': String(retryAfter) },
      );
    }

    const user = db.select().from(schema.users).where(eq(schema.users.email, email)).get();
    let valid = false;
    if (user === undefined) await verifyAgainstDummy(password);
    else valid = await verifyPassword(password, user.passwordHash);

    if (user === undefined || !valid) {
      for (const key of keys) loginLimiter.recordFailure(key);
      // One message for both cases: do not reveal whether the email has an account.
      throw new HttpError(401, 'invalid_credentials', 'The email or password is not correct.');
    }

    loginLimiter.reset(`email:${email}`);
    const session = createSession(db, user.id);
    setCookie(c, SESSION_COOKIE, session.token, {
      ...cookieOptions(c),
      expires: session.expiresAt,
    });
    return c.json(buildSession(db, user));
  });

  router.post('/auth/logout', (c) => {
    const token = c.get('sessionToken');
    if (token !== undefined) deleteSession(db, token);
    deleteCookie(c, SESSION_COOKIE, cookieOptions(c));
    return c.body(null, 204);
  });

  router.get('/auth/session', requireUser, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(buildSession(db, currentUser(c)));
  });

  return router;
}
