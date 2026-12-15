import { beforeAll, describe, expect, it } from 'vitest';
import type {
  ApplyPlanResponse,
  PlanDto,
  PlanRowDto,
  PostDto,
  RecommendedTimesDto,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { savePost } from '../src/posts/service.js';
import { applyPlan, previewCampaignPlan, previewWorkspacePlan } from '../src/plans/service.js';
import { eq } from 'drizzle-orm';
import { ContentClient, scheduleSpy } from './content-helpers.js';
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
 * Plans: previews of proposed times, accepting rows, and the times offered for one post.
 *
 *   Org A: alice (owner), bob (editor in the workspace, cannot manage), dave (another organisation)
 *   Workspace main: brand "one" with LinkedIn, X and Instagram accounts. Week 1 starts on Monday
 *   5 January 2099. Every group has one window on every day (see `testTimes`).
 *   Workspace second: for the plan of a whole workspace, so no other test's posts are in it.
 *
 * Every scenario uses its own days, because the accounts are shared. Between January and March
 * London is on GMT, so wall-clock times are UTC times. The routes use the real clock, which is
 * long before 2099, so every day below is in the future.
 */
const ids = { org: '', main: '', second: '', brand: '', brand2: '' };
const accounts = { linkedin: '', x: '', instagram: '', linkedin2: '' };
let alice: ContentClient;
let bob: ContentClient;
let dave: ContentClient;
let aliceId = '';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const settingsBody = {
  week1Start: '2099-01-05',
  breakStart: null,
  breakWeeks: 0,
  times: testTimes,
};

async function newCampaign(
  client: ContentClient,
  workspaceId: string,
  brandId: string,
  name: string,
  startDate: string,
  endDate: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const response = await client.post(`/api/v1/workspaces/${workspaceId}/campaigns`, {
    brandId,
    name,
    startDate,
    endDate,
    ...extra,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.campaign.id as string;
}

interface PostSpec {
  readonly workspaceId?: string;
  readonly brandId?: string;
  readonly accountIds?: readonly string[];
  readonly held?: boolean;
  readonly campaignId?: string | null;
  readonly at?: string | null;
  readonly extra?: Record<string, unknown>;
}

/** A post with one draft account per id and no time, held or not. Saved a few ms apart. */
async function makePost(spec: PostSpec): Promise<PostDto> {
  const response = await alice.post(`/api/v1/workspaces/${spec.workspaceId ?? ids.main}/posts`, {
    brandId: spec.brandId ?? ids.brand,
    title: 'Planned post',
    mediaAssetId: null,
    campaignId: spec.campaignId ?? null,
    ...(spec.held === true ? { holdForApproval: true } : {}),
    variants: (spec.accountIds ?? [accounts.linkedin]).map((socialAccountId) => ({
      socialAccountId,
      caption: 'A caption',
      scheduledAt: spec.at ?? null,
    })),
    ...spec.extra,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  await sleep(4);
  return response.body.post as PostDto;
}

const reload = async (postId: string): Promise<PostDto> =>
  (await alice.get(`/api/v1/posts/${postId}`)).body.post as PostDto;

const variantOf = (post: PostDto, accountId: string) => {
  const found = post.variants.find((variant) => variant.socialAccountId === accountId);
  if (found === undefined) throw new Error('No variant for that account');
  return found;
};

const previewCampaign = async (
  client: ContentClient,
  campaignId: string,
  body: Record<string, unknown> = {},
): Promise<PlanDto> => {
  const response = await client.post(`/api/v1/campaigns/${campaignId}/plan`, body);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body as PlanDto;
};

const rowFor = (plan: PlanDto, post: PostDto, accountId: string): PlanRowDto => {
  const found = plan.rows.find(
    (row) => row.postId === post.id && row.socialAccountId === accountId,
  );
  if (found === undefined) throw new Error('No row for that account');
  return found;
};

beforeAll(async () => {
  ids.org = await createOrganisation('Plans org');
  const otherOrg = await createOrganisation('Plans org b');
  const aliceUser = await createUser('plan_alice', { organisationId: ids.org, role: 'owner' });
  const bobUser = await createUser('plan_bob', { organisationId: ids.org, role: 'member' });
  const daveUser = await createUser('plan_dave', { organisationId: otherOrg, role: 'owner' });
  aliceId = aliceUser.id;
  ids.main = await createWorkspace(ids.org, 'plans main');
  ids.second = await createWorkspace(ids.org, 'plans second');
  ids.brand = await createBrand(ids.main, 'Plans brand');
  ids.brand2 = await createBrand(ids.second, 'Plans brand two');
  await addWorkspaceMember(ids.main, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  dave = new ContentClient().as(daveUser.id);
  const add = async (brandId: string, platform: string, handle: string) =>
    (await alice.post(`/api/v1/brands/${brandId}/accounts`, { platform, handle })).body.account
      .id as string;
  accounts.linkedin = await add(ids.brand, 'linkedin', 'plan-li');
  accounts.x = await add(ids.brand, 'x', 'plan_x');
  accounts.instagram = await add(ids.brand, 'instagram', 'plan_ig');
  accounts.linkedin2 = await add(ids.brand2, 'linkedin', 'plan-li-two');
  for (const workspaceId of [ids.main, ids.second]) {
    const saved = await alice.put(
      `/api/v1/workspaces/${workspaceId}/schedule-settings`,
      settingsBody,
    );
    expect(saved.status).toBe(200);
  }
});

describe('a campaign plan', () => {
  it('spreads unplaced posts over the period, writes nothing, and says what accepting does', async () => {
    // Monday 2 March to Friday 6 March 2099: five days, three posts, even pacing.
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Plan even',
      '2099-03-02',
      '2099-03-06',
    );
    const first = await makePost({ held: true, campaignId: campaign });
    const second = await makePost({ held: true, campaignId: campaign });
    const third = await makePost({ held: true, campaignId: campaign });
    const plan = await previewCampaign(alice, campaign);
    expect(plan.timeZone).toBe('Europe/London');
    expect(plan.leftAlone).toEqual({ manual: 0, scheduled: 0, published: 0 });
    expect(plan.rows.map((row) => row.postId)).toEqual([first.id, second.id, third.id]);
    expect(plan.rows.map((row) => row.proposedAt)).toEqual([
      '2099-03-02T08:00:00.000Z',
      '2099-03-04T08:00:00.000Z',
      '2099-03-06T08:00:00.000Z',
    ]);
    expect(plan.rows[0]).toMatchObject({
      variantId: variantOf(first, accounts.linkedin).id,
      socialAccountId: accounts.linkedin,
      platform: 'linkedin',
      accountLabel: '@plan-li',
      approvalState: 'awaiting_approval',
      onAccept: 'set_planned_time',
      currentAt: null,
      currentSource: null,
      inWindow: true,
      phase: null,
      conflicts: [],
      changed: true,
    });
    expect(plan.rows[0]?.reason).toBe(
      'Monday 2 March 08:00: recommended window for LinkedIn (Monday 08:00–09:00, preference 3 of 3); no other post on this account within 14 days; post 1 of 3, even pacing',
    );
    // Nothing was written.
    for (const post of [first, second, third]) {
      expect(variantOf(await reload(post.id), accounts.linkedin).plannedAt).toBeNull();
    }
    // Anyone who can see the workspace can preview; nobody else can.
    expect((await bob.post(`/api/v1/campaigns/${campaign}/plan`, {})).status).toBe(200);
    expect((await dave.post(`/api/v1/campaigns/${campaign}/plan`, {})).status).toBe(404);
  });

  it('uses the pacing sent with the request for the preview only', async () => {
    // Monday 9 March to Friday 13 March 2099 is GMT: BST starts on 29 March.
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Plan pacing',
      '2099-03-09',
      '2099-03-13',
    );
    await makePost({ held: true, campaignId: campaign });
    await makePost({ held: true, campaignId: campaign });
    await makePost({ held: true, campaignId: campaign });
    const plan = await previewCampaign(alice, campaign, { pacing: 'front_loaded' });
    // Offsets round((i / 2) squared * 4): 0, 1, 4.
    expect(plan.rows.map((row) => row.proposedAt)).toEqual([
      '2099-03-09T08:00:00.000Z',
      '2099-03-10T08:00:00.000Z',
      '2099-03-13T08:00:00.000Z',
    ]);
    expect(plan.rows[1]?.reason).toContain('post 2 of 3, front-loaded pacing');
    const stored = await alice.get(`/api/v1/campaigns/${campaign}`);
    expect(stored.body.campaign.pacing).toBe('even');
  });

  it('offers accounts with no time, counts the ones it leaves alone, and recalculates only when asked', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Plan left alone',
      '2099-01-12',
      '2099-01-16',
    );
    const offered = await makePost({ held: true, campaignId: campaign });
    // A held post with a planned day gets a calculated time when it is saved.
    const calculated = await makePost({
      held: true,
      campaignId: campaign,
      extra: { plannedDate: '2099-01-14' },
    });
    expect(variantOf(calculated, accounts.linkedin)).toMatchObject({
      plannedAt: '2099-01-14T08:00:00.000Z',
      plannedAtSource: 'calculated',
    });
    const manual = await makePost({
      held: true,
      campaignId: campaign,
      accountIds: [accounts.x],
      at: '2099-01-15T10:00:00.000Z',
    });
    expect(variantOf(manual, accounts.x).plannedAtSource).toBe('manual');
    const scheduled = await makePost({
      campaignId: campaign,
      accountIds: [accounts.x],
      at: '2099-01-16T10:00:00.000Z',
    });
    expect(variantOf(scheduled, accounts.x).status).toBe('scheduled');
    const published = await makePost({
      campaignId: campaign,
      accountIds: [accounts.x],
      at: '2099-01-12T10:00:00.000Z',
    });
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: new Date('2099-01-12T10:00:00.000Z') })
        .where(eq(schema.publicationVariants.postId, published.id))
        .run();
    });

    const plain = await previewCampaign(alice, campaign);
    expect(plain.rows.map((row) => row.postId)).toEqual([offered.id]);
    expect(plain.leftAlone).toEqual({ manual: 1, scheduled: 1, published: 1 });

    const again = await previewCampaign(alice, campaign, { recalculate: true });
    expect(again.rows.map((row) => row.postId)).toEqual([offered.id, calculated.id]);
    const kept = rowFor(again, calculated, accounts.linkedin);
    expect(kept).toMatchObject({
      currentAt: '2099-01-14T08:00:00.000Z',
      currentSource: 'calculated',
      proposedAt: '2099-01-14T08:00:00.000Z',
      changed: false,
    });
    // The planned day is kept, so the post on that day comes first and the other is paced around it.
    expect(rowFor(again, offered, accounts.linkedin).proposedAt).toBe('2099-01-12T08:00:00.000Z');
    // Nothing was changed by either preview.
    expect(variantOf(await reload(manual.id), accounts.x).plannedAt).toBe(
      '2099-01-15T10:00:00.000Z',
    );
  });

  it('keeps a planned day outside the campaign period and says so', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Plan outside',
      '2099-01-26',
      '2099-01-30',
    );
    const outside = await makePost({
      campaignId: campaign,
      extra: { plannedDate: '2099-02-03' },
    });
    const plan = await previewCampaign(alice, campaign);
    const row = rowFor(plan, outside, accounts.linkedin);
    expect(row.proposedAt).toBe('2099-02-03T08:00:00.000Z');
    expect(row.onAccept).toBe('schedule');
    expect(row.conflicts).toEqual([
      'The planned day, Tuesday 3 February 2099, is outside the campaign period (Monday 26 January 2099 to Friday 30 January 2099).',
    ]);
  });

  it('says why nothing fits for a campaign that has ended and for a planned day in the past', async () => {
    const ended = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Plan ended',
      '2020-03-02',
      '2020-03-06',
    );
    const late = await makePost({ held: true, campaignId: ended });
    const past = await makePost({
      held: true,
      campaignId: ended,
      accountIds: [accounts.x],
      at: '2099-06-01T10:00:00.000Z',
      extra: { plannedDate: '2020-03-04' },
    });
    expect(variantOf(past, accounts.x).plannedAtSource).toBe('manual');
    const plan = await previewCampaign(alice, ended, { recalculate: true });
    const row = rowFor(plan, late, accounts.linkedin);
    expect(row.proposedAt).toBeNull();
    expect(row.reason).toBeNull();
    expect(row.changed).toBe(false);
    expect(row.conflicts).toEqual(['The campaign period ended on Friday 6 March 2020.']);
  });

  it('gives only posts with a planned day a proposal when the campaign has no dates', async () => {
    const id = await withDb(
      (db) =>
        db
          .insert(schema.campaigns)
          .values({ workspaceId: ids.main, brandId: ids.brand, name: 'Plan undated' })
          .returning({ id: schema.campaigns.id })
          .get().id,
    );
    const loose = await makePost({ held: true, campaignId: id });
    const planned = await makePost({
      campaignId: id,
      extra: { plannedDate: '2099-02-24' },
    });
    const plan = await previewCampaign(alice, id);
    expect(rowFor(plan, loose, accounts.linkedin)).toMatchObject({
      proposedAt: null,
      conflicts: ['This post has no planned day and its campaign has no dates.'],
    });
    expect(rowFor(plan, planned, accounts.linkedin).proposedAt).toBe('2099-02-24T08:00:00.000Z');
  });
});

