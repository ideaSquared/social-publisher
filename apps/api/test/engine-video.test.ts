import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PostDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import {
  MAX_PROCESSING_MS,
  MIN_PROCESSING_WAIT_MS,
  failMissedVariants,
  findDueVariantIds,
  publishVariant,
  recoverInterruptedVariants,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import type { PublishOutcome } from '../src/publishing/provider.js';
import { ContentClient } from './content-helpers.js';
import { createBrand, createOrganisation, createUser, createWorkspace, withDb } from './helpers.js';
import { storeVideo } from './video-helpers.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const MINUTE = 60_000;
const ids = { ws: '', brand: '', account: '' };
let alice: ContentClient;
let mock: MockProvider;

const waiting = (mayPublish = false, retryAfterMs = MINUTE): PublishOutcome => ({
  kind: 'in_progress',
  message: 'The platform is still processing the video.',
  retryAfterMs,
  mayPublish,
});

function run<T>(call: (deps: EngineDeps) => T | Promise<T>, at: Date): Promise<T> {
  return withDb((db) =>
    call({
      db,
      providers: new Map([['instagram', mock]]),
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => at,
    }),
  );
}

const after = (minutes: number): Date => new Date(NOW.getTime() + minutes * MINUTE);

async function dueVideo(caption = 'A reel', scheduledAt = new Date(NOW.getTime() - MINUTE)) {
  const video = await storeVideo(ids.ws);
  const created = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
    brandId: ids.brand,
    title: 'Reel',
    videoAssetId: video.id,
    variants: [{ socialAccountId: ids.account, caption, scheduledAt: '2099-05-01T09:00:00.000Z' }],
  });
  expect(created.status).toBe(201);
  const post = created.body.post as PostDto;
  const variantId = post.variants[0]?.id ?? '';
  await withDb((db) => {
    db.update(schema.publicationVariants)
      .set({ scheduledAt })
      .where(eq(schema.publicationVariants.id, variantId))
      .run();
  });
  return { variantId, videoKey: video.storageKey };
}

const rowOf = (variantId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.id, variantId))
      .get(),
  );

beforeAll(async () => {
  const org = await createOrganisation('Engine video org');
  const user = await createUser('engine_video', { organisationId: org, role: 'owner' });
  ids.ws = await createWorkspace(org, 'engine video ws');
  ids.brand = await createBrand(ids.ws, 'Engine video brand');
  alice = new ContentClient().as(user.id);
  const response = await alice.post(`/api/v1/brands/${ids.brand}/accounts`, {
    platform: 'instagram',
    handle: 'eng_vid',
  });
  ids.account = response.body.account.id as string;
});

