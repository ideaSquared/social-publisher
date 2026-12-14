import { runDurableObjectAlarm } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { MAX_SLEEP_MS, RETRY_WAKE_MS, createScheduler } from '../src/publishing/scheduler.js';
import type { AlarmStorage } from '../src/publishing/scheduler.js';
import {
  appStub,
  createBrand,
  createOrganisation,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';

/**
 * The scheduler in the real Durable Object, with its real alarm. Time is real here, so
 * variants are made due a moment ago or far ahead.
 */
let workspaceId: string;
let brandId: string;
let counter = 0;

function variant(scheduledAt: Date, caption = 'From the scheduler test'): Promise<string> {
  counter += 1;
  const handle = `scheduler_${counter}`;
  return withDb((db) => {
    const socialAccountId = db
      .insert(schema.socialAccounts)
      .values({
        workspaceId,
        brandId,
        platform: 'instagram',
        handle,
        connectionStatus: 'connected',
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId })
      .returning({ id: schema.posts.id })
      .get().id;
    return db
      .insert(schema.publicationVariants)
      .values({ workspaceId, postId, socialAccountId, caption, status: 'scheduled', scheduledAt })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
  });
}

const read = (variantId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );
const alarmTime = () => inApp((_app, state) => state.storage.getAlarm());
const plan = () => inApp((app) => app.scheduler.plan());

beforeAll(async () => {
  const organisationId = await createOrganisation('Scheduler');
  workspaceId = await createWorkspace(organisationId, 'Scheduler');
  brandId = await createBrand(workspaceId, 'Scheduler');
});

beforeEach(async () => {
  await withDb((db) => {
    db.update(schema.publicationVariants).set({ status: 'cancelled' }).run();
  });
});

describe('the scheduler in the Durable Object', () => {
  it('always has a wake-up pending, even before anything is scheduled', async () => {
    const alarm = await alarmTime();
    expect(alarm).not.toBeNull();
    expect(alarm ?? 0).toBeLessThanOrEqual(Date.now() + MAX_SLEEP_MS);
  });

  it('sets the alarm for the moment the next variant is due', async () => {
    const soon = new Date(Date.now() + 10 * 60_000);
    await variant(new Date(Date.now() + 30 * 60_000));
    await variant(soon);
    await plan();
    expect(await alarmTime()).toBe(soon.getTime());
  });

  it('never sleeps longer than the maximum, however far ahead the next variant is', async () => {
    await variant(new Date(Date.now() + 7 * 24 * 60 * 60_000));
    const before = Date.now();
    await plan();
    const alarm = (await alarmTime()) ?? 0;
    expect(alarm).toBeGreaterThanOrEqual(before + MAX_SLEEP_MS);
    expect(alarm).toBeLessThanOrEqual(Date.now() + MAX_SLEEP_MS);
  });

  it('publishes what is due when the alarm fires, then sets the next alarm', async () => {
    const due = await variant(new Date(Date.now() - 1000));
    const later = new Date(Date.now() + 20 * 60_000);
    const future = await variant(later);
    await plan();
    expect(await runDurableObjectAlarm(appStub())).toBe(true);

    const published = await read(due);
    expect(published?.status).toBe('published');
    expect(published?.externalPostId).toMatch(/^mock_/);
    expect((await read(future))?.status).toBe('scheduled');
    expect(await alarmTime()).toBe(later.getTime());
    const posts = await inApp((app) =>
      app.mockProvider?.published.filter((p) => p.variantId === due),
    );
    expect(posts).toHaveLength(1);
  });

  it('does not publish twice when the alarm fires again', async () => {
    const due = await variant(new Date(Date.now() - 1000));
    await plan();
    await runDurableObjectAlarm(appStub());
    await inApp((app) => app.scheduler.wake());
    await inApp((app) => app.scheduler.wake());
    const posts = await inApp((app) =>
      app.mockProvider?.published.filter((p) => p.variantId === due),
    );
    expect(posts).toHaveLength(1);
  });

  it('comes back after a retry delay when the platform has a temporary error', async () => {
    const id = await variant(new Date(Date.now() - 1000), 'Busy [retry]');
    await inApp((app) => app.scheduler.wake());
    const row = await read(id);
    expect(row).toMatchObject({ status: 'scheduled', attemptCount: 1 });
    expect(await alarmTime()).toBe(row?.nextAttemptAt?.getTime());
  });
});

describe('when a wake-up itself fails', () => {
  it('logs it and tries again a minute later, instead of stopping for good', async () => {
    const set: number[] = [];
    const alarms: AlarmStorage = {
      getAlarm: async () => null,
      setAlarm: async (time) => {
        set.push(typeof time === 'number' ? time : time.getTime());
      },
      deleteAlarm: async () => undefined,
    };
    await variant(new Date(Date.now() - 1000));
    const errors: string[] = [];
    const before = Date.now();
    await withDb((db) =>
      createScheduler({
        alarms,
        logger: { ...silentLogger, error: (message) => errors.push(message) },
        engine: {
          db,
          // A registry that breaks, standing in for any unexpected failure during a run.
          providers: {
            get: () => {
              throw new Error('registry is broken');
            },
          } as never,
          logger: silentLogger,
          media: { publicUrl: (key) => key, publiclyReachable: true },
        },
      }).wake(),
    );
    expect(errors).toContain('Scheduler run failed');
    expect(set).toHaveLength(1);
    expect(set[0]).toBeGreaterThanOrEqual(before + RETRY_WAKE_MS);
    expect(set[0]).toBeLessThanOrEqual(Date.now() + RETRY_WAKE_MS);
  });

  it('still plans the next wake-up when housekeeping fails', async () => {
    const set: number[] = [];
    const alarms: AlarmStorage = {
      getAlarm: async () => null,
      setAlarm: async (time) => {
        set.push(typeof time === 'number' ? time : time.getTime());
      },
      deleteAlarm: async () => undefined,
    };
    const errors: string[] = [];
    await withDb((db) =>
      createScheduler({
        alarms,
        logger: { ...silentLogger, error: (message) => errors.push(message) },
        housekeeping: async () => {
          throw new Error('cleanup broke');
        },
        engine: {
          db,
          providers: new Map(),
          logger: silentLogger,
          media: { publicUrl: (key) => key, publiclyReachable: true },
        },
      }).wake(),
    );
    expect(errors).toEqual(['Housekeeping failed']);
    expect(set).toHaveLength(1);
  });
});