describe('applying a plan', () => {
  it('sets the planned time of held posts, as calculated, or as manual when the row was edited', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Apply held',
      '2099-03-16',
      '2099-03-20',
    );
    const first = await makePost({ held: true, campaignId: campaign });
    const second = await makePost({ held: true, campaignId: campaign });
    const plan = await previewCampaign(alice, campaign);
    expect(plan.rows.map((row) => row.proposedAt)).toEqual([
      '2099-03-16T08:00:00.000Z',
      '2099-03-20T08:00:00.000Z',
    ]);
    const response = await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, {
      rows: [
        {
          variantId: variantOf(first, accounts.linkedin).id,
          at: '2099-03-16T08:00:00.000Z',
          edited: false,
        },
        {
          variantId: variantOf(second, accounts.linkedin).id,
          at: '2099-03-19T14:30:00.000Z',
          edited: true,
        },
        {
          variantId: '5c0b1a63-6c3a-4b8e-9d8f-111111111111',
          at: '2099-03-19T14:30:00.000Z',
          edited: false,
        },
      ],
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect((response.body as ApplyPlanResponse).results).toEqual([
      { variantId: variantOf(first, accounts.linkedin).id, outcome: 'planned', message: null },
      { variantId: variantOf(second, accounts.linkedin).id, outcome: 'planned', message: null },
      {
        variantId: '5c0b1a63-6c3a-4b8e-9d8f-111111111111',
        outcome: 'refused',
        message: 'This account was not found in this workspace.',
      },
    ]);
    expect(variantOf(await reload(first.id), accounts.linkedin)).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: '2099-03-16T08:00:00.000Z',
      plannedAtSource: 'calculated',
    });
    expect(variantOf(await reload(second.id), accounts.linkedin)).toMatchObject({
      plannedAt: '2099-03-19T14:30:00.000Z',
      plannedAtSource: 'manual',
    });

    // A time typed by hand is not changed by a plan, even when the row says it was edited.
    const again = await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, {
      rows: [
        {
          variantId: variantOf(second, accounts.linkedin).id,
          at: '2099-03-20T08:00:00.000Z',
          edited: true,
        },
      ],
    });
    expect((again.body as ApplyPlanResponse).results[0]).toMatchObject({
      outcome: 'refused',
      message: 'This time was typed by hand and is not changed by a plan.',
    });
    expect(variantOf(await reload(second.id), accounts.linkedin).plannedAt).toBe(
      '2099-03-19T14:30:00.000Z',
    );
    // Both accounts have a time now, so a plan offers neither. The one typed by hand is counted.
    const next = await previewCampaign(alice, campaign);
    expect(next.rows).toEqual([]);
    expect(next.leftAlone).toEqual({ manual: 1, scheduled: 0, published: 0 });
  });

  it('schedules the accounts of a post that needs no approval, as saving it with that time would', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Apply schedule',
      '2099-02-16',
      '2099-02-17',
    );
    const post = await makePost({
      campaignId: campaign,
      accountIds: [accounts.linkedin, accounts.instagram],
    });
    const plan = await previewCampaign(alice, campaign);
    expect(plan.rows.every((row) => row.onAccept === 'schedule')).toBe(true);
    const linkedin = rowFor(plan, post, accounts.linkedin);
    const instagram = rowFor(plan, post, accounts.instagram);
    expect(linkedin.proposedAt).toBe('2099-02-16T08:00:00.000Z');
    expect(instagram.proposedAt).toBe('2099-02-16T12:00:00.000Z');
    scheduleSpy.reset();
    const response = await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, {
      rows: [linkedin, instagram].map((row) => ({
        variantId: row.variantId,
        at: row.proposedAt,
        edited: false,
      })),
    });
    expect(response.status).toBe(200);
    expect((response.body as ApplyPlanResponse).results).toEqual([
      { variantId: linkedin.variantId, outcome: 'scheduled', message: null },
      // Instagram needs an image, which this post does not have.
      {
        variantId: instagram.variantId,
        outcome: 'refused',
        message: 'Instagram posts need an image.',
      },
    ]);
    const after = await reload(post.id);
    expect(variantOf(after, accounts.linkedin)).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-02-16T08:00:00.000Z',
      plannedAt: null,
    });
    expect(variantOf(after, accounts.instagram)).toMatchObject({
      status: 'draft',
      scheduledAt: null,
    });
    expect(scheduleSpy.calls).toBe(1);

    // Scheduled accounts are not offered again, only counted.
    const later = await previewCampaign(alice, campaign);
    expect(later.leftAlone.scheduled).toBe(1);
    expect(later.rows.map((row) => row.socialAccountId)).toEqual([accounts.instagram]);
  });

  it('refuses a time in the past, a rejected post, a scheduled account and a repeated row', async () => {
    const held = await makePost({ held: true });
    const rejected = await makePost({ held: true });
    expect((await alice.post(`/api/v1/posts/${rejected.id}/reject`, { reason: 'No' })).status).toBe(
      200,
    );
    const scheduled = await makePost({ at: '2099-02-20T08:00:00.000Z', accountIds: [accounts.x] });
    const rows = [
      {
        variantId: variantOf(held, accounts.linkedin).id,
        at: '2020-01-01T08:00:00.000Z',
        edited: false,
      },
      {
        variantId: variantOf(rejected, accounts.linkedin).id,
        at: '2099-02-21T08:00:00.000Z',
        edited: false,
      },
      {
        variantId: variantOf(scheduled, accounts.x).id,
        at: '2099-02-22T08:00:00.000Z',
        edited: false,
      },
      {
        variantId: variantOf(held, accounts.linkedin).id,
        at: '2099-02-23T08:00:00.000Z',
        edited: false,
      },
    ];
    const response = await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, { rows });
    expect((response.body as ApplyPlanResponse).results.map((result) => result.message)).toEqual([
      'The time is in the past.',
      'This post was rejected, so a plan does not change it. Reopen it first.',
      'Only an account that is still a draft can be given a time by a plan.',
      'This account is in the request more than once.',
    ]);
    expect(variantOf(await reload(held.id), accounts.linkedin).plannedAt).toBeNull();
    expect(variantOf(await reload(scheduled.id), accounts.x).scheduledAt).toBe(
      '2099-02-20T08:00:00.000Z',
    );
  });

  it('is for managers, and limited to 500 rows and to the workspace', async () => {
    const post = await makePost({ held: true });
    const row = {
      variantId: variantOf(post, accounts.linkedin).id,
      at: '2099-04-01T08:00:00.000Z',
      edited: false,
    };
    expect(
      (await bob.post(`/api/v1/workspaces/${ids.main}/plan/apply`, { rows: [row] })).status,
    ).toBe(403);
    expect(
      (await dave.post(`/api/v1/workspaces/${ids.main}/plan/apply`, { rows: [row] })).status,
    ).toBe(404);
    expect(
      (await new ContentClient().post(`/api/v1/workspaces/${ids.main}/plan/apply`, { rows: [row] }))
        .status,
    ).toBe(401);
    expect(
      (await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, { rows: [] })).status,
    ).toBe(400);
    const many = Array.from({ length: 501 }, () => row);
    expect(
      (await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, { rows: many })).status,
    ).toBe(400);
    // The variant is in another workspace for this request.
    const elsewhere = await alice.post(`/api/v1/workspaces/${ids.second}/plan/apply`, {
      rows: [row],
    });
    expect((elsewhere.body as ApplyPlanResponse).results[0]?.outcome).toBe('refused');
    expect(variantOf(await reload(post.id), accounts.linkedin).plannedAt).toBeNull();
    // Nothing above changed the post.
    await withDb((db) => {
      const result = applyPlan(db, ids.main, [{ ...row, at: '2020-01-01T00:00:00.000Z' }]);
      expect(result.results[0]?.outcome).toBe('refused');
    });
  });
});