describe('a video the platform is still processing', () => {
  it('is kept with its checkpoint, is not an attempt, and is asked again after the wait', async () => {
    mock = createMockProvider('instagram');
    const { variantId, videoKey } = await dueVideo();
    mock.script(variantId, [waiting()]);
    // What the adapter saved on an earlier look: a container the platform is processing.
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ providerCheckpoint: { stage: 'container', kind: 'reel', containerId: 'c-1' } })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });

    const first = await run((deps) => publishVariant(deps, variantId), NOW);
    expect(first.kind).toBe('processing');
    const waitingRow = await rowOf(variantId);
    expect(waitingRow?.status).toBe('scheduled');
    expect(waitingRow?.attemptCount).toBe(0);
    expect(waitingRow?.processingStartedAt?.getTime()).toBe(NOW.getTime());
    expect(waitingRow?.nextAttemptAt?.getTime()).toBe(NOW.getTime() + MINUTE);
    expect(waitingRow?.publishStartedAt).toBeNull();
    // The checkpoint names what the platform holds, so the engine does not clear it.
    expect(waitingRow?.providerCheckpoint).toEqual({
      stage: 'container',
      kind: 'reel',
      containerId: 'c-1',
    });
    expect(mock.published).toHaveLength(0);

    // Not due during the wait, due after it.
    expect(await run((deps) => findDueVariantIds(deps.db, after(0.5)), after(0.5))).not.toContain(
      variantId,
    );
    expect(await run((deps) => findDueVariantIds(deps.db, after(1.01)), after(1.01))).toContain(
      variantId,
    );

    const second = await run((deps) => publishVariant(deps, variantId), after(1.01));
    expect(second.kind).toBe('published');
    const done = await rowOf(variantId);
    expect(done?.status).toBe('published');
    expect(done?.processingStartedAt).toBeNull();
    expect(done?.attemptCount).toBe(1);
    expect(mock.callCount(variantId)).toBe(2);
    // The address the platform fetched the video from is the public one.
    expect(mock.published).toHaveLength(1);
    expect(mock.published[0]?.videoUrl).toBe(`https://media.test/${videoKey}`);
  });

  it('never posts twice, however many times it has to wait', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo();
    mock.script(variantId, [waiting(), waiting(true), waiting(), waiting()]);
    for (let minute = 0; minute < 8; minute += 1) {
      await run((deps) => runTick(deps), after(minute * 1.1));
    }
    expect(mock.published.filter((post) => post.variantId === variantId)).toHaveLength(1);
    expect((await rowOf(variantId))?.status).toBe('published');
    expect(mock.callCount(variantId)).toBe(5);
  });

  it('does not use up the attempts that temporary errors are allowed', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo();
    mock.script(variantId, [
      ...Array.from({ length: 12 }, () => waiting()),
      { kind: 'retry', message: 'Temporary.' },
    ]);
    for (let step = 0; step < 13; step += 1) {
      await run((deps) => publishVariant(deps, variantId), after(step * 1.1));
    }
    const row = await rowOf(variantId);
    // Twelve waits and then one temporary error: the first attempt of five, so it is retried.
    expect(row?.status).toBe('scheduled');
    expect(row?.attemptCount).toBe(1);
    expect(row?.processingStartedAt).toBeNull();
    expect(row?.providerCheckpoint).toBeNull();
  });

  it('is not marked stale, missed or recovered while it waits', async () => {
    mock = createMockProvider('instagram');
    // Scheduled 5 hours 50 minutes ago: only a few minutes short of "missed".
    const { variantId } = await dueVideo(
      'A reel',
      new Date(NOW.getTime() - (5 * 60 + 50) * MINUTE),
    );
    mock.script(variantId, [waiting()]);
    await run((deps) => publishVariant(deps, variantId), NOW);
    // 20 minutes later it is 6 hours 10 minutes after its time, and still has no counted attempt.
    expect(await run((deps) => failMissedVariants(deps), after(20))).toBe(0);
    expect(await run((deps) => recoverInterruptedVariants(deps), after(120))).toBe(0);
    const row = await rowOf(variantId);
    expect(row?.status).toBe('scheduled');
    expect(row?.attemptCount).toBe(0);
    const result = await run((deps) => publishVariant(deps, variantId), after(20));
    expect(result.kind).toBe('published');
  });

  it('gives up after the allowed time with a clear failure, and never publishes, when nothing can be public', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo();
    mock.script(
      variantId,
      Array.from({ length: 60 }, () => waiting(false)),
    );
    let last = 'processing';
    for (let minute = 0; minute <= 35; minute += 1) {
      const result = await run((deps) => publishVariant(deps, variantId), after(minute));
      if (result.kind === 'failed') {
        last = result.failureKind;
        break;
      }
    }
    expect(last).toBe('gave_up');
    const row = await rowOf(variantId);
    expect(row?.status).toBe('failed');
    expect(row?.failureKind).toBe('gave_up');
    expect(row?.failureReason).toContain('after 30 minutes');
    expect(row?.failureReason).toContain('Nothing was published');
    expect(row?.processingStartedAt).toBeNull();
    expect(mock.published).toHaveLength(0);
    // The wait is bounded by the total time, not by the number of checks.
    expect(MAX_PROCESSING_MS).toBe(30 * MINUTE);
    expect(mock.callCount(variantId)).toBeLessThanOrEqual(32);
  });

  it('gives up as unclear, never as not published, when the platform may publish it by itself', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo();
    mock.script(
      variantId,
      Array.from({ length: 60 }, () => waiting(true)),
    );
    for (let minute = 0; minute <= 35; minute += 1) {
      const result = await run((deps) => publishVariant(deps, variantId), after(minute));
      if (result.kind === 'failed') break;
    }
    const row = await rowOf(variantId);
    expect(row?.failureKind).toBe('uncertain');
    expect(row?.failureReason).toContain('Check the account');
    // An unclear result is never sent again by the engine.
    expect(await run((deps) => findDueVariantIds(deps.db, after(90)), after(90))).not.toContain(
      variantId,
    );
    expect(mock.callCount(variantId)).toBeLessThanOrEqual(32);
  });

  it('waits at least the minimum, whatever the adapter asks for', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo();
    mock.script(variantId, [waiting(false, 1)]);
    await run((deps) => publishVariant(deps, variantId), NOW);
    expect((await rowOf(variantId))?.nextAttemptAt?.getTime()).toBe(
      NOW.getTime() + MIN_PROCESSING_WAIT_MS,
    );
  });

  it('carries on after an interruption in the middle of processing, without sending again', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo();
    // The process died while checking: the variant is "publishing", its checkpoint says processing.
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({
          status: 'publishing',
          attemptCount: 1,
          publishStartedAt: new Date(NOW.getTime() - 11 * MINUTE),
          processingStartedAt: new Date(NOW.getTime() - 15 * MINUTE),
          providerCheckpoint: { stage: 'processing', kind: 'mock' },
        })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    expect(await run((deps) => recoverInterruptedVariants(deps), NOW)).toBe(1);
    const row = await rowOf(variantId);
    expect(row?.status).toBe('scheduled');
    expect(row?.attemptCount).toBe(0);
    // The wait started before the interruption is kept, so the total is still bounded.
    expect(row?.processingStartedAt?.getTime()).toBe(NOW.getTime() - 15 * MINUTE);
    expect(row?.providerCheckpoint).toEqual({ stage: 'processing', kind: 'mock' });
    const done = await run((deps) => publishVariant(deps, variantId), after(2));
    expect(done.kind).toBe('published');
    expect(mock.published).toHaveLength(1);
  });

  it('still fails an interrupted attempt as unclear when the platform cannot say, and does not wait for it', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo();
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({
          status: 'publishing',
          attemptCount: 1,
          publishStartedAt: new Date(NOW.getTime() - 11 * MINUTE),
          providerCheckpoint: { stage: 'publishing' },
        })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    await run((deps) => recoverInterruptedVariants(deps), NOW);
    expect((await rowOf(variantId))?.failureKind).toBe('uncertain');
    expect(mock.published).toHaveLength(0);
  });

  it('shows a video post to the mock platform as processing first when the caption asks', async () => {
    mock = createMockProvider('instagram');
    const { variantId } = await dueVideo('Slow one [processing]');
    expect((await run((deps) => publishVariant(deps, variantId), NOW)).kind).toBe('processing');
    expect((await run((deps) => publishVariant(deps, variantId), after(2))).kind).toBe('published');
    expect(mock.published).toHaveLength(1);
  });
});
