import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Database, User } from '@sp/database';
import { schema } from '@sp/database';

export const SESSION_COOKIE = 'sp_session';
export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Only the hash is stored, so reading the database does not yield usable cookies. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface NewSession {
  /** The value for the cookie. It is not stored anywhere on the server. */
  readonly token: string;
  readonly expiresAt: Date;
}

export async function createSession(
  db: Database,
  userId: string,
  now = new Date(),
): Promise<NewSession> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + SESSION_LIFETIME_MS);
  await db.insert(schema.sessions).values({ id: hashToken(token), userId, expiresAt });
  // Opportunistic clean-up: sign-ins are rare, so this is cheap and needs no scheduled job.
  await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, now));
  return { token, expiresAt };
}

export async function findSessionUser(
  db: Database,
  token: string,
  now = new Date(),
): Promise<User | undefined> {
  const rows = await db
    .select({ user: schema.users })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, hashToken(token)), gt(schema.sessions.expiresAt, now)))
    .limit(1);
  return rows[0]?.user;
}

export async function deleteSession(db: Database, token: string): Promise<void> {
  await db.delete(schema.sessions).where(eq(schema.sessions.id, hashToken(token)));
}

export async function deleteUserSessions(db: Database, userId: string): Promise<void> {
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
}
