import { env, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import type { OrganisationRole, WorkspaceRole } from '@sp/contracts';
import { hashPassword } from '../src/auth/passwords.js';
import { schema } from '../src/db/index.js';
import type { Database } from '../src/db/index.js';
import { AppObject } from '../src/index.js';

export const ORIGIN = 'https://app.test';
export const SETUP_TOKEN = 'test-setup-token-0123456789abcdef';
export const PASSWORD = 'a-long-test-password';

/**
 * Tests run inside the Workers runtime against the real Worker, Durable Object, SQLite and
 * a local R2. Each test file gets its own empty storage; tests in one file share it.
 */
export const appStub = (): DurableObjectStub<AppObject> => env.APP.getByName('main');

/** Runs a function with the app's database, for preparing and inspecting data directly. */
export function withDb<T>(run: (db: Database) => T | Promise<T>): Promise<T> {
  return runInDurableObject(appStub(), (instance) => run(instance.db));
}

/** Runs a function inside the app's Durable Object. */
export function inApp<T>(
  run: (app: AppObject, state: DurableObjectState) => T | Promise<T>,
): Promise<T> {
  return runInDurableObject(appStub(), run);
}

/**
 * Makes the app's real alarm do nothing for the rest of this test file. Call it at the top of a
 * file that wakes the scheduler itself. Otherwise a request that changes the schedule also sets the
 * alarm for now, and it runs at the same time as the test's own wake-up. In production only the
 * alarm wakes the scheduler, so two never run together. `runDurableObjectAlarm` does nothing too.
 */
export function turnOffRealAlarm(): void {
  vi.spyOn(AppObject.prototype, 'alarm').mockResolvedValue(undefined);
}

export interface TestResponse {
  readonly status: number;
  // The shape depends on the route, and tests assert on it, so it is left open here.
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
  readonly headers: Headers;
}

/** A client that keeps its session cookie between requests, like a browser tab. */
export class Client {
  private cookie: string | undefined;

  async request(
    method: string,
    path: string,
    options: {
      body?: unknown;
      headers?: Record<string, string>;
      raw?: BodyInit;
      /** Redirects are followed unless this says otherwise. */
      redirect?: 'follow' | 'manual';
    } = {},
  ): Promise<TestResponse> {
    const headers = new Headers(options.headers);
    if (this.cookie !== undefined) headers.set('Cookie', this.cookie);
    let body: BodyInit | undefined = options.raw;
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(options.body);
    }
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers,
        redirect: options.redirect ?? 'follow',
        ...(body === undefined ? {} : { body }),
      }),
    );
    const setCookie = response.headers.get('set-cookie');
    if (setCookie !== null) {
      const pair = setCookie.split(';')[0] ?? '';
      // An empty value is the server clearing the cookie.
      this.cookie = pair.endsWith('=') ? undefined : pair;
    }
    const text = await response.text();
    let parsed: unknown = text;
    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
      parsed = JSON.parse(text);
    }
    return { status: response.status, body: parsed, headers: response.headers };
  }

  get = (path: string, headers?: Record<string, string>) =>
    this.request('GET', path, headers === undefined ? {} : { headers });
  /** A GET that stops at a redirect, so a test can read where it points. */
  getRedirect = (path: string) => this.request('GET', path, { redirect: 'manual' });
  post = (path: string, body: unknown = {}, headers?: Record<string, string>) =>
    this.request('POST', path, { body, ...(headers === undefined ? {} : { headers }) });
  put = (path: string, body: unknown = {}) => this.request('PUT', path, { body });
  patch = (path: string, body: unknown = {}) => this.request('PATCH', path, { body });
  delete = (path: string) => this.request('DELETE', path);

  /** Signs in and keeps the session. Fails the test if the sign-in is refused. */
  async signIn(email: string, password = PASSWORD): Promise<this> {
    const response = await this.post('/api/v1/auth/login', { email, password });
    expect(response.status).toBe(200);
    return this;
  }
}

/** A client with no session. */
export const anonymous = (): Client => new Client();

// ---------- Fixtures ----------

let passwordHash: Promise<string> | undefined;
/** Hashing is slow by design, so every test user shares one hash of PASSWORD. */
const testPasswordHash = (): Promise<string> => (passwordHash ??= hashPassword(PASSWORD));

export async function createOrganisation(name: string): Promise<string> {
  return withDb(
    (db) =>
      db
        .insert(schema.organisations)
        .values({ name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-') })
        .returning({ id: schema.organisations.id })
        .get().id,
  );
}

/** Creates a user with PASSWORD, optionally as a member of an organisation. */
export async function createUser(
  label: string,
  membership?: { organisationId: string; role: OrganisationRole },
): Promise<{ id: string; email: string }> {
  const hash = await testPasswordHash();
  const email = `${label}@example.test`;
  const id = await withDb((db) => {
    const userId = db
      .insert(schema.users)
      .values({ email, name: label, passwordHash: hash })
      .returning({ id: schema.users.id })
      .get().id;
    if (membership !== undefined) {
      db.insert(schema.organisationMemberships)
        .values({ ...membership, userId })
        .run();
    }
    return userId;
  });
  return { id, email };
}

export function createWorkspace(organisationId: string, name: string): Promise<string> {
  return withDb(
    (db) =>
      db
        .insert(schema.workspaces)
        .values({ organisationId, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-') })
        .returning({ id: schema.workspaces.id })
        .get().id,
  );
}

export function createBrand(workspaceId: string, name: string): Promise<string> {
  return withDb(
    (db) =>
      db
        .insert(schema.brands)
        .values({ workspaceId, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-') })
        .returning({ id: schema.brands.id })
        .get().id,
  );
}

export function addWorkspaceMember(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Promise<void> {
  return withDb((db) => {
    db.insert(schema.workspaceMemberships).values({ workspaceId, userId, role }).run();
  });
}

/** The smallest valid JPEG header set that declares the given size. Not a viewable image. */
export function fakeJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    0x00,
    0x00,
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xd9,
  ]);
}

/** Gives a post these images, in this order. For tests that build posts directly in the database. */
export function attachMedia(db: Database, postId: string, mediaAssetIds: readonly string[]): void {
  db.delete(schema.postMedia).where(eq(schema.postMedia.postId, postId)).run();
  mediaAssetIds.forEach((mediaAssetId, position) => {
    db.insert(schema.postMedia).values({ postId, mediaAssetId, position }).run();
  });
}

/** The ids of a post's images, in order. */
export function mediaIdsOf(db: Database, postId: string): string[] {
  return db
    .select({ id: schema.postMedia.mediaAssetId })
    .from(schema.postMedia)
    .where(eq(schema.postMedia.postId, postId))
    .orderBy(schema.postMedia.position)
    .all()
    .map((row) => row.id);
}
