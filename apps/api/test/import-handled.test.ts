import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  ApprovalListDto,
  CalendarEntryDto,
  CreatedImportKeyDto,
  PostDto,
  ReadyToPostDto,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import {
  findDueVariantIds,
  markManualVariantsReady,
  publishVariant,
  runTick,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import { variantIsAutomatic, variantIsManual } from '../src/accounts/publish-mode.js';
import { and, inArray } from 'drizzle-orm';
import {
  Client,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';
import { importCall } from './import-helpers.js';
import { testTimes } from './schedule-helpers.js';

/**
 * Accounts the import API records as already posted, or scheduled, on the platform itself
 * (`handledOutside`). The app must never publish them.
 *
 *   Org A: alice (owner); workspace "Handled Studio" (schedule settings saved; week 1 starts
 *   Monday 5 Jan 2099); brand "Handled Brand": Instagram hb_ig, Facebook "HB Page" (both
 *   linked to Meta, so the app would publish them), LinkedIn hb-co, X hb_x.
 */
const ids = { org: '', studio: '', brand: '' };
const keys = { full: '', build: '', drafts: '' };
let alice: Client;
let counter = 0;

const PAST = '2026-11-30T12:00:00Z';
const PAST_MS = Date.parse(PAST);
const FUTURE = '2099-03-02T09:30:00Z';

type Body = Record<string, unknown>;

/** Instagram and LinkedIn and X, planned for week 1, Tuesday. */
function body(overrides: Body = {}): Body {
  return {
    brand: 'Handled Brand',
    title: 'Old post',
    format: 'text',
    // One slot per post: each account has a single slot a day in the test posting times.
    plannedWeek: 1 + Math.floor(counter / 7),
    plannedWeekday: 1 + (counter % 7),
    variants: [
      { platform: 'Instagram', caption: 'An Instagram caption.' },
      { platform: 'LinkedIn', caption: 'A LinkedIn caption.' },
      { platform: 'X', caption: 'An X caption.' },
    ],
    ...overrides,
  };
}

/** A fresh key for each test, so tests do not touch each other's posts. */
const nextKey = (): string => {
  counter += 1;
  return `ISQ-H${String(counter).padStart(2, '0')}`;
};

const put = (postKey: string, payload: unknown, useKey: string = keys.full) =>
  importCall('PUT', `/posts/${postKey}`, { key: useKey, body: payload });

const dbPost = (postKey: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.posts)
      .all()
      .find((post) => post.importRef === postKey),
  );

async function variantsOf(postKey: string) {
  const post = await dbPost(postKey);
  return withDb((db) =>
    db
      .select({ variant: schema.publicationVariants, platform: schema.socialAccounts.platform })
      .from(schema.publicationVariants)
      .innerJoin(
        schema.socialAccounts,
        eq(schema.socialAccounts.id, schema.publicationVariants.socialAccountId),
      )
      .where(eq(schema.publicationVariants.postId, post?.id ?? ''))
      .all()
      .map((row) => ({ ...row.variant, platform: row.platform })),
  );
}

const byPlatform = async (postKey: string, platform: string) => {
  const found = (await variantsOf(postKey)).find((variant) => variant.platform === platform);
  if (found === undefined) throw new Error(`No ${platform} variant on ${postKey}`);
  return found;
};

const run = <T>(call: (deps: EngineDeps) => T | Promise<T>, now: Date): Promise<T> =>
  withDb((db) =>
    call({
      db,
      providers: new Map([
        ['instagram', instagram],
        ['facebook', facebook],
        ['linkedin', linkedin],
        ['x', xProvider],
      ]),
      logger: silentLogger,
      media: {
        publicUrl: (storageKey) => `https://media.test/${storageKey}`,
        publiclyReachable: true,
      },
      now: () => now,
    }),
  );
const instagram = createMockProvider('instagram');
const facebook = createMockProvider('facebook');
const linkedin = createMockProvider('linkedin');
const xProvider = createMockProvider('x');

const calendarFor = async (from: string, to: string): Promise<CalendarEntryDto[]> =>
  (
    await alice.get(
      `/api/v1/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    )
  ).body.entries as CalendarEntryDto[];

beforeAll(async () => {
  ids.org = await createOrganisation('Handled org');
  await createUser('handled_alice', { organisationId: ids.org, role: 'owner' });
  ids.studio = await createWorkspace(ids.org, 'Handled Studio');
  ids.brand = await createBrand(ids.studio, 'Handled Brand');
  await withDb((db) => {
    const meta = db
      .insert(schema.metaConnections)
      .values({
        organisationId: ids.org,
        tokenCiphertext: 'not-used-by-the-mock',
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      })
      .returning({ id: schema.metaConnections.id })
      .get();
    for (const [platform, handle] of [
      ['instagram', 'hb_ig'],
      ['facebook', 'HB Page'],
      ['linkedin', 'hb-co'],
      ['x', 'hb_x'],
    ] as const) {
      db.insert(schema.socialAccounts)
        .values({
          workspaceId: ids.studio,
          brandId: ids.brand,
          platform,
          handle,
          ...(platform === 'instagram' || platform === 'facebook'
            ? { metaConnectionId: meta.id }
            : {}),
        })
        .run();
    }
  });
  alice = await new Client().signIn('handled_alice@example.test');
  for (const scope of ['full', 'build', 'drafts'] as const) {
    const made = await alice.post(`/api/v1/organisations/${ids.org}/import-keys`, {
      name: `Handled ${scope}`,
      scope,
    });
    expect(made.status).toBe(201);
    keys[scope] = (made.body as CreatedImportKeyDto).secret;
  }
  const settings = await alice.put(`/api/v1/workspaces/${ids.studio}/schedule-settings`, {
    week1Start: '2099-01-05',
    breakStart: null,
    breakWeeks: 0,
    times: testTimes,
  });
  expect(settings.status).toBe(200);
});

describe('recording accounts as handled outside the app', () => {
  it('records the listed accounts as posted at that time and leaves the rest for approval', async () => {
    const key = nextKey();
    const response = await put(
      key,
      body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }),
    );
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({
      outcome: 'created',
      approvalState: 'awaiting_approval',
    });
    expect(response.body.message).toMatch(/1 of its 3 accounts is recorded as handled outside/);
    const byName = Object.fromEntries(
      (response.body.variants as Array<{ platform: string; handledOutsideAt: string | null }>).map(
        (variant) => [variant.platform, variant.handledOutsideAt],
      ),
    );
    expect(byName).toEqual({
      instagram: '2026-11-30T12:00:00.000Z',
      linkedin: null,
      x: null,
    });

    const handled = await byPlatform(key, 'instagram');
    expect(handled).toMatchObject({
      status: 'published',
      handledOutside: true,
      externalPostId: null,
      scheduledAt: null,
      plannedAt: null,
    });
    expect(handled.publishedAt?.getTime()).toBe(PAST_MS);
    // The others are drafts waiting for approval, as ever.
    for (const platform of ['linkedin', 'x']) {
      expect(await byPlatform(key, platform)).toMatchObject({
        status: 'draft',
        handledOutside: false,
        publishedAt: null,
      });
    }
  });

  it('needs no approval, media or planned slot when every account is handled outside', async () => {
    const key = nextKey();
    const response = await put(key, {
      brand: 'Handled Brand',
      title: 'History only',
      variants: [
        { platform: 'Instagram', caption: 'Old caption.' },
        { platform: 'Facebook', caption: 'Old caption.' },
      ],
      handledOutside: [
        { platform: 'Instagram', at: PAST },
        { platform: 'Facebook', at: PAST },
      ],
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({ approvalState: 'not_needed', warnings: [] });
    expect(response.body.message).toMatch(/All 2 accounts are recorded as handled outside/);
    const variants = await variantsOf(key);
    expect(variants.every((v) => v.status === 'published' && v.handledOutside)).toBe(true);

    const approvals = (await alice.get('/api/v1/approvals')).body as ApprovalListDto;
    expect(approvals.items.some((item) => item.post.importRef === key)).toBe(false);
    expect((await alice.get('/api/v1/approvals?state=rejected')).body.items).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ post: expect.objectContaining({ importRef: key }) }),
      ]),
    );
  });

  it('shows it on the calendar and the posts list at the time, flagged', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'LinkedIn', at: PAST }] }));
    const entries = await calendarFor('2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z');
    const entry = entries.find((e) => e.postCode === key && e.platform === 'linkedin');
    expect(entry).toMatchObject({
      at: '2026-11-30T12:00:00.000Z',
      status: 'published',
      handledOutside: true,
    });
    // The app's own accounts are not on that day: they have planned times in 2099.
    expect(entries.filter((e) => e.postCode === key)).toHaveLength(1);

    const list = (await alice.get('/api/v1/posts')).body.posts as PostDto[];
    const post = list.find((p) => p.importRef === key);
    const variant = post?.variants.find((v) => v.platform === 'linkedin');
    expect(variant).toMatchObject({
      handledOutside: true,
      status: 'published',
      publishedAt: '2026-11-30T12:00:00.000Z',
      publishMode: 'manual',
      removal: 'by_hand',
    });
  });

  it('records a time that has not come yet as published at that time, for the label to say so', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: FUTURE }] }));
    const instagramVariant = await byPlatform(key, 'instagram');
    expect(instagramVariant).toMatchObject({ status: 'published', handledOutside: true });
    expect(instagramVariant.publishedAt?.toISOString()).toBe('2099-03-02T09:30:00.000Z');
    const entries = await calendarFor('2099-03-02T00:00:00Z', '2099-03-03T00:00:00Z');
    expect(entries.find((e) => e.postCode === key && e.platform === 'instagram')).toMatchObject({
      at: '2099-03-02T09:30:00.000Z',
      handledOutside: true,
    });
  });

  it('accepts a time with an offset and stores it in UTC', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'X', at: '2026-06-01T13:00:00+01:00' }] }));
    expect((await byPlatform(key, 'x')).publishedAt?.toISOString()).toBe(
      '2026-06-01T12:00:00.000Z',
    );
  });

  it('names an account when the platform has several, and refuses to guess otherwise', async () => {
    await withDb((db) => {
      db.insert(schema.socialAccounts)
        .values({
          workspaceId: ids.studio,
          brandId: ids.brand,
          platform: 'tiktok',
          handle: 'hb_tt_a',
        })
        .run();
      db.insert(schema.socialAccounts)
        .values({
          workspaceId: ids.studio,
          brandId: ids.brand,
          platform: 'tiktok',
          handle: 'hb_tt_b',
        })
        .run();
    });
    const key = nextKey();
    const response = await put(key, {
      brand: 'Handled Brand',
      title: 'Two TikToks',
      variants: [
        { platform: 'TikTok', account: 'hb_tt_a', caption: 'A' },
        { platform: 'TikTok', account: 'hb_tt_b', caption: 'B' },
      ],
      handledOutside: [{ platform: 'TikTok', account: '@hb_tt_a', at: PAST }],
    });
    expect(response.status).toBe(201);
    expect(response.body.approvalState).toBe('awaiting_approval');
    const variants = await variantsOf(key);
    expect(variants.filter((v) => v.handledOutside)).toHaveLength(1);
  });
});

describe('the app never publishes an account handled outside it', () => {
  it('is not due, not claimed, not marked ready, not published by a tick, whatever the time', async () => {
    const key = nextKey();
    await put(
      key,
      body({
        handledOutside: [
          { platform: 'Instagram', at: PAST },
          { platform: 'LinkedIn', at: FUTURE },
        ],
      }),
    );
    const handled = [await byPlatform(key, 'instagram'), await byPlatform(key, 'linkedin')];
    const ids_ = handled.map((variant) => variant.id);
    const later = new Date('2100-06-01T00:00:00Z');
    for (const now of [new Date('2026-12-15T00:00:00Z'), new Date(PAST_MS), later]) {
      const due = await run((deps) => findDueVariantIds(deps.db, now), now);
      expect(due.some((id) => ids_.includes(id))).toBe(false);
      expect(await run((deps) => markManualVariantsReady(deps), now)).toBeGreaterThanOrEqual(0);
      const tick = await run((deps) => runTick(deps), now);
      expect(tick.results).toEqual([]);
      for (const id of ids_) {
        expect(await run((deps) => publishVariant(deps, id), now)).toEqual({ kind: 'skipped' });
      }
    }
    expect(instagram.published).toEqual([]);
    expect(linkedin.published).toEqual([]);
    for (const id of ids_) {
      expect(instagram.callCount(id)).toBe(0);
      expect(linkedin.callCount(id)).toBe(0);
    }
    const after = [await byPlatform(key, 'instagram'), await byPlatform(key, 'linkedin')];
    expect(after.map((v) => v.status)).toEqual(['published', 'published']);
    expect(after.every((v) => v.attemptCount === 0 && v.externalPostId === null)).toBe(true);
  });

  it('is manual in the SQL twins even if its row were somehow made due, so it is never claimed', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    const variant = await byPlatform(key, 'instagram');
    // Corrupt the row on purpose: a due, scheduled Instagram variant of a linked account.
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'scheduled', scheduledAt: new Date(PAST_MS) })
        .where(eq(schema.publicationVariants.id, variant.id))
        .run();
      db.update(schema.posts)
        .set({ approvalState: 'approved' })
        .where(eq(schema.posts.id, variant.postId))
        .run();
    });
    const now = new Date('2026-12-15T00:00:00Z');
    const claimable = await withDb((db) =>
      db
        .select({ id: schema.publicationVariants.id })
        .from(schema.publicationVariants)
        .where(and(eq(schema.publicationVariants.id, variant.id), variantIsAutomatic(db)))
        .all(),
    );
    const manual = await withDb((db) =>
      db
        .select({ id: schema.publicationVariants.id })
        .from(schema.publicationVariants)
        .where(and(inArray(schema.publicationVariants.id, [variant.id]), variantIsManual(db)))
        .all(),
    );
    expect(claimable).toEqual([]);
    expect(manual).toHaveLength(1);
    expect(await run((deps) => findDueVariantIds(deps.db, now), now)).not.toContain(variant.id);
    expect(await run((deps) => publishVariant(deps, variant.id), now)).toEqual({ kind: 'skipped' });
    expect(instagram.callCount(variant.id)).toBe(0);
  });

  it('does not appear in Ready to post, even after a tick', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'X', at: PAST }] }));
    await run((deps) => runTick(deps), new Date('2026-12-15T00:00:00Z'));
    const ready = (await alice.get('/api/v1/ready-to-post')).body as ReadyToPostDto;
    expect(ready.items.some((item) => item.postCode === key)).toBe(false);
  });

  it('is left out when the owner approves the rest of the post, and the app posts only the others', async () => {
    const key = nextKey();
    const created = await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    const approved = await alice.post(`/api/v1/posts/${created.body.postId}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.scheduledAccounts).toBe(2);
    expect(await byPlatform(key, 'instagram')).toMatchObject({
      status: 'published',
      handledOutside: true,
      scheduledAt: null,
    });
    expect((await byPlatform(key, 'linkedin')).status).toBe('scheduled');
    // Post now skips it too.
    const now = await alice.post(`/api/v1/posts/${created.body.postId}/publish-now`, {});
    expect(now.status).toBe(200);
    expect((await byPlatform(key, 'instagram')).status).toBe('published');
    expect(
      (now.body.results as Array<{ platform: string; outcome: string }>).find(
        (r) => r.platform === 'instagram',
      )?.outcome,
    ).toBe('skipped');
  });
});