describe('a plan for the whole workspace', () => {
  it('plans each campaign with its own period, shares the slots, and explains posts with no day', async () => {
    // Monday 9 and Tuesday 10 February 2099, GMT. One LinkedIn account, two campaigns.
    const brand = ids.brand2;
    const one = await newCampaign(alice, ids.second, brand, 'All one', '2099-02-09', '2099-02-10');
    const two = await newCampaign(alice, ids.second, brand, 'All two', '2099-02-09', '2099-02-10');
    const link = accounts.linkedin2;
    const postOne = await makePost({
      workspaceId: ids.second,
      brandId: brand,
      accountIds: [link],
      held: true,
      campaignId: one,
    });
    const postTwo = await makePost({
      workspaceId: ids.second,
      brandId: brand,
      accountIds: [link],
      held: true,
      campaignId: two,
    });
    const dated = await makePost({
      workspaceId: ids.second,
      brandId: brand,
      accountIds: [link],
      held: true,
      extra: { plannedDate: '2099-02-12' },
    });
    // The planned day of the third post was filled in when it was saved.
    expect(variantOf(dated, link).plannedAt).toBe('2099-02-12T08:00:00.000Z');
    const noDay = await makePost({
      workspaceId: ids.second,
      brandId: brand,
      accountIds: [link],
      held: true,
    });
    const response = await alice.post(`/api/v1/workspaces/${ids.second}/plan`, {});
    expect(response.status).toBe(200);
    const plan = response.body as PlanDto;
    expect(rowFor(plan, postOne, link).proposedAt).toBe('2099-02-09T08:00:00.000Z');
    // The second campaign has the same days, but the account is taken at 08:00 on the 9th.
    expect(rowFor(plan, postTwo, link).proposedAt).toBe('2099-02-10T08:00:00.000Z');
    expect(rowFor(plan, noDay, link)).toMatchObject({
      proposedAt: null,
      conflicts: ['This post has no planned day and is not in a campaign with dates.'],
    });
    expect(plan.rows.some((row) => row.postId === dated.id)).toBe(false);

    const recalculated = await alice.post(`/api/v1/workspaces/${ids.second}/plan`, {
      recalculate: true,
    });
    expect(rowFor(recalculated.body as PlanDto, dated, link)).toMatchObject({
      currentAt: '2099-02-12T08:00:00.000Z',
      proposedAt: '2099-02-12T08:00:00.000Z',
      changed: false,
    });
    expect((await bob.post(`/api/v1/workspaces/${ids.second}/plan`, {})).status).toBe(404);
    // The same through the service, with a clock that is part of the call.
    const direct = await withDb((db) =>
      previewWorkspacePlan(db, ids.second, {}, new Date('2099-02-10T07:30:00.000Z')),
    );
    // From 07:30 on the 10th only the 10th is left, and 08:00 that day is still ahead.
    expect(direct.rows.find((row) => row.postId === postOne.id)?.proposedAt).toBe(
      '2099-02-10T08:00:00.000Z',
    );
    expect(direct.rows.find((row) => row.postId === postTwo.id)?.proposedAt).toBe(null);
  });
});

