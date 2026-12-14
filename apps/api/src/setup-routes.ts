import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { PASSWORD_MAX_LENGTH } from '@sp/contracts';
import type { AppEnv } from './auth/middleware.js';
import type { Database } from './db/index.js';
import { HttpError, notFound, parseBody } from './http/errors.js';
import { SetupError, createOwner, seedInitialStructure, setPassword } from './setup.js';

const email = z.string().trim().toLowerCase().pipe(z.email());
const password = z.string().min(1).max(PASSWORD_MAX_LENGTH);
const setupSchema = z.object({ email, name: z.string().trim().min(1).max(100), password });
const passwordSchema = z.object({ email, password });

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Account set-up, done from the command line by whoever holds the set-up token. There is
 * no sign-up screen. Without a token configured these routes do not exist.
 */
export function setupRoutes(db: Database, setupToken: string | undefined): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('/setup/*', async (c, next) => {
    // A short or missing token is treated as "not configured": the routes answer 404.
    if (setupToken === undefined || setupToken.length < 24) throw notFound('No such API route.');
    const header = c.req.header('authorization') ?? '';
    const given = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    if (!sameToken(given, setupToken)) {
      throw new HttpError(401, 'unauthenticated', 'The set-up token is missing or wrong.');
    }
    await next();
  });

  const asHttp = (error: unknown): never => {
    if (error instanceof SetupError) throw new HttpError(409, 'conflict', error.message);
    throw error;
  };

  /** Creates the organisation, its four workspaces and an owner account. */
  router.post('/setup/owner', async (c) => {
    const body = await parseBody(setupSchema, c);
    const seed = seedInitialStructure(db);
    await createOwner(db, seed.organisationId, body).catch(asHttp);
    return c.json({ createdWorkspaces: seed.createdWorkspaces, owner: body.email }, 201);
  });

  /** Sets a new password for an account and signs it out everywhere. */
  router.post('/setup/password', async (c) => {
    const body = await parseBody(passwordSchema, c);
    await setPassword(db, body.email, body.password).catch(asHttp);
    return c.json({ changed: body.email });
  });

  return router;
}
