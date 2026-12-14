import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Logger } from '@sp/config';
import { loadDatabaseEnv } from '@sp/config';
import type { ConnectionStatus, VariantStatus } from '@sp/contracts';
import { createDatabase, runMigrations, schema } from '@sp/database';
import type { DatabaseHandle, PublicationVariant } from '@sp/database';
import {
  MAX_ATTEMPTS,
  MISSED_AFTER_MS,
  RETRY_DELAYS_MS,
  STALE_ATTEMPT_MS,
  failMissedVariants,
  findDueVariantIds,
  publishVariant,
  recoverInterruptedVariants,
  summarisePublishing,
} from './engine.js';
import type { EngineDeps } from './engine.js';
import { createMockProvider } from './mock-provider.js';
import type { MockProvider } from './mock-provider.js';

/** The publishing engine against a real PostgreSQL (DATABASE_URL must be set). */
const env = loadDatabaseEnv();
const migrationsFolder = path.resolve(import.meta.dirname, '../../database/migrations');
const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
/**
 * "Now" for these tests is in the past. Other test files schedule their variants in the
 * future, so nothing this file's engine runs treat as due or missed can belong to them.
 */
const NOW = new Date('2020-05-10T12:00:00.000Z');
const minutes = (count: number): number => count * 60_000;
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);

let database: DatabaseHandle;
let workspaceId: string;
let brandId: string;
let mock: MockProvider;
let now: Date;
let deps: EngineDeps;

async function insertId<T extends { id: string }>(rows: Promise<T[]>): Promise<string> {
  const row = (await rows)[0];
  if (row === undefined) throw new Error('Insert returned no row');
  return row.id;
}

/** A post with one variant, in a workspace of its own run. */
async function variant(
  overrides: Partial<typeof schema.publicationVariants.$inferInsert> & {
    connectionStatus?: ConnectionStatus;
  } = {},
): Promise<string> {
  const { connectionStatus = 'connected', ...values } = overrides;
  const { db } = database;
  const socialAccountId = await insertId(
    db
      .insert(schema.socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform: 'instagram',
        handle: `e_${randomUUID().slice(0, 12)}`,
        connectionStatus,
      })
      .returning({ id: schema.socialAccounts.id }),
  );
  const postId = await insertId(
    db.insert(schema.posts).values({ workspaceId, brandId }).returning({ id: schema.posts.id }),
  );
  return insertId(
    db
      .insert(schema.publicationVariants)
      .values({
        workspaceId,
        postId,
        socialAccountId,
        caption: 'A caption',
        status: 'scheduled',
        scheduledAt: at(-minutes(1)),
        ...values,
      })
      .returning({ id: schema.publicationVariants.id }),
  );
}

async function read(variantId: string): Promise<PublicationVariant> {
  const rows = await database.db
    .select()
    .from(schema.publicationVariants)
    .where(eq(schema.publicationVariants.id, variantId));
  const row = rows[0];
  if (row === undefined) throw new Error('Variant not found');
  return row;
}

const postsFor = (variantId: string) =>
  mock.published.filter((post) => post.variantId === variantId);

beforeAll(async () => {
  await runMigrations(env.DATABASE_URL, migrationsFolder);
  database = createDatabase(env.DATABASE_URL);
  const { db } = database;
  const run = randomUUID().slice(0, 8);
  const organisationId = await insertId(
    db
      .insert(schema.organisations)
      .values({ name: 'Engine', slug: `engine-${run}` })
      .returning({ id: schema.organisations.id }),
  );
  workspaceId = await insertId(
    db
      .insert(schema.workspaces)
      .values({ organisationId, name: 'Engine', slug: 'engine' })
      .returning({ id: schema.workspaces.id }),
  );
  brandId = await insertId(
    db
      .insert(schema.brands)
      .values({ workspaceId, name: 'Engine', slug: 'engine' })
      .returning({ id: schema.brands.id }),
  );
});

afterAll(async () => {
  // Leave nothing "scheduled" behind that another test file's engine run could pick up.
  await database.db
    .update(schema.publicationVariants)
    .set({ status: 'cancelled' })
    .where(eq(schema.publicationVariants.workspaceId, workspaceId));
  await database.close();
});

beforeEach(() => {
  mock = createMockProvider();
  now = NOW;
  deps = {
    db: database.db,
    providers: new Map([['instagram', mock]]),
    logger: silentLogger,
    media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
    now: () => now,
  };
});