describe('recommended times for one post', () => {
  it('answers for an unsaved post last in the campaign, and for a saved post in its own place', async () => {
    // Monday 7 to Friday 11 December 2099, GMT.
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Recommend',
      '2099-12-07',
      '2099-12-11',
    );
    const existing = await makePost({
      held: true,
      campaignId: campaign,
      accountIds: [accounts.linkedin, accounts.x],
    });
    const plan = await previewCampaign(alice, campaign);
    expect(rowFor(plan, existing, accounts.linkedin).proposedAt).toBe('2099-12-07T08:00:00.000Z');

    const unsaved = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: campaign,
      socialAccountIds: [accounts.linkedin, accounts.x],
    });
    expect(unsaved.status, JSON.stringify(unsaved.body)).toBe(200);
    const dto = unsaved.body as RecommendedTimesDto;
    expect(dto.period).toEqual({ startDate: '2099-12-07', endDate: '2099-12-11' });
    expect(dto.accounts.map((account) => account.socialAccountId)).toEqual([
      accounts.linkedin,
      accounts.x,
    ]);
    // Two paced posts: the existing one on the first day, this one on the last.
    expect(dto.accounts[0]?.slots[0]).toMatchObject({
      at: '2099-12-11T08:00:00.000Z',
      inWindow: true,
      warnings: [],
    });
    expect(dto.accounts[0]?.slots[0]?.reason).toContain('post 2 of 2, even pacing');
    expect(dto.accounts[0]?.slots.length).toBeGreaterThan(1);
    expect(dto.accounts[0]?.noFit).toBeNull();
    expect(dto.accounts[1]).toMatchObject({ platform: 'x' });
    expect(dto.accounts[1]?.slots[0]?.at).toBe('2099-12-11T12:30:00.000Z');

    // For the saved post itself, its own place in the order: first, so the first day.
    const own = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      postId: existing.id,
      campaignId: campaign,
      socialAccountIds: [accounts.linkedin],
    });
    expect((own.body as RecommendedTimesDto).accounts[0]?.slots[0]?.at).toBe(
      '2099-12-07T08:00:00.000Z',
    );
    // A planned day in the request is kept.
    const fixed = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: campaign,
      plannedDate: '2099-12-09',
      socialAccountIds: [accounts.linkedin],
    });
    expect((fixed.body as RecommendedTimesDto).accounts[0]?.slots[0]?.at).toBe(
      '2099-12-09T08:00:00.000Z',
    );
    // A week and weekday go through the workspace's plan calendar: week 49, Wednesday.
    const weekly = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: campaign,
      plannedWeek: 49,
      plannedWeekday: 3,
      socialAccountIds: [accounts.linkedin],
    });
    // Week 1 starts on 5 January, so week 49 starts on 7 December 2099 (48 weeks on).
    expect((weekly.body as RecommendedTimesDto).accounts[0]?.slots[0]?.at).toBe(
      '2099-12-09T08:00:00.000Z',
    );
  });

  it('tells a post that took its time from an accepted plan the same time again', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Agrees with the plan',
      '2099-06-08',
      '2099-06-12',
    );
    const first = await makePost({ held: true, campaignId: campaign });
    const second = await makePost({ held: true, campaignId: campaign });
    const plan = await previewCampaign(alice, campaign);
    // June is summer time in London: 08:00 there is 07:00 UTC.
    expect(plan.rows.map((row) => row.proposedAt)).toEqual([
      '2099-06-08T07:00:00.000Z',
      '2099-06-12T07:00:00.000Z',
    ]);
    const applied = await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, {
      rows: plan.rows.map((row) => ({
        variantId: row.variantId,
        at: row.proposedAt,
        edited: false,
      })),
    });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    for (const [post, at] of [
      [first, '2099-06-08T07:00:00.000Z'],
      [second, '2099-06-12T07:00:00.000Z'],
    ] as const) {
      const answer = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
        postId: post.id,
        campaignId: campaign,
        socialAccountIds: [accounts.linkedin],
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      expect(answer.body.accounts[0].slots[0].at).toBe(at);
    }
  });

  it('offers a time inside the period for a post whose planned day is outside it', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Day outside',
      '2099-07-06',
      '2099-07-10',
    );
    // Week 40 of a plan that starts on 5 January 2099 is in October, after the period.
    const post = await makePost({
      held: true,
      campaignId: campaign,
      extra: { plannedWeek: 40, plannedWeekday: 2 },
    });
    expect(post.plannedOn).toBe('2099-10-06');
    // The planned day is kept: the stored time is on it.
    expect(variantOf(post, accounts.linkedin).plannedAt).toBe('2099-10-06T07:00:00.000Z');
    const answer = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      postId: post.id,
      campaignId: campaign,
      socialAccountIds: [accounts.linkedin],
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.period).toEqual({ startDate: '2099-07-06', endDate: '2099-07-10' });
    expect(answer.body.accounts[0].slots[0].at).toBe('2099-07-06T07:00:00.000Z');
    // Asking changed nothing.
    expect(variantOf(await reload(post.id), accounts.linkedin).plannedAt).toBe(
      '2099-10-06T07:00:00.000Z',
    );
  });

  it("never offers a time that ignores another post's stored time", async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Keeps others fixed',
      '2099-09-14',
      '2099-09-18',
    );
    const placed = await makePost({ held: true, campaignId: campaign });
    const plan = await previewCampaign(alice, campaign);
    expect(plan.rows.map((row) => row.proposedAt)).toEqual(['2099-09-14T07:00:00.000Z']);
    await alice.post(`/api/v1/workspaces/${ids.main}/plan/apply`, {
      rows: plan.rows.map((row) => ({
        variantId: row.variantId,
        at: row.proposedAt,
        edited: false,
      })),
    });
    // A second post whose planned day is after the period. Its offer is inside the period, and
    // not on Monday 14 September at 08:00, which the first post has: LinkedIn's window is 08:00 to
    // 09:00 and the gap is 3 hours, so the next day is the first that fits.
    const late = await makePost({
      held: true,
      campaignId: campaign,
      extra: { plannedWeek: 40, plannedWeekday: 2 },
    });
    const answer = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      postId: late.id,
      campaignId: campaign,
      socialAccountIds: [accounts.linkedin],
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.accounts[0].slots[0].at).toBe('2099-09-15T07:00:00.000Z');
    expect(variantOf(await reload(placed.id), accounts.linkedin).plannedAt).toBe(
      '2099-09-14T07:00:00.000Z',
    );
  });

  it('works without a campaign, saying so when there is no planned day', async () => {
    const none = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: null,
      socialAccountIds: [accounts.linkedin],
    });
    expect(none.status).toBe(200);
    expect(none.body).toEqual({
      period: null,
      accounts: [
        {
          socialAccountId: accounts.linkedin,
          platform: 'linkedin',
          slots: [],
          noFit: 'This post has no planned day and is not in a campaign with dates.',
        },
      ],
    });
    const dated = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: null,
      plannedDate: '2099-11-03',
      socialAccountIds: [accounts.linkedin],
    });
    expect((dated.body as RecommendedTimesDto).accounts[0]?.slots[0]?.at).toBe(
      '2099-11-03T08:00:00.000Z',
    );
  });

  it('refuses accounts, campaigns and posts from elsewhere, and bad bodies', async () => {
    const other = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: null,
      socialAccountIds: [accounts.linkedin2],
    });
    expect(other.status).toBe(400);
    expect(other.body.error.fields[0].path).toBe('socialAccountIds');
    const campaign = await newCampaign(
      alice,
      ids.second,
      ids.brand2,
      'Elsewhere',
      '2099-12-07',
      '2099-12-11',
    );
    const wrongCampaign = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: campaign,
      socialAccountIds: [accounts.linkedin],
    });
    expect(wrongCampaign.body.error.fields[0].path).toBe('campaignId');
    const post = await makePost({
      workspaceId: ids.second,
      brandId: ids.brand2,
      accountIds: [accounts.linkedin2],
    });
    const wrongPost = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      postId: post.id,
      campaignId: null,
      socialAccountIds: [accounts.linkedin],
    });
    expect(wrongPost.body.error.fields[0].path).toBe('postId');
    const empty = await alice.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
      campaignId: null,
      socialAccountIds: [],
    });
    expect(empty.status).toBe(400);
    expect(
      (
        await dave.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
          campaignId: null,
          socialAccountIds: [accounts.linkedin],
        })
      ).status,
    ).toBe(404);
    // Anyone who can see the workspace may ask.
    expect(
      (
        await bob.post(`/api/v1/workspaces/${ids.main}/recommended-times`, {
          campaignId: null,
          plannedDate: '2099-11-04',
          socialAccountIds: [accounts.linkedin],
        })
      ).status,
    ).toBe(200);
  });
});

