import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionStatus } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { PublicationVariant } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import {
  MAX_ATTEMPTS,
  MISSED_AFTER_MS,
  RETRY_DELAYS_MS,
  STALE_ATTEMPT_MS,
  failMissedVariants,
  findDueVariantIds,
  nextWakeTime,
  publishVariant,
  recoverInterruptedVariants,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import {
  attachMedia,
  createBrand,
  createOrganisation,
  createWorkspace,
  withDb,
} from './helpers.js';

/** The publishing engine against the real database, with a mock platform and a controlled clock. */
const NOW = new Date('2020-05-10T12:00:00.000Z');
const minutes = (count: number): number => count * 60_000;
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);

let workspaceId: string;
let brandId: string;
let mock: MockProvider;
let now: Date;

/** Runs an engine function inside the app's Durable Object, with the mock platform. */
function run<T>(
  call: (deps: EngineDeps) => T | Promise<T>,
  overrides: Partial<EngineDeps> = {},
): Promise<T> {
  return withDb((db) =>
    call({
      db,
      providers: new Map([['instagram', mock]]),
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => now,
      ...overrides,
    }),
  );
}

let counter = 0;
/** A post with one variant. Due a minute ago unless told otherwise. */
function variant(
  overrides: Partial<typeof schema.publicationVariants.$inferInsert> & {
    connectionStatus?: ConnectionStatus;
  } = {},
): Promise<string> {
  const { connectionStatus = 'connected', ...values } = overrides;
  counter += 1;
  const handle = `engine_${counter}`;
  return withDb((db) => {
    const socialAccountId = db
      .insert(schema.socialAccounts)
      .values({ workspaceId, brandId, platform: 'instagram', handle, connectionStatus })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId })
      .returning({ id: schema.posts.id })
      .get().id;
    return db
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
      .returning({ id: schema.publicationVariants.id })
      .get().id;
  });
}

async function read(variantId: string): Promise<PublicationVariant> {
  const row = await withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );
  if (row === undefined) throw new Error('Variant not found');
  return row;
}

const setVariant = (
  variantId: string,
  values: Partial<typeof schema.publicationVariants.$inferInsert>,
): Promise<void> =>
  withDb((db) => {
    db.update(schema.publicationVariants)
      .set(values)
      .where(eq(schema.publicationVariants.id, variantId))
      .run();
  });

const postsFor = (variantId: string) =>
  mock.published.filter((post) => post.variantId === variantId);

beforeAll(async () => {
  const organisationId = await createOrganisation('Engine');
  workspaceId = await createWorkspace(organisationId, 'Engine');
  brandId = await createBrand(workspaceId, 'Engine');
});

beforeEach(async () => {
  mock = createMockProvider();
  now = NOW;
  // Each test starts with nothing due, so one test's variants never affect the next.
  await withDb((db) => {
    db.update(schema.publicationVariants).set({ status: 'cancelled' }).run();
  });
});