describe('publishing a due variant', () => {
  it('publishes it once and records the platform ID and the time', async () => {
    const id = await variant();
    const result = await publishVariant(deps, id);
    expect(result.kind).toBe('published');
    const row = await read(id);
    expect(row).toMatchObject({ status: 'published', attemptCount: 1, failureReason: null });
    expect(row.publishedAt?.toISOString()).toBe(NOW.toISOString());
    expect(row.externalPostId).toBe(postsFor(id)[0]?.externalPostId);
    expect(postsFor(id)).toHaveLength(1);
  });

  it('gives the adapter the caption, the account and the image address', async () => {
    const mediaId = await insertId(
      database.db
        .insert(schema.mediaAssets)
        .values({
          workspaceId,
          filename: 'a.jpg',
          storageKey: `${workspaceId}/${randomUUID()}.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 10,
          width: 1080,
          height: 1350,
        })
        .returning({ id: schema.mediaAssets.id }),
    );
    const id = await variant({ caption: 'Hello' });
    const row = await read(id);
    await database.db
      .update(schema.posts)
      .set({ mediaAssetId: mediaId })
      .where(eq(schema.posts.id, row.postId));

    const seen: unknown[] = [];
    const spy = {
      ...mock,
      publish: async (request: Parameters<MockProvider['publish']>[0]) => {
        seen.push({
          caption: request.caption,
          image: request.image,
          account: request.account.connectionStatus,
        });
        return mock.publish(request);
      },
    };
    await publishVariant({ ...deps, providers: new Map([['instagram', spy]]) }, id);
    expect(seen).toEqual([
      {
        caption: 'Hello',
        account: 'connected',
        image: {
          url: expect.stringMatching(/^https:\/\/media\.test\/.+\.jpg$/),
          publiclyReachable: true,
          width: 1080,
          height: 1350,
        },
      },
    ]);
  });

  it.each<[string, Partial<typeof schema.publicationVariants.$inferInsert>]>([
    ['is not due yet', { scheduledAt: at(minutes(1)) }],
    ['is a draft', { status: 'draft', scheduledAt: null }],
    ['was cancelled', { status: 'cancelled' }],
    ['has already been published', { status: 'published', publishedAt: at(-minutes(5)) }],
    ['has failed', { status: 'failed' }],
    ['is waiting out a retry delay', { nextAttemptAt: at(minutes(1)), attemptCount: 1 }],
  ])('does nothing to a variant that %s', async (_label, values) => {
    const id = await variant(values);
    const before = await read(id);
    expect(await publishVariant(deps, id)).toEqual({ kind: 'skipped' });
    expect(mock.callCount(id)).toBe(0);
    expect(await read(id)).toEqual(before);
  });

  it('does nothing for an ID that does not exist', async () => {
    expect(await publishVariant(deps, randomUUID())).toEqual({ kind: 'skipped' });
  });
});

describe('never publishing twice', () => {
  it('publishes once when twenty workers try the same variant at the same moment', async () => {
    const id = await variant();
    const results = await Promise.all(Array.from({ length: 20 }, () => publishVariant(deps, id)));
    expect(results.filter((result) => result.kind === 'published')).toHaveLength(1);
    expect(results.filter((result) => result.kind === 'skipped')).toHaveLength(19);
    expect(postsFor(id)).toHaveLength(1);
    expect(mock.callCount(id)).toBe(1);
  });

  it('does nothing when the same job runs again after success', async () => {
    const id = await variant();
    await publishVariant(deps, id);
    expect(await publishVariant(deps, id)).toEqual({ kind: 'skipped' });
    expect(postsFor(id)).toHaveLength(1);
  });

  it('does not retry by itself when the adapter stops after the post went out', async () => {
    const id = await variant();
    mock.script(id, [{ kind: 'crash_after_publishing' }]);
    const result = await publishVariant(deps, id);
    expect(result).toEqual({ kind: 'failed', failureKind: 'uncertain' });
    expect((await read(id)).failureReason).toMatch(/Check the account/);

    // Time passes and the scheduler runs many times: it must never be picked up again.
    now = at(minutes(120));
    expect(await findDueVariantIds(database.db, now)).not.toContain(id);
    expect(await publishVariant(deps, id)).toEqual({ kind: 'skipped' });
    expect(postsFor(id)).toHaveLength(1);
  });

  it('treats an adapter that throws before sending the same way, because it cannot know', async () => {
    const id = await variant();
    mock.script(id, [{ kind: 'crash_before_publishing' }]);
    expect(await publishVariant(deps, id)).toEqual({ kind: 'failed', failureKind: 'uncertain' });
    expect(postsFor(id)).toHaveLength(0);
  });
});

describe('temporary errors', () => {
  it('waits, then tries again, with a longer wait each time', async () => {
    const id = await variant();
    mock.script(
      id,
      Array.from({ length: 4 }, () => ({ kind: 'retry', message: 'Busy' }) as const),
    );

    for (const [index, delay] of RETRY_DELAYS_MS.entries()) {
      const result = await publishVariant(deps, id);
      expect(result).toEqual({
        kind: 'retry_scheduled',
        nextAttemptAt: new Date(now.getTime() + delay),
      });
      const row = await read(id);
      expect(row).toMatchObject({
        status: 'scheduled',
        attemptCount: index + 1,
        failureReason: 'Busy',
      });

      // One second before the wait ends it is not due; at the end it is.
      now = new Date(now.getTime() + delay - 1000);
      expect(await findDueVariantIds(database.db, now)).not.toContain(id);
      expect(await publishVariant(deps, id)).toEqual({ kind: 'skipped' });
      now = new Date(now.getTime() + 1000);
      expect(await findDueVariantIds(database.db, now)).toContain(id);
    }

    // The fifth attempt is unscripted, so it succeeds.
    expect((await publishVariant(deps, id)).kind).toBe('published');
    expect(await read(id)).toMatchObject({
      status: 'published',
      attemptCount: 5,
      failureReason: null,
    });
    expect(postsFor(id)).toHaveLength(1);
  });

  it(`gives up after ${MAX_ATTEMPTS} attempts and says what the last error was`, async () => {
    const id = await variant();
    mock.script(
      id,
      Array.from(
        { length: MAX_ATTEMPTS },
        () => ({ kind: 'retry', message: 'Still busy' }) as const,
      ),
    );
    let last = await publishVariant(deps, id);
    while (last.kind === 'retry_scheduled') {
      now = last.nextAttemptAt;
      last = await publishVariant(deps, id);
    }
    expect(last).toEqual({ kind: 'failed', failureKind: 'gave_up' });
    const row = await read(id);
    expect(row).toMatchObject({
      status: 'failed',
      failureKind: 'gave_up',
      attemptCount: MAX_ATTEMPTS,
    });
    expect(row.failureReason).toContain('Still busy');
    expect(mock.callCount(id)).toBe(MAX_ATTEMPTS);
    expect(postsFor(id)).toHaveLength(0);
  });
});

describe('failures that are not retried', () => {
  it("fails a rejected post with the platform's reason", async () => {
    const id = await variant();
    mock.script(id, [{ kind: 'rejected', message: 'The caption is not allowed.' }]);
    expect(await publishVariant(deps, id)).toEqual({ kind: 'failed', failureKind: 'rejected' });
    expect(await read(id)).toMatchObject({
      status: 'failed',
      failureKind: 'rejected',
      failureReason: 'The caption is not allowed.',
      nextAttemptAt: null,
    });
    now = at(minutes(600));
    expect(await findDueVariantIds(database.db, now)).not.toContain(id);
  });

  it('fails when the adapter says the account is not connected', async () => {
    const id = await variant({ connectionStatus: 'not_connected' });
    mock.script(id, [{ kind: 'not_connected', message: 'Connect this account first.' }]);
    expect(await publishVariant(deps, id)).toEqual({
      kind: 'failed',
      failureKind: 'not_connected',
    });
  });

  it('fails without calling anything when there is no adapter for the platform', async () => {
    const id = await variant();
    const result = await publishVariant({ ...deps, providers: new Map() }, id);
    expect(result).toEqual({ kind: 'failed', failureKind: 'not_connected' });
    expect(mock.callCount(id)).toBe(0);
    expect((await read(id)).failureReason).toMatch(/not available in this version/);
  });
});

describe('attempts interrupted by a crash or restart', () => {
  const interrupted = (values: Partial<typeof schema.publicationVariants.$inferInsert> = {}) =>
    variant({
      status: 'publishing',
      attemptCount: 1,
      publishStartedAt: at(-STALE_ATTEMPT_MS - 1000),
      ...values,
    });

  it('marks it published when the platform has the post', async () => {
    const id = await variant();
    mock.script(id, [{ kind: 'crash_after_publishing' }]);
    // Put it back as an attempt that never reported, as a killed worker would leave it.
    await publishVariant(deps, id);
    await database.db
      .update(schema.publicationVariants)
      .set({
        status: 'publishing',
        failureKind: null,
        failureReason: null,
        publishStartedAt: at(-STALE_ATTEMPT_MS - 1000),
      })
      .where(eq(schema.publicationVariants.id, id));

    await recoverInterruptedVariants(deps);
    const row = await read(id);
    expect(row.status).toBe('published');
    expect(row.externalPostId).toBe(postsFor(id)[0]?.externalPostId);
    expect(postsFor(id)).toHaveLength(1);
  });

  it('tries again when nothing had been sent', async () => {
    const id = await interrupted({ providerCheckpoint: null });
    await recoverInterruptedVariants(deps);
    expect(await read(id)).toMatchObject({ status: 'scheduled', attemptCount: 1 });
    now = at(RETRY_DELAYS_MS[0]);
    expect((await publishVariant(deps, id)).kind).toBe('published');
    expect(postsFor(id)).toHaveLength(1);
  });

  it('fails as uncertain, and does not try again, when it cannot tell', async () => {
    const id = await interrupted({ providerCheckpoint: { stage: 'sending' } });
    await recoverInterruptedVariants(deps);
    expect(await read(id)).toMatchObject({ status: 'failed', failureKind: 'uncertain' });
    now = at(minutes(600));
    expect(await findDueVariantIds(database.db, now)).not.toContain(id);
    expect(mock.callCount(id)).toBe(0);
  });

  it('fails as uncertain when the adapter cannot be asked', async () => {
    const id = await interrupted();
    await recoverInterruptedVariants({ ...deps, providers: new Map() });
    expect(await read(id)).toMatchObject({ status: 'failed', failureKind: 'uncertain' });
  });

  it('leaves an attempt alone while it could still be running', async () => {
    const id = await interrupted({ publishStartedAt: at(-STALE_ATTEMPT_MS + 60_000) });
    await recoverInterruptedVariants(deps);
    expect((await read(id)).status).toBe('publishing');
    // And the scheduler never hands a "publishing" variant to another worker.
    expect(await findDueVariantIds(database.db, now)).not.toContain(id);
    expect(await publishVariant(deps, id)).toEqual({ kind: 'skipped' });
  });
});

describe('times missed while the app was not running', () => {
  it('fails a variant found long after its time, instead of publishing it late', async () => {
    const id = await variant({ scheduledAt: at(-MISSED_AFTER_MS - 1000) });
    await failMissedVariants(deps);
    expect(await read(id)).toMatchObject({ status: 'failed', failureKind: 'missed' });
    expect(mock.callCount(id)).toBe(0);
  });

  it('still publishes one that is only a little late', async () => {
    const id = await variant({ scheduledAt: at(-MISSED_AFTER_MS + 60_000) });
    await failMissedVariants(deps);
    expect((await read(id)).status).toBe('scheduled');
    expect((await publishVariant(deps, id)).kind).toBe('published');
  });

  it('does not count a variant that is part-way through its retries as missed', async () => {
    const id = await variant({ scheduledAt: at(-MISSED_AFTER_MS - 1000), attemptCount: 2 });
    await failMissedVariants(deps);
    expect((await read(id)).status).toBe('scheduled');
  });
});

describe('finding what is due', () => {
  it('returns due variants oldest first and nothing else', async () => {
    const older = await variant({ scheduledAt: at(-minutes(30)) });
    const newer = await variant({ scheduledAt: at(-minutes(10)) });
    const future = await variant({ scheduledAt: at(minutes(10)) });
    const draft = await variant({ status: 'draft', scheduledAt: null });
    const due = await findDueVariantIds(database.db, now, 10_000);
    expect(due).toEqual(expect.arrayContaining([older, newer]));
    expect(due.indexOf(older)).toBeLessThan(due.indexOf(newer));
    expect(due).not.toContain(future);
    expect(due).not.toContain(draft);
  });
});

describe('summary', () => {
  it('counts variants by status for the given workspaces only', async () => {
    const { db } = database;
    const organisationId = await insertId(
      db
        .insert(schema.organisations)
        .values({ name: 'Summary', slug: `summary-${randomUUID().slice(0, 8)}` })
        .returning({ id: schema.organisations.id }),
    );
    const own = await insertId(
      db
        .insert(schema.workspaces)
        .values({ organisationId, name: 'Own', slug: 'own' })
        .returning({ id: schema.workspaces.id }),
    );
    const ownBrand = await insertId(
      db
        .insert(schema.brands)
        .values({ workspaceId: own, name: 'B', slug: 'b' })
        .returning({ id: schema.brands.id }),
    );
    const statuses: VariantStatus[] = [
      'scheduled',
      'scheduled',
      'published',
      'failed',
      'draft',
      'cancelled',
    ];
    for (const status of statuses) {
      const accountId = await insertId(
        db
          .insert(schema.socialAccounts)
          .values({
            workspaceId: own,
            brandId: ownBrand,
            platform: 'instagram',
            handle: `s_${randomUUID().slice(0, 12)}`,
          })
          .returning({ id: schema.socialAccounts.id }),
      );
      const postId = await insertId(
        db
          .insert(schema.posts)
          .values({ workspaceId: own, brandId: ownBrand })
          .returning({ id: schema.posts.id }),
      );
      await db.insert(schema.publicationVariants).values({
        workspaceId: own,
        postId,
        socialAccountId: accountId,
        status,
        scheduledAt: status === 'draft' ? null : new Date('2099-01-01T00:00:00Z'),
      });
    }
    expect(await summarisePublishing(db, [own])).toEqual({
      scheduled: 2,
      publishing: 0,
      published: 1,
      failed: 1,
    });
    expect(await summarisePublishing(db, [])).toEqual({
      scheduled: 0,
      publishing: 0,
      published: 0,
      failed: 0,
    });
  });
});