describe('what changes a stored time', () => {
  it('leaves times alone when a campaign changes dates or another post is saved or attached', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Untouched',
      '2099-08-03',
      '2099-08-07',
    );
    // 10 August 2099 is BST, so 08:00 London is 07:00 UTC.
    const held = await makePost({
      held: true,
      accountIds: [accounts.linkedin],
      extra: { plannedDate: '2099-08-10' },
    });
    expect(variantOf(held, accounts.linkedin)).toMatchObject({
      plannedAt: '2099-08-10T07:00:00.000Z',
      plannedAtSource: 'calculated',
    });
    expect(
      (
        await alice.patch(`/api/v1/campaigns/${campaign}`, {
          startDate: '2099-08-04',
          endDate: '2099-08-20',
        })
      ).status,
    ).toBe(200);
    const attached = await alice.put(`/api/v1/posts/${held.id}`, {
      brandId: ids.brand,
      title: 'Planned post',
      mediaAssetId: null,
      campaignId: campaign,
      variants: held.variants.map((variant) => ({
        socialAccountId: variant.socialAccountId,
        caption: variant.caption,
        scheduledAt: variant.plannedAt,
      })),
    });
    expect(attached.status, JSON.stringify(attached.body)).toBe(200);
    await makePost({
      held: true,
      accountIds: [accounts.linkedin],
      extra: { plannedDate: '2099-08-10' },
    });
    expect(variantOf(await reload(held.id), accounts.linkedin)).toMatchObject({
      plannedAt: '2099-08-10T07:00:00.000Z',
      plannedAtSource: 'calculated',
    });
  });

  it('keeps the plan of a held post made with a week and weekday, as an import would', async () => {
    const created = await withDb((db) =>
      savePost(
        db,
        {
          brandId: ids.brand,
          title: 'Imported',
          mediaAssetId: null,
          holdForApproval: true,
          postCode: 'IMP-001',
          plannedWeek: 6,
          plannedWeekday: 2,
          variants: [{ socialAccountId: accounts.x, caption: 'From a sheet', scheduledAt: null }],
        },
        { workspaceId: ids.main, userId: aliceId },
      ),
    );
    // Week 6 Tuesday is 10 February 2099.
    const saved = await reload(created.id);
    expect(saved).toMatchObject({
      plannedWeek: 6,
      plannedWeekday: 2,
      plannedOn: '2099-02-10',
      approvalState: 'awaiting_approval',
    });
    expect(variantOf(saved, accounts.x)).toMatchObject({
      plannedAt: '2099-02-10T12:30:00.000Z',
      plannedAtSource: 'calculated',
    });
    // Saving again, leaving the plan out, keeps it and the time.
    const again = await alice.put(`/api/v1/posts/${created.id}`, {
      brandId: ids.brand,
      title: 'Imported, edited',
      mediaAssetId: null,
      variants: [
        {
          socialAccountId: accounts.x,
          caption: 'Edited',
          scheduledAt: variantOf(saved, accounts.x).plannedAt,
        },
      ],
    });
    expect(again.body.post).toMatchObject({
      plannedWeek: 6,
      plannedWeekday: 2,
      plannedOn: '2099-02-10',
    });
    expect(variantOf(again.body.post as PostDto, accounts.x).plannedAt).toBe(
      '2099-02-10T12:30:00.000Z',
    );
    // Moving it to another weekday works the time out again.
    const moved = await alice.put(`/api/v1/posts/${created.id}`, {
      brandId: ids.brand,
      title: 'Imported, edited',
      mediaAssetId: null,
      plannedWeek: 6,
      plannedWeekday: 4,
      variants: [
        {
          socialAccountId: accounts.x,
          caption: 'Edited',
          scheduledAt: variantOf(saved, accounts.x).plannedAt,
        },
      ],
    });
    expect(variantOf(moved.body.post as PostDto, accounts.x)).toMatchObject({
      plannedAt: '2099-02-12T12:30:00.000Z',
      plannedAtSource: 'calculated',
    });
  });
});

describe('the services take the clock as a parameter', () => {
  it('previews a campaign from a given moment', async () => {
    const campaign = await newCampaign(
      alice,
      ids.main,
      ids.brand,
      'Clock',
      '2099-01-19',
      '2099-01-23',
    );
    const post = await makePost({ held: true, campaignId: campaign });
    // Mid-week: the first usable day is the day of `now`, and the window (08:00 to 09:00) is over.
    const plan = await withDb((db) => {
      const found = db
        .select()
        .from(schema.campaigns)
        .where(eq(schema.campaigns.id, campaign))
        .get();
      if (found === undefined) throw new Error('No campaign');
      return previewCampaignPlan(db, found, {}, new Date('2099-01-21T09:00:00.000Z'));
    });
    // One paced post, offset 0 of the days from Wednesday to Friday. 08:00 on Wednesday has gone,
    // so the nearest day with a time ahead is Thursday.
    expect(plan.rows.find((row) => row.postId === post.id)?.proposedAt).toBe(
      '2099-01-22T08:00:00.000Z',
    );
  });
});
