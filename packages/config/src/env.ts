import { z } from 'zod';

/** An unset variable and an empty one mean the same thing. */
const optionalString = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
});

/** Where images are stored. The server writes them; the worker only needs their addresses. */
const mediaFields = {
  /** Where uploaded images are kept when Cloudflare R2 is not configured. */
  MEDIA_DIR: z.string().min(1).default('./data/media'),
  R2_ACCOUNT_ID: optionalString,
  R2_ACCESS_KEY_ID: optionalString,
  R2_SECRET_ACCESS_KEY: optionalString,
  R2_BUCKET: optionalString,
  /** Public address of the bucket, without a trailing slash. */
  R2_PUBLIC_BASE_URL: optionalString.pipe(z.url().optional()),
};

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
  ...mediaFields,
});

const workerSchema = baseSchema.extend({
  ...mediaFields,
  /** How often the worker looks for posts that are due. */
  PUBLISH_TICK_SECONDS: z.coerce.number().int().min(1).max(3600).default(15),
  /**
   * Publishes to a stand-in platform that keeps posts in memory. For trying the app
   * without real accounts. Never turn on where real posts are expected.
   */
  MOCK_PUBLISHING: z.enum(['true', 'false']).default('false'),
});
export type WorkerEnv = z.infer<typeof workerSchema>;

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  return parse(workerSchema, source);
}

export interface R2Config {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
  readonly publicBaseUrl: string;
}

/**
 * The R2 settings when all five are present, or undefined when none are.
 * Some but not all is a mistake, and is reported by name.
 */
export function r2ConfigFrom(
  env: Pick<
    ServerEnv,
    | 'R2_ACCOUNT_ID'
    | 'R2_ACCESS_KEY_ID'
    | 'R2_SECRET_ACCESS_KEY'
    | 'R2_BUCKET'
    | 'R2_PUBLIC_BASE_URL'
  >,
): R2Config | undefined {
  const values = {
    R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET: env.R2_BUCKET,
    R2_PUBLIC_BASE_URL: env.R2_PUBLIC_BASE_URL,
  };
  const missing = Object.entries(values)
    .filter(([, value]) => value === undefined)
    .map(([name]) => name);
  if (missing.length === Object.keys(values).length) return undefined;
  if (missing.length > 0) {
    throw new EnvError(missing.map((name) => `${name}: required when any R2 setting is present`));
  }
  return {
    accountId: values.R2_ACCOUNT_ID ?? '',
    accessKeyId: values.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: values.R2_SECRET_ACCESS_KEY ?? '',
    bucket: values.R2_BUCKET ?? '',
    publicBaseUrl: (values.R2_PUBLIC_BASE_URL ?? '').replace(/\/+$/, ''),
  };
}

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
