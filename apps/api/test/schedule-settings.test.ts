import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_POSTING_TIMES,
  LEGACY_DEFAULT_SLOT_RULES,
  postingTimesFromLegacySlots,
} from '@sp/contracts';
import type { PlanDto, PostDto, ScheduleSettingsDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { ContentClient } from './content-helpers.js';
import { testTimes } from './schedule-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Schedule settings: the plan calendar and the recommended posting times of a workspace.
 *
 *   alice (owner) manages; bob (editor) cannot. Three workspaces: one with no saved settings, one
 *   with a row saved before posting times existed, and one where settings are saved.
 */
const ids = { org: '', fresh: '', legacy: '', saved: '', brand: '' };
let alice: ContentClient;
let bob: ContentClient;
let account = '';

const path = (workspaceId: string) => `/api/v1/workspaces/${workspaceId}/schedule-settings`;
const body = { week1Start: '2099-01-05', breakStart: null, breakWeeks: 0, times: testTimes };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  ids.org = await createOrganisation('Settings org');
  const aliceUser = await createUser('set_alice', { organisationId: ids.org, role: 'owner' });
  const bobUser = await createUser('set_bob', { organisationId: ids.org, role: 'member' });
  ids.fresh = await createWorkspace(ids.org, 'settings fresh');
  ids.legacy = await createWorkspace(ids.org, 'settings legacy');
  ids.saved = await createWorkspace(ids.org, 'settings saved');
  ids.brand = await createBrand(ids.saved, 'Settings brand');
  await addWorkspaceMember(ids.saved, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  account = (
    await alice.post(`/api/v1/brands/${ids.brand}/accounts`, {
      platform: 'linkedin',
      handle: 'settings-li',
    })
  ).body.account.id as string;
});

describe('posting times in the settings', () => {
  it('uses the defaults, with no week 1, for a workspace with nothing saved', async () => {
    const response = await alice.get(path(ids.fresh));
    expect(response.body.settings).toEqual({
      workspaceId: ids.fresh,
      week1Start: null,
      breakStart: null,
      breakWeeks: 0,
      times: DEFAULT_POSTING_TIMES,
      timesSource: 'defaults',
      saved: false,
    });
  });

  it('derives windows from the first time and gap of a row saved before posting times existed', async () => {
    await withDb((db) => {
      db.insert(schema.scheduleSettings)
        .values({
          workspaceId: ids.legacy,
          week1Start: '2099-01-05',
          breakStart: null,
          breakWeeks: 0,
          slots: {
            ...LEGACY_DEFAULT_SLOT_RULES,
            linkedin: { firstTime: '09:15', gapMinutes: 90 },
            discord: { firstTime: '23:30', gapMinutes: 60 },
          },
        })
        .run();
    });
    const settings = (await alice.get(path(ids.legacy))).body.settings as ScheduleSettingsDto;
    expect(settings.timesSource).toBe('previous_settings');
    expect(settings.saved).toBe(true);
    expect(settings.times.linkedin).toEqual({
      windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '09:15', end: '10:15', weight: 3 }],
      maxPerDay: DEFAULT_POSTING_TIMES.linkedin.maxPerDay,
      maxPerWeek: DEFAULT_POSTING_TIMES.linkedin.maxPerWeek,
      minGapMinutes: 90,
    });
    // A window cannot run past the end of the day.
    expect(settings.times.discord.windows).toEqual([
      { days: [1, 2, 3, 4, 5, 6, 7], start: '23:30', end: '23:59', weight: 3 },
    ]);
    expect(settings.times).toEqual(
      postingTimesFromLegacySlots({
        ...LEGACY_DEFAULT_SLOT_RULES,
        linkedin: { firstTime: '09:15', gapMinutes: 90 },
        discord: { firstTime: '23:30', gapMinutes: 60 },
      }),
    );
  });

  it('saves times for a workspace with a legacy row, and keeps the legacy column as it was', async () => {
    const saved = await alice.put(path(ids.legacy), body);
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toMatchObject({ timesSource: 'saved', times: testTimes });
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.scheduleSettings)
        .where(eq(schema.scheduleSettings.workspaceId, ids.legacy))
        .get(),
    );
    expect(row?.slots.linkedin).toEqual({ firstTime: '09:15', gapMinutes: 90 });
    expect(row?.postingTimes).toEqual(testTimes);
  });

  it('fills the legacy column with its defaults on a first save', async () => {
    const saved = await alice.put(path(ids.fresh), body);
    expect(saved.status).toBe(200);
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.scheduleSettings)
        .where(eq(schema.scheduleSettings.workspaceId, ids.fresh))
        .get(),
    );
    expect(row?.slots).toEqual(LEGACY_DEFAULT_SLOT_RULES);
  });

  it('refuses the old slots with a message on slots, and bad times with messages at their fields', async () => {
    const slots = await alice.put(path(ids.saved), { ...body, slots: LEGACY_DEFAULT_SLOT_RULES });
    expect(slots.status).toBe(400);
    expect(slots.body.error.fields).toContainEqual({
      path: 'slots',
      message: 'The first time and gap were replaced by recommended windows. Send `times`.',
    });
    const withoutTimes = await alice.put(path(ids.saved), {
      week1Start: '2099-01-05',
      breakStart: null,
      breakWeeks: 0,
    });
    expect(withoutTimes.status).toBe(400);
    const bad = await alice.put(path(ids.saved), {
      ...body,
      times: {
        ...testTimes,
        linkedin: {
          ...testTimes.linkedin,
          windows: [{ days: [], start: '9am', end: '08:00', weight: 4 }],
          minGapMinutes: 5,
        },
      },
    });
    expect(bad.status).toBe(400);
    const byPath = new Map(
      (bad.body.error.fields as Array<{ path: string; message: string }>).map((field) => [
        field.path,
        field.message,
      ]),
    );
    expect(byPath.get('times.linkedin.windows.0.days')).toBe('Choose at least one day.');
    expect(byPath.get('times.linkedin.windows.0.start')).toBe('Use a time such as 08:00.');
    expect(byPath.get('times.linkedin.windows.0.weight')).toBe('Preference must be 1, 2 or 3.');
    expect(byPath.get('times.linkedin.minGapMinutes')).toBe('At least 15 minutes.');
    // Nothing was saved.
    expect((await alice.get(path(ids.saved))).body.settings.saved).toBe(false);
  });

  it('is for managers only', async () => {
    expect((await bob.get(path(ids.saved))).status).toBe(403);
    expect((await bob.put(path(ids.saved), body)).status).toBe(403);
  });
});

