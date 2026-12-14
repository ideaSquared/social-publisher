import { z } from 'zod';

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
});

const serverSchema = baseSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Directory holding the built web app. Unset in development, where Vite serves it. */
  WEB_DIST_DIR: z.string().min(1).optional(),
  /**
   * Whether the session cookie is HTTPS-only. Defaults to on in production. Turn it off
   * only to use a production build over plain HTTP on a host other than localhost.
   */
  SESSION_COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  /** How many reverse proxies sit in front of the server. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
});

export type BaseEnv = z.infer<typeof baseSchema>;
export type ServerEnv = z.infer<typeof serverSchema>;

export class EnvError extends Error {
  constructor(issues: readonly string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'EnvError';
  }
}

function parse<T extends z.ZodType>(schema: T, source: NodeJS.ProcessEnv): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    // Report variable names and messages only: values may be secrets.
    throw new EnvError(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  return result.data;
}

const databaseSchema = baseSchema.pick({ DATABASE_URL: true });
export type DatabaseEnv = z.infer<typeof databaseSchema>;

/** For commands that only talk to the database, such as migrations and setup. */
export function loadDatabaseEnv(source: NodeJS.ProcessEnv = process.env): DatabaseEnv {
  return parse(databaseSchema, source);
}

export function loadBaseEnv(source: NodeJS.ProcessEnv = process.env): BaseEnv {
  return parse(baseSchema, source);
}

export function loadServerEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  return parse(serverSchema, source);
}