describe('sending it again', () => {
  it('changes nothing when the same thing is sent twice', async () => {
    const key = nextKey();
    const payload = body({ handledOutside: [{ platform: 'Instagram', at: PAST }] });
    await put(key, payload);
    const before = await dbPost(key);
    const again = await put(key, payload);
    expect(again.status).toBe(200);
    expect(again.body.outcome).toBe('unchanged');
    expect((await dbPost(key))?.contentHash).toBe(before?.contentHash);
    expect((await byPlatform(key, 'instagram')).handledOutside).toBe(true);
  });

  it('does not change the hash of a post that has no handledOutside', async () => {
    const key = nextKey();
    await put(key, body());
    const first = await dbPost(key);
    await put(key, body({ handledOutside: [] }));
    expect((await dbPost(key))?.contentHash).toBe(first?.contentHash);
  });

  it('moves an account from the normal flow to handled outside, even after it was approved', async () => {
    const key = nextKey();
    const noImage = {
      variants: [
        { platform: 'LinkedIn', caption: 'A LinkedIn caption.' },
        { platform: 'X', caption: 'An X caption.' },
      ],
    };
    const created = await put(key, body(noImage));
    const approved = await alice.post(`/api/v1/posts/${created.body.postId}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect((await byPlatform(key, 'linkedin')).status).toBe('scheduled');

    const moved = await put(
      key,
      body({ ...noImage, handledOutside: [{ platform: 'LinkedIn', at: PAST }] }),
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.outcome).toBe('reopened_for_approval');
    expect(await byPlatform(key, 'linkedin')).toMatchObject({
      status: 'published',
      handledOutside: true,
      scheduledAt: null,
    });
    // The others wait for approval again, with nothing scheduled.
    expect(await byPlatform(key, 'x')).toMatchObject({ status: 'draft', scheduledAt: null });
    expect((await dbPost(key))?.approvalState).toBe('awaiting_approval');
  });

  it('turns a waiting post into one that needs no approval once every account is listed', async () => {
    const key = nextKey();
    await put(key, body());
    const response = await put(
      key,
      body({
        handledOutside: [
          { platform: 'Instagram', at: PAST },
          { platform: 'LinkedIn', at: PAST },
          { platform: 'X', at: PAST },
        ],
      }),
    );
    expect(response.body).toMatchObject({ outcome: 'updated', approvalState: 'not_needed' });
    expect((await dbPost(key))?.approvalState).toBe('not_needed');
  });

  it('updates the time when the sheet changes it, and the caption of a recorded account', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    const response = await put(
      key,
      body({
        variants: [
          { platform: 'Instagram', caption: 'Reworded.' },
          { platform: 'LinkedIn', caption: 'A LinkedIn caption.' },
          { platform: 'X', caption: 'An X caption.' },
        ],
        handledOutside: [{ platform: 'Instagram', at: '2026-12-01T09:00:00Z' }],
      }),
    );
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(await byPlatform(key, 'instagram')).toMatchObject({
      status: 'published',
      handledOutside: true,
      caption: 'Reworded.',
    });
    expect((await byPlatform(key, 'instagram')).publishedAt?.toISOString()).toBe(
      '2026-12-01T09:00:00.000Z',
    );
  });

  it('refuses to move an account the app has published, saying why, and changes nothing', async () => {
    const key = nextKey();
    await put(key, body());
    const linkedinVariant = await byPlatform(key, 'linkedin');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: new Date(PAST_MS), externalPostId: 'urn:li:123' })
        .where(eq(schema.publicationVariants.id, linkedinVariant.id))
        .run();
    });
    const before = await dbPost(key);
    const refused = await put(key, body({ handledOutside: [{ platform: 'LinkedIn', at: PAST }] }));
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(
      /LinkedIn account has already been published, so it cannot be recorded as handled outside the app/,
    );
    expect((await dbPost(key))?.contentHash).toBe(before?.contentHash);
    expect(await byPlatform(key, 'linkedin')).toMatchObject({
      handledOutside: false,
      externalPostId: 'urn:li:123',
    });
  });

  it('refuses to move an account that is being published, or may have been (uncertain)', async () => {
    const key = nextKey();
    await put(key, body());
    const xVariant = await byPlatform(key, 'x');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'failed', failureKind: 'uncertain' })
        .where(eq(schema.publicationVariants.id, xVariant.id))
        .run();
    });
    const refused = await put(key, body({ handledOutside: [{ platform: 'X', at: PAST }] }));
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/X account may have been published/);
  });

  it('still refuses changes to a post the app published, unlike an account recorded as handled', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    // A recorded account does not stop the others being changed.
    const edited = await put(
      key,
      body({
        title: 'A new title',
        handledOutside: [{ platform: 'Instagram', at: PAST }],
      }),
    );
    expect(edited.status).toBe(200);
    expect(edited.body.outcome).toBe('updated');
    // But a variant the app published still blocks it, as before.
    const linkedinVariant = await byPlatform(key, 'linkedin');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', externalPostId: 'urn:li:9' })
        .where(eq(schema.publicationVariants.id, linkedinVariant.id))
        .run();
    });
    const blocked = await put(
      key,
      body({ title: 'Another title', handledOutside: [{ platform: 'Instagram', at: PAST }] }),
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/one of its accounts has already been published/);
  });

  it('takes back an account scheduled outside for a time still ahead, for the owner to approve', async () => {
    const key = nextKey();
    const listed = body({
      handledOutside: [
        { platform: 'Instagram', at: FUTURE },
        { platform: 'LinkedIn', at: FUTURE },
      ],
    });
    await put(key, listed);
    const response = await put(key, body({ title: 'A new version' }));
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.approvalState).toBe('awaiting_approval');
    expect(response.body.message).toMatch(/Instagram had been scheduled outside the app/);
    const taken = await byPlatform(key, 'instagram');
    expect(taken).toMatchObject({ status: 'draft', handledOutside: false, publishedAt: null });
    expect(taken.plannedAt).not.toBeNull();
    // The app cannot post to an account that is not linked, so that one stays recorded.
    expect(await byPlatform(key, 'linkedin')).toMatchObject({
      status: 'published',
      handledOutside: true,
    });
    // Nothing goes out until the owner approves.
    await run((deps) => runTick(deps), new Date('2100-01-01T00:00:00Z'));
    expect(instagram.published).toEqual([]);
    // Sending the same thing again changes nothing.
    expect((await put(key, body({ title: 'A new version' }))).body.outcome).toBe('unchanged');
  });

  it('takes it back when every account was handled outside, or only the list is left out', async () => {
    const key = nextKey();
    const payload = {
      brand: 'Handled Brand',
      title: 'Both on Meta',
      plannedWeek: 40,
      plannedWeekday: 2,
      variants: [
        { platform: 'Instagram', caption: 'One.' },
        { platform: 'Facebook', caption: 'One.' },
      ],
    };
    await put(key, {
      ...payload,
      handledOutside: [
        { platform: 'Instagram', at: FUTURE },
        { platform: 'Facebook', at: FUTURE },
      ],
    });
    expect((await dbPost(key))?.approvalState).toBe('not_needed');
    const response = await put(key, payload);
    expect(response.body.outcome).toBe('reopened_for_approval');
    expect((await dbPost(key))?.approvalState).toBe('awaiting_approval');
    expect((await variantsOf(key)).every((v) => v.status === 'draft' && !v.handledOutside)).toBe(
      true,
    );
  });

  it('takes it back from content recorded before, without a change to the content', async () => {
    const key = nextKey();
    await put(key, body());
    const variant = await byPlatform(key, 'instagram');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', handledOutside: true, publishedAt: new Date(FUTURE) })
        .where(eq(schema.publicationVariants.id, variant.id))
        .run();
    });
    expect((await put(key, body())).body.outcome).not.toBe('unchanged');
    expect(await byPlatform(key, 'instagram')).toMatchObject({
      status: 'draft',
      handledOutside: false,
    });
  });

  it('accepts new content when one account was posted by hand, and leaves that one alone', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: FUTURE }] }));
    const x = await byPlatform(key, 'x');
    const scheduledAt = new Date('2099-03-02T18:00:00Z');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: new Date(PAST_MS), scheduledAt })
        .where(eq(schema.publicationVariants.id, x.id))
        .run();
      db.update(schema.posts)
        .set({ approvalState: 'approved' })
        .where(eq(schema.posts.id, x.postId))
        .run();
    });
    const response = await put(
      key,
      body({
        title: 'New video',
        variants: [
          { platform: 'Instagram', caption: 'New.' },
          { platform: 'LinkedIn', caption: 'New.' },
          { platform: 'X', caption: 'New.' },
        ],
      }),
    );
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.outcome).toBe('reopened_for_approval');
    expect(await byPlatform(key, 'instagram')).toMatchObject({ status: 'draft', caption: 'New.' });
    expect(await byPlatform(key, 'x')).toMatchObject({
      status: 'published',
      caption: 'An X caption.',
      scheduledAt,
    });
  });

  it('keeps an account recorded when it is later left out of the list, and never posts it', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    const response = await put(key, body({ title: 'Sheet lost its Yes' }));
    expect(response.status).toBe(200);
    expect(await byPlatform(key, 'instagram')).toMatchObject({
      status: 'published',
      handledOutside: true,
    });
    expect((await byPlatform(key, 'instagram')).publishedAt?.getTime()).toBe(PAST_MS);
    const created = await dbPost(key);
    const approved = await alice.post(`/api/v1/posts/${created?.id}/approve`, {});
    expect(approved.body.scheduledAccounts).toBe(2);
    await run((deps) => runTick(deps), new Date('2100-01-01T00:00:00Z'));
    expect(instagram.published).toEqual([]);
  });

  it('adds a normal account to a post that was fully handled, and the post needs approval again', async () => {
    const key = nextKey();
    await put(key, {
      brand: 'Handled Brand',
      title: 'History only',
      variants: [{ platform: 'Instagram', caption: 'Old.' }],
      handledOutside: [{ platform: 'Instagram', at: PAST }],
    });
    expect((await dbPost(key))?.approvalState).toBe('not_needed');
    const response = await put(key, {
      brand: 'Handled Brand',
      title: 'History only',
      plannedWeek: 1,
      plannedWeekday: 3,
      variants: [
        { platform: 'Instagram', caption: 'Old.' },
        { platform: 'X', caption: 'New for X.' },
      ],
      handledOutside: [{ platform: 'Instagram', at: PAST }],
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.approvalState).toBe('awaiting_approval');
    expect((await byPlatform(key, 'instagram')).handledOutside).toBe(true);
    expect((await byPlatform(key, 'x')).status).toBe('draft');
  });

  it('does not bring a variant the owner marked as deleted back to life', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    const variant = await byPlatform(key, 'instagram');
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'deleted', deletedAt: new Date(PAST_MS) })
        .where(eq(schema.publicationVariants.id, variant.id))
        .run();
    });
    const response = await put(
      key,
      body({ title: 'Changed', handledOutside: [{ platform: 'Instagram', at: FUTURE }] }),
    );
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(await byPlatform(key, 'instagram')).toMatchObject({ status: 'deleted' });
  });
});

describe('undo', () => {
  it('returns the account to the normal flow, waiting for approval, and the post with it', async () => {
    const key = nextKey();
    const created = await put(key, {
      brand: 'Handled Brand',
      title: 'History only',
      plannedWeek: 1,
      plannedWeekday: 4,
      variants: [{ platform: 'Instagram', caption: 'Old.' }],
      handledOutside: [{ platform: 'Instagram', at: PAST }],
    });
    expect(created.body.approvalState).toBe('not_needed');
    const variant = await byPlatform(key, 'instagram');
    const undone = await alice.post(`/api/v1/variants/${variant.id}/undo-posted`, {});
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(await byPlatform(key, 'instagram')).toMatchObject({
      status: 'draft',
      handledOutside: false,
      publishedAt: null,
      scheduledAt: null,
    });
    expect((await dbPost(key))?.approvalState).toBe('awaiting_approval');
    const approvals = (await alice.get('/api/v1/approvals')).body as ApprovalListDto;
    expect(approvals.items.some((item) => item.post.importRef === key)).toBe(true);
    // Nothing is posted until it is approved.
    await run((deps) => runTick(deps), new Date('2100-01-01T00:00:00Z'));
    expect(instagram.published).toEqual([]);
    // A second undo changes nothing and says why.
    const again = await alice.post(`/api/v1/variants/${variant.id}/undo-posted`, {});
    expect(again.status).toBe(409);
  });

  it('sends an approved post with other scheduled accounts back to approval, clearing their times', async () => {
    const key = nextKey();
    const created = await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    await alice.post(`/api/v1/posts/${created.body.postId}/approve`, {});
    expect((await dbPost(key))?.approvalState).toBe('approved');
    const variant = await byPlatform(key, 'instagram');
    expect((await alice.post(`/api/v1/variants/${variant.id}/undo-posted`, {})).status).toBe(200);
    expect((await dbPost(key))?.approvalState).toBe('awaiting_approval');
    const variants = await variantsOf(key);
    expect(variants.every((v) => v.status === 'draft' && v.scheduledAt === null)).toBe(true);
  });
});

describe('what the key may do', () => {
  it('refuses handledOutside to a build key and a drafts key, and accepts it from a full key', async () => {
    const payload = body({ handledOutside: [{ platform: 'Instagram', at: PAST }] });
    const build = await put(nextKey(), payload, keys.build);
    expect(build.status).toBe(403);
    expect(build.body.error.code).toBe('key_scope');
    expect(build.body.error.message).toMatch(/needs a key with the "full" scope/);
    const drafts = await put(nextKey(), payload, keys.drafts);
    expect(drafts.status).toBe(403);
    expect((await put(nextKey(), payload, keys.full)).status).toBe(201);
  });

  it('lets a build key send a push without it, or with an empty list', async () => {
    expect((await put(nextKey(), body(), keys.build)).status).toBe(201);
    expect((await put(nextKey(), body({ handledOutside: [] }), keys.build)).status).toBe(201);
  });
});

describe('what is refused', () => {
  const refused = async (extra: Body, path: RegExp, status = 400) => {
    const key = nextKey();
    const response = await put(key, body(extra));
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    expect(JSON.stringify(response.body)).toMatch(path);
    expect(await dbPost(key)).toBeUndefined();
  };

  it('a platform the app does not know', async () => {
    await refused(
      { handledOutside: [{ platform: 'Myspace', at: PAST }] },
      /handledOutside.*platform/,
    );
  });

  it('a platform with no variant in the same push', async () => {
    await refused(
      { handledOutside: [{ platform: 'TikTok', at: PAST }] },
      /has no TikTok variant/,
      422,
    );
  });

  it('an account named twice', async () => {
    await refused(
      {
        handledOutside: [
          { platform: 'X', at: PAST },
          { platform: 'x', at: FUTURE },
        ],
      },
      /listed more than once/,
      422,
    );
  });

  it('a time that is not an ISO instant, or is nonsense', async () => {
    await refused(
      { handledOutside: [{ platform: 'X', at: 'Mon 30 Nov 2026, 12:00' }] },
      /ISO 8601/,
    );
    await refused(
      { handledOutside: [{ platform: 'X', at: '1999-01-01T00:00:00Z' }] },
      /2020 and 2099/,
    );
  });

  it('an unknown field', async () => {
    await refused({ handledOutside: [{ platform: 'X', at: PAST, posted: true }] }, /posted/);
  });
});

describe('reading and removing', () => {
  it('reports handledOutside when the post is read back', async () => {
    const key = nextKey();
    await put(key, body({ handledOutside: [{ platform: 'Instagram', at: PAST }] }));
    const read = await importCall('GET', `/posts/${key}`, { key: keys.full });
    const instagramState = (
      read.body.variants as Array<{
        platform: string;
        handledOutside: boolean;
        publishedAt: string;
      }>
    ).find((v) => v.platform === 'instagram');
    expect(instagramState).toMatchObject({
      handledOutside: true,
      publishedAt: '2026-11-30T12:00:00.000Z',
    });
  });

  it('lets a post that is only a record be deleted, and the key be used again', async () => {
    const key = nextKey();
    const payload = {
      brand: 'Handled Brand',
      title: 'History only',
      variants: [{ platform: 'Instagram', caption: 'Old.' }],
      handledOutside: [{ platform: 'Instagram', at: PAST }],
    };
    await put(key, payload);
    const removed = await importCall('DELETE', `/posts/${key}`, { key: keys.full });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(await dbPost(key)).toBeUndefined();
    expect((await put(key, payload)).status).toBe(201);
  });
});

describe('the posts list', () => {
  const onlyRecord = (at: string) => ({
    brand: 'Handled Brand',
    title: 'Record',
    variants: [{ platform: 'Instagram', caption: 'Old.' }],
    handledOutside: [{ platform: 'Instagram', at }],
  });
  const listed = async (query = '') =>
    (await alice.get(`/api/v1/posts${query}`)).body as {
      posts: PostDto[];
      hiddenPast: number;
    };

  it('leaves past records out unless asked, counts them, and keeps everything else', async () => {
    const past = nextKey();
    const future = nextKey();
    const mixed = nextKey();
    await put(past, onlyRecord('2021-03-01T09:00:00Z'));
    await put(future, onlyRecord(FUTURE));
    await put(
      mixed,
      body({ handledOutside: [{ platform: 'Instagram', at: '2021-03-01T09:00:00Z' }] }),
    );

    const byDefault = await listed();
    const codes = byDefault.posts.map((post) => post.importRef);
    expect(codes).not.toContain(past);
    expect(codes).toContain(future);
    // A post with an account the app will still post is not history, whatever its other times.
    expect(codes).toContain(mixed);
    expect(byDefault.hiddenPast).toBeGreaterThanOrEqual(1);

    const all = await listed('?includePast=true');
    expect(all.posts.map((post) => post.importRef)).toContain(past);
    expect(all.hiddenPast).toBe(0);

    // The count and the list follow the status filter too.
    const filtered = await listed('?filter=draft');
    expect(filtered.posts.map((post) => post.importRef)).not.toContain(past);
  });

  it('does not let a long history use up the list cap', async () => {
    const before = (await listed()).posts.length;
    for (let index = 0; index < 3; index += 1) {
      await put(nextKey(), onlyRecord('2021-04-01T09:00:00Z'));
    }
    expect((await listed()).posts.length).toBe(before);
  });
});