describe('saving settings changes no time', () => {
  it('leaves calculated, typed, scheduled and unset times as they are, and a plan offers the new ones', async () => {
    expect((await alice.put(path(ids.saved), body)).status).toBe(200);
    const make = async (extra: Record<string, unknown>) => {
      const response = await alice.post(`/api/v1/workspaces/${ids.saved}/posts`, {
        brandId: ids.brand,
        title: 'A post',
        mediaAssetId: null,
        variants: [{ socialAccountId: account, caption: 'x', scheduledAt: null }],
        ...extra,
      });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      await sleep(4);
      return response.body.post as PostDto;
    };
    // Week 1 Tuesday is 6 January 2099, GMT.
    const calculated = await make({
      holdForApproval: true,
      plannedWeek: 1,
      plannedWeekday: 2,
    });
    expect(calculated.variants[0]).toMatchObject({
      plannedAt: '2099-01-06T08:00:00.000Z',
      plannedAtSource: 'calculated',
    });
    const typed = await make({
      holdForApproval: true,
      variants: [
        { socialAccountId: account, caption: 'x', scheduledAt: '2099-01-07T15:00:00.000Z' },
      ],
    });
    const scheduled = await make({
      variants: [
        { socialAccountId: account, caption: 'x', scheduledAt: '2099-01-08T10:00:00.000Z' },
      ],
    });
    const unset = await make({ holdForApproval: true });
    expect(unset.variants[0]?.plannedAt).toBeNull();

    // New windows, a break from the first week, and new limits.
    const changed = await alice.put(path(ids.saved), {
      week1Start: '2099-01-12',
      breakStart: null,
      breakWeeks: 0,
      times: {
        ...testTimes,
        linkedin: {
          ...testTimes.linkedin,
          windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '10:00', end: '11:00', weight: 3 }],
        },
      },
    });
    expect(changed.status).toBe(200);
    const read = async (post: PostDto) =>
      (await alice.get(`/api/v1/posts/${post.id}`)).body.post as PostDto;
    expect((await read(calculated)).variants[0]).toMatchObject({
      plannedAt: '2099-01-06T08:00:00.000Z',
      plannedAtSource: 'calculated',
    });
    expect((await read(typed)).variants[0]).toMatchObject({
      plannedAt: '2099-01-07T15:00:00.000Z',
      plannedAtSource: 'manual',
    });
    expect((await read(scheduled)).variants[0]).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-01-08T10:00:00.000Z',
    });
    expect((await read(unset)).variants[0]?.plannedAt).toBeNull();
    // Week 1 moved a week, so the calculated post's week and weekday are now 13 January.
    expect((await read(calculated)).plannedOn).toBe('2099-01-13');

    const plan = (await alice.post(`/api/v1/workspaces/${ids.saved}/plan`, { recalculate: true }))
      .body as PlanDto;
    const row = plan.rows.find((item) => item.postId === calculated.id);
    expect(row).toMatchObject({
      currentAt: '2099-01-06T08:00:00.000Z',
      proposedAt: '2099-01-13T10:00:00.000Z',
      changed: true,
    });
    // Times typed by hand and scheduled accounts are not in the plan, only counted.
    expect(plan.rows.some((item) => item.postId === typed.id || item.postId === scheduled.id)).toBe(
      false,
    );
    expect(plan.leftAlone).toEqual({ manual: 1, scheduled: 1, published: 0 });
  });

  it('does not give a held post with a week and weekday a time before week 1 is known', async () => {
    const workspace = await createWorkspace(ids.org, 'settings no week one');
    const brand = await createBrand(workspace, 'Settings brand three');
    const linkedin = (
      await alice.post(`/api/v1/brands/${brand}/accounts`, {
        platform: 'linkedin',
        handle: 'set-three',
      })
    ).body.account.id as string;
    const created = await alice.post(`/api/v1/workspaces/${workspace}/posts`, {
      brandId: brand,
      title: 'Waiting for week 1',
      mediaAssetId: null,
      holdForApproval: true,
      plannedWeek: 2,
      plannedWeekday: 2,
      variants: [{ socialAccountId: linkedin, caption: 'x', scheduledAt: null }],
    });
    const post = created.body.post as PostDto;
    expect(post.plannedOn).toBeNull();
    expect(post.variants[0]?.plannedAt).toBeNull();
    expect((await alice.put(path(workspace), body)).status).toBe(200);
    const after = (await alice.get(`/api/v1/posts/${post.id}`)).body.post as PostDto;
    expect(after.plannedOn).toBe('2099-01-13');
    // Saving the settings did not give it a time. A plan offers one.
    expect(after.variants[0]?.plannedAt).toBeNull();
    const plan = (await alice.post(`/api/v1/workspaces/${workspace}/plan`, {})).body as PlanDto;
    expect(plan.rows[0]).toMatchObject({ postId: post.id, proposedAt: '2099-01-13T08:00:00.000Z' });
  });
});