describe('publishing a due variant', () => {
  it('publishes it once and records the platform ID and the time', async () => {
    const id = await variant();
    const result = await run((deps) => publishVariant(deps, id));
    expect(result.kind).toBe('published');
    const row = await read(id);
    expect(row).toMatchObject({ status: 'published', attemptCount: 1, failureReason: null });
    expect(row.publishedAt?.toISOString()).toBe(NOW.toISOString());
    expect(row.externalPostId).toBe(postsFor(id)[0]?.externalPostId);
    expect(postsFor(id)).toHaveLength(1);
  });

  it('records the post address when the platform gives one', async () => {
    const id = await variant();
    mock.script(id, [
      { kind: 'published', externalPostId: 'x1', permalink: 'https://example.test/p/x1' },
    ]);
    await run((deps) => publishVariant(deps, id));
    expect(await read(id)).toMatchObject({
      externalPostId: 'x1',
      externalUrl: 'https://example.test/p/x1',
    });
  });

  it('gives the adapter the caption, the account and the image address', async () => {
    const id = await variant({ caption: 'Hello' });
    const row = await read(id);
    await withDb((db) => {
      const mediaId = db
        .insert(schema.mediaAssets)
        .values({
          workspaceId,
          filename: 'a.jpg',
          storageKey: `${workspaceId}/${crypto.randomUUID()}.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 10,
          width: 1080,
          height: 1350,
        })
        .returning({ id: schema.mediaAssets.id })
        .get().id;
      attachMedia(db, row.postId, [mediaId]);
    });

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
    await run((deps) => publishVariant(deps, id), { providers: new Map([['instagram', spy]]) });
    expect(seen).toEqual([
      {
        caption: 'Hello',
        account: 'connected',
        image: {
          id: expect.any(String),
          url: expect.stringMatching(/^https:\/\/media\.test\/.+\.jpg$/),
          publiclyReachable: true,
          width: 1080,
          height: 1350,
          // Where it is stored, for a provider that sends the bytes itself (LinkedIn).
          storageKey: expect.stringMatching(/\.jpg$/),
          fileSize: expect.any(Number),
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
    expect(await run((deps) => publishVariant(deps, id))).toEqual({ kind: 'skipped' });
    expect(mock.callCount(id)).toBe(0);
    expect(await read(id)).toEqual(before);
  });

  it('does nothing for an ID that does not exist', async () => {
    expect(await run((deps) => publishVariant(deps, crypto.randomUUID()))).toEqual({
      kind: 'skipped',
    });
  });
});

describe('never publishing twice', () => {
  it('publishes once when twenty workers try the same variant at the same moment', async () => {
    const id = await variant();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => run((deps) => publishVariant(deps, id))),
    );
    expect(results.filter((result) => result.kind === 'published')).toHaveLength(1);
    expect(results.filter((result) => result.kind === 'skipped')).toHaveLength(19);
    expect(postsFor(id)).toHaveLength(1);
    expect(mock.callCount(id)).toBe(1);
  });

  it('does nothing when the same job runs again after success', async () => {
    const id = await variant();
    await run((deps) => publishVariant(deps, id));
    expect(await run((deps) => publishVariant(deps, id))).toEqual({ kind: 'skipped' });
    expect(postsFor(id)).toHaveLength(1);
  });

  it('does not retry by itself when the adapter stops after the post went out', async () => {
    const id = await variant();
    mock.script(id, [{ kind: 'crash_after_publishing' }]);
    const result = await run((deps) => publishVariant(deps, id));
    expect(result).toEqual({ kind: 'failed', failureKind: 'uncertain' });
    expect((await read(id)).failureReason).toMatch(/Check the account/);

    // Time passes and the scheduler runs many times: it must never be picked up again.
    now = at(minutes(120));
    expect(await run((deps) => findDueVariantIds(deps.db, now))).not.toContain(id);
    expect(await run((deps) => publishVariant(deps, id))).toEqual({ kind: 'skipped' });
    expect(postsFor(id)).toHaveLength(1);
  });

  it('treats an adapter that throws before sending the same way, because it cannot know', async () => {
    const id = await variant();
    mock.script(id, [{ kind: 'crash_before_publishing' }]);
    expect(await run((deps) => publishVariant(deps, id))).toEqual({
      kind: 'failed',
      failureKind: 'uncertain',
    });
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
      const result = await run((deps) => publishVariant(deps, id));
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
      expect(await run((deps) => findDueVariantIds(deps.db, now))).not.toContain(id);
      expect(await run((deps) => publishVariant(deps, id))).toEqual({ kind: 'skipped' });
      now = new Date(now.getTime() + 1000);
      expect(await run((deps) => findDueVariantIds(deps.db, now))).toContain(id);
    }

    // The fifth attempt is unscripted, so it succeeds.
    expect((await run((deps) => publishVariant(deps, id))).kind).toBe('published');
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
    let last = await run((deps) => publishVariant(deps, id));
    while (last.kind === 'retry_scheduled') {
      now = last.nextAttemptAt;
      last = await run((deps) => publishVariant(deps, id));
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
    expect(await run((deps) => publishVariant(deps, id))).toEqual({
      kind: 'failed',
      failureKind: 'rejected',
    });
    expect(await read(id)).toMatchObject({
      status: 'failed',
      failureKind: 'rejected',
      failureReason: 'The caption is not allowed.',
      nextAttemptAt: null,
    });
    now = at(minutes(600));
    expect(await run((deps) => findDueVariantIds(deps.db, now))).not.toContain(id);
  });

  it('fails when the adapter says the account is not connected', async () => {
    const id = await variant({ connectionStatus: 'not_connected' });
    mock.script(id, [{ kind: 'not_connected', message: 'Connect this account first.' }]);
    expect(await run((deps) => publishVariant(deps, id))).toEqual({
      kind: 'failed',
      failureKind: 'not_connected',
    });
  });

  it('fails without calling anything when there is no adapter for the platform', async () => {
    const id = await variant();
    const result = await run((deps) => publishVariant(deps, id), { providers: new Map() });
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
    await run((deps) => publishVariant(deps, id));
    await setVariant(id, {
      status: 'publishing',
      failureKind: null,
      failureReason: null,
      publishStartedAt: at(-STALE_ATTEMPT_MS - 1000),
    });

    await run(recoverInterruptedVariants);
    const row = await read(id);
    expect(row.status).toBe('published');
    expect(row.externalPostId).toBe(postsFor(id)[0]?.externalPostId);
    expect(postsFor(id)).toHaveLength(1);
  });

  it('tries again when nothing had been sent', async () => {
    const id = await interrupted({ providerCheckpoint: null });
    await run(recoverInterruptedVariants);
    expect(await read(id)).toMatchObject({ status: 'scheduled', attemptCount: 1 });
    now = at(RETRY_DELAYS_MS[0]);
    expect((await run((deps) => publishVariant(deps, id))).kind).toBe('published');
    expect(postsFor(id)).toHaveLength(1);
  });

  it('fails as uncertain, and does not try again, when it cannot tell', async () => {
    const id = await interrupted({ providerCheckpoint: { stage: 'sending' } });
    await run(recoverInterruptedVariants);
    expect(await read(id)).toMatchObject({ status: 'failed', failureKind: 'uncertain' });
    now = at(minutes(600));
    expect(await run((deps) => findDueVariantIds(deps.db, now))).not.toContain(id);
    expect(mock.callCount(id)).toBe(0);
  });

  it('fails as uncertain when the adapter cannot be asked', async () => {
    const id = await interrupted();
    await run(recoverInterruptedVariants, { providers: new Map() });
    expect(await read(id)).toMatchObject({ status: 'failed', failureKind: 'uncertain' });
  });

  it('leaves an attempt alone while it could still be running', async () => {
    const id = await interrupted({ publishStartedAt: at(-STALE_ATTEMPT_MS + 60_000) });
    await run(recoverInterruptedVariants);
    expect((await read(id)).status).toBe('publishing');
    // And the scheduler never hands a "publishing" variant to another worker.
    expect(await run((deps) => findDueVariantIds(deps.db, now))).not.toContain(id);
    expect(await run((deps) => publishVariant(deps, id))).toEqual({ kind: 'skipped' });
  });
});

describe('times missed while the app was not running', () => {
  it('fails a variant found long after its time, instead of publishing it late', async () => {
    const id = await variant({ scheduledAt: at(-MISSED_AFTER_MS - 1000) });
    await run(failMissedVariants);
    expect(await read(id)).toMatchObject({ status: 'failed', failureKind: 'missed' });
    expect(mock.callCount(id)).toBe(0);
  });

  it('still publishes one that is only a little late', async () => {
    const id = await variant({ scheduledAt: at(-MISSED_AFTER_MS + 60_000) });
    await run(failMissedVariants);
    expect((await read(id)).status).toBe('scheduled');
    expect((await run((deps) => publishVariant(deps, id))).kind).toBe('published');
  });

  it('does not count a variant that is part-way through its retries as missed', async () => {
    const id = await variant({ scheduledAt: at(-MISSED_AFTER_MS - 1000), attemptCount: 2 });
    await run(failMissedVariants);
    expect((await read(id)).status).toBe('scheduled');
  });
});

describe('finding what is due', () => {
  it('returns due variants oldest first and nothing else', async () => {
    const older = await variant({ scheduledAt: at(-minutes(30)) });
    const newer = await variant({ scheduledAt: at(-minutes(10)) });
    const future = await variant({ scheduledAt: at(minutes(10)) });
    const draft = await variant({ status: 'draft', scheduledAt: null });
    const due = await run((deps) => findDueVariantIds(deps.db, now, 10_000));
    expect(due).toEqual(expect.arrayContaining([older, newer]));
    expect(due.indexOf(older)).toBeLessThan(due.indexOf(newer));
    expect(due).not.toContain(future);
    expect(due).not.toContain(draft);
  });
});

describe('knowing when to wake', () => {
  it('is null when nothing is waiting', async () => {
    expect(await run((deps) => nextWakeTime(deps.db))).toBeNull();
  });

  it('is the earliest scheduled time, ignoring drafts and finished variants', async () => {
    await variant({ scheduledAt: at(minutes(30)) });
    await variant({ scheduledAt: at(minutes(10)) });
    await variant({ status: 'draft', scheduledAt: null });
    await variant({ status: 'published', scheduledAt: at(minutes(1)) });
    await variant({ status: 'failed', scheduledAt: at(minutes(2)) });
    expect((await run((deps) => nextWakeTime(deps.db)))?.toISOString()).toBe(
      at(minutes(10)).toISOString(),
    );
  });

  it('waits for the end of a retry delay, not the original time', async () => {
    await variant({ scheduledAt: at(-minutes(5)), nextAttemptAt: at(minutes(4)), attemptCount: 1 });
    expect((await run((deps) => nextWakeTime(deps.db)))?.toISOString()).toBe(
      at(minutes(4)).toISOString(),
    );
  });

  it('comes back to check an attempt once it is old enough to count as interrupted', async () => {
    await variant({ status: 'publishing', publishStartedAt: at(0), attemptCount: 1 });
    expect((await run((deps) => nextWakeTime(deps.db)))?.toISOString()).toBe(
      at(STALE_ATTEMPT_MS).toISOString(),
    );
  });
});

describe('one pass of the scheduler', () => {
  it('publishes everything due, fails what was missed, and leaves the future alone', async () => {
    const due = await variant();
    const alsoDue = await variant({ scheduledAt: at(-minutes(20)) });
    const missed = await variant({ scheduledAt: at(-MISSED_AFTER_MS - 1000) });
    const future = await variant({ scheduledAt: at(minutes(5)) });
    const result = await run(runTick);
    expect(result.missed).toBe(1);
    expect(result.results.map((r) => r.kind)).toEqual(['published', 'published']);
    expect((await read(due)).status).toBe('published');
    expect((await read(alsoDue)).status).toBe('published');
    expect((await read(missed)).failureKind).toBe('missed');
    expect((await read(future)).status).toBe('scheduled');
    expect(mock.published).toHaveLength(2);
  });

  it('carries on after one variant fails', async () => {
    const bad = await variant({ scheduledAt: at(-minutes(10)) });
    const good = await variant();
    mock.script(bad, [{ kind: 'rejected', message: 'No.' }]);
    await run(runTick);
    expect((await read(bad)).status).toBe('failed');
    expect((await read(good)).status).toBe('published');
  });
});
