import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_POSTING_TIMES } from '@sp/contracts';
import type {
  ApprovalListDto,
  ApproveManyResponse,
  ApprovePostResponse,
  PostDto,
  PublishPostNowResponse,
  ScheduleSettingsDto,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { approvePost, unapprovePost } from '../src/posts/approval.js';
import { silentLogger } from '../src/logger.js';
import {
  findDueVariantIds,
  nextWakeTime,
  runTick,
  scheduleAwaitingTiktok,
} from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import { ContentClient } from './content-helpers.js';
import { testTimes } from './schedule-helpers.js';
import { storeVideo } from './video-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Posts that need the owner's approval. While a post waits, or is rejected, its accounts stay
 * drafts with a planned time and nothing can publish them.
 *
 *   Org A: alice (owner), bob (editor, cannot manage), carol (member, not in the workspace)
 *   Org B: dave (owner)
 *   Workspace A1 has brand "one" with Instagram, Facebook (not linked), LinkedIn and X accounts.
 *   Week 1 starts on Monday 5 January 2099, so "week 1, Tuesday" is 6 January 2099 (GMT).
 */
const ids = { org: '', ws: '', other: '', brand: '', otherBrand: '' };
const accounts = { instagram: '', facebook: '', linkedin: '', x: '', tiktok: '' };
let alice: ContentClient;
let bob: ContentClient;
let carol: ContentClient;
let dave: ContentClient;
let aliceId = '';
let instagramProvider: MockProvider;

const FAR_FUTURE = new Date('2100-01-01T00:00:00.000Z');
const slotSettings = {
  week1Start: '2099-01-05',
  breakStart: null,
  breakWeeks: 0,
  times: testTimes,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type VariantSpec = { account: keyof typeof accounts; at?: string | null; caption?: string };

/** A post saved as held for approval, as the composer does it. */
async function heldPost(
  specs: readonly VariantSpec[],
  extra: Record<string, unknown> = {},
): Promise<PostDto> {
  const response = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
    brandId: ids.brand,
    title: 'Held post',
    mediaAssetId: null,
    holdForApproval: true,
    variants: specs.map((spec) => ({
      socialAccountId: accounts[spec.account],
      caption: spec.caption ?? 'A caption',
      scheduledAt: spec.at === undefined ? null : spec.at,
    })),
    ...extra,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  await sleep(4);
  return response.body.post as PostDto;
}

const variantFor = (post: PostDto, account: keyof typeof accounts) => {
  const found = post.variants.find((variant) => variant.socialAccountId === accounts[account]);
  if (found === undefined) throw new Error(`No ${account} variant`);
  return found;
};

async function reload(postId: string): Promise<PostDto> {
  return (await alice.get(`/api/v1/posts/${postId}`)).body.post as PostDto;
}

function run<T>(call: (deps: EngineDeps) => T | Promise<T>, now: Date): Promise<T> {
  return withDb((db) =>
    call({
      db,
      providers: new Map([['instagram', instagramProvider]]),
      logger: silentLogger,
      media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
      now: () => now,
    }),
  );
}

beforeAll(async () => {
  ids.org = await createOrganisation('Approval org');
  const orgB = await createOrganisation('Approval org b');
  const aliceUser = await createUser('appr_alice', { organisationId: ids.org, role: 'owner' });
  const bobUser = await createUser('appr_bob', { organisationId: ids.org, role: 'member' });
  const carolUser = await createUser('appr_carol', { organisationId: ids.org, role: 'member' });
  const daveUser = await createUser('appr_dave', { organisationId: orgB, role: 'owner' });
  aliceId = aliceUser.id;
  ids.ws = await createWorkspace(ids.org, 'approval ws');
  ids.other = await createWorkspace(ids.org, 'approval other');
  ids.brand = await createBrand(ids.ws, 'Approval brand');
  ids.otherBrand = await createBrand(ids.other, 'Approval other brand');
  await addWorkspaceMember(ids.ws, bobUser.id, 'editor');
  await addWorkspaceMember(ids.other, bobUser.id, 'admin');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  carol = new ContentClient().as(carolUser.id);
  dave = new ContentClient().as(daveUser.id);
  const add = async (platform: string, handle: string) =>
    (await alice.post(`/api/v1/brands/${ids.brand}/accounts`, { platform, handle })).body.account
      .id as string;
  accounts.instagram = await add('instagram', 'appr_ig');
  accounts.facebook = await add('facebook', 'Approval Page');
  accounts.linkedin = await add('linkedin', 'appr-li');
  accounts.x = await add('x', 'appr_x');
  accounts.tiktok = await add('tiktok', 'appr_tt');
  const saved = await alice.put(`/api/v1/workspaces/${ids.ws}/schedule-settings`, slotSettings);
  expect(saved.status).toBe(200);
});

describe('schedule settings', () => {
  it('starts from the defaults with no week 1, and only for managers', async () => {
    const fresh = await alice.get(`/api/v1/workspaces/${ids.other}/schedule-settings`);
    expect(fresh.status).toBe(200);
    expect(fresh.body.settings).toMatchObject({
      week1Start: null,
      breakStart: null,
      breakWeeks: 0,
      saved: false,
      times: DEFAULT_POSTING_TIMES,
      timesSource: 'defaults',
    });
    expect((await bob.get(`/api/v1/workspaces/${ids.ws}/schedule-settings`)).status).toBe(403);
    expect(
      (await bob.put(`/api/v1/workspaces/${ids.ws}/schedule-settings`, slotSettings)).status,
    ).toBe(403);
    expect((await carol.get(`/api/v1/workspaces/${ids.ws}/schedule-settings`)).status).toBe(404);
    expect((await dave.get(`/api/v1/workspaces/${ids.ws}/schedule-settings`)).status).toBe(404);
    expect(
      (await new ContentClient().get(`/api/v1/workspaces/${ids.ws}/schedule-settings`)).status,
    ).toBe(401);
  });

  it('saves, replaces and reads back, and refuses a week 1 that is not a Monday', async () => {
    const bad = await alice.put(`/api/v1/workspaces/${ids.other}/schedule-settings`, {
      ...slotSettings,
      week1Start: '2099-01-06',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields[0].path).toBe('week1Start');
    const saved = await alice.put(`/api/v1/workspaces/${ids.other}/schedule-settings`, {
      ...slotSettings,
      breakStart: '2099-02-02',
      breakWeeks: 2,
    });
    expect(saved.body.settings).toMatchObject({
      saved: true,
      breakStart: '2099-02-02',
      breakWeeks: 2,
    });
    const replaced = await alice.put(`/api/v1/workspaces/${ids.other}/schedule-settings`, {
      ...slotSettings,
      times: { ...testTimes, x: { ...testTimes.x, minGapMinutes: 90, maxPerDay: 3 } },
    });
    const settings = replaced.body.settings as ScheduleSettingsDto;
    expect(settings.breakStart).toBeNull();
    expect(settings.breakWeeks).toBe(0);
    expect(settings.timesSource).toBe('saved');
    expect(settings.times.x).toEqual({ ...testTimes.x, minGapMinutes: 90, maxPerDay: 3 });
    expect(
      (
        (await alice.get(`/api/v1/workspaces/${ids.other}/schedule-settings`)).body
          .settings as ScheduleSettingsDto
      ).times.x,
    ).toEqual({ ...testTimes.x, minGapMinutes: 90, maxPerDay: 3 });
  });
});

describe('a post held for approval', () => {
  it('keeps its accounts as drafts with the times as plans', async () => {
    const post = await heldPost([
      { account: 'linkedin', at: '2099-03-02T09:00:00.000Z' },
      { account: 'x', at: null },
    ]);
    expect(post.approvalState).toBe('awaiting_approval');
    const linkedin = variantFor(post, 'linkedin');
    expect(linkedin).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: '2099-03-02T09:00:00.000Z',
      plannedAtSource: 'manual',
    });
    expect(variantFor(post, 'x')).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: null,
    });
  });

  it('is never published, made ready, woken for or listed, even with times long past', async () => {
    const post = await heldPost([
      { account: 'instagram', at: '2020-01-01T09:00:00.000Z' },
      { account: 'linkedin', at: '2020-01-01T10:00:00.000Z' },
    ]);
    expect(post.variants.every((variant) => variant.status === 'draft')).toBe(true);
    expect(await run((deps) => findDueVariantIds(deps.db, FAR_FUTURE), FAR_FUTURE)).toEqual([]);
    const result = await run((deps) => runTick(deps), FAR_FUTURE);
    expect(result).toMatchObject({ ready: 0, missed: 0, results: [] });
    expect(instagramProvider.published).toEqual([]);
    expect(await run((deps) => nextWakeTime(deps.db), FAR_FUTURE)).toBeNull();
    const after = await reload(post.id);
    expect(after.variants.every((variant) => variant.status === 'draft')).toBe(true);
    const ready = await alice.get('/api/v1/ready-to-post');
    expect(
      (ready.body.items as Array<{ postId: string }>).some((item) => item.postId === post.id),
    ).toBe(false);
  });

  it('cannot be posted now, as a whole or one account at a time', async () => {
    const post = await heldPost([{ account: 'linkedin', at: null, caption: 'Now' }]);
    const all = await alice.post(`/api/v1/posts/${post.id}/publish-now`, {});
    expect(all.status).toBe(200);
    const results = (all.body as PublishPostNowResponse).results;
    expect(results[0]?.outcome).toBe('skipped');
    expect(results[0]?.reasons.join(' ')).toContain('waiting for approval');
    const one = await alice.post(
      `/api/v1/variants/${variantFor(post, 'linkedin').id}/publish-now`,
      {},
    );
    expect(one.status).toBe(409);
    expect(one.body.error.message).toContain('waiting for approval');
    expect((await reload(post.id)).variants[0]?.status).toBe('draft');
  });

  it('is counted for the menu as posts, and appears on the calendar as a plan', async () => {
    const before = (await alice.get('/api/v1/publishing/summary')).body.summary.awaitingApproval;
    const post = await heldPost([
      { account: 'linkedin', at: '2099-04-01T09:00:00.000Z' },
      { account: 'x', at: '2099-04-01T11:00:00.000Z' },
    ]);
    const summary = (await alice.get('/api/v1/publishing/summary')).body.summary;
    expect(summary.awaitingApproval).toBe(before + 1);
    expect(summary.scheduled).toBeGreaterThanOrEqual(0);
    const calendar = await alice.get(
      `/api/v1/calendar?from=2099-04-01T00:00:00.000Z&to=2099-04-02T00:00:00.000Z&workspaceId=${ids.ws}`,
    );
    const entries = (calendar.body.entries as Array<Record<string, unknown>>).filter(
      (entry) => entry['postId'] === post.id,
    );
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry['approvalState'] === 'awaiting_approval')).toBe(true);
    expect(entries.every((entry) => entry['status'] === 'draft')).toBe(true);
    expect(entries.map((entry) => entry['at']).sort()).toEqual([
      '2099-04-01T09:00:00.000Z',
      '2099-04-01T11:00:00.000Z',
    ]);
  });

  it('stays held when saved again without saying otherwise, keeping edited captions', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-03-03T09:00:00.000Z' }]);
    const resaved = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId: ids.brand,
      title: 'Edited',
      mediaAssetId: null,
      variants: [
        {
          socialAccountId: accounts.linkedin,
          caption: 'New caption',
          scheduledAt: '2099-03-03T09:00:00.000Z',
        },
      ],
    });
    expect(resaved.status).toBe(200);
    const saved = resaved.body.post as PostDto;
    expect(saved.approvalState).toBe('awaiting_approval');
    expect(saved.variants[0]).toMatchObject({ caption: 'New caption', status: 'draft' });
  });

  it('can be put into approval by hand from a scheduled post, and taken out again', async () => {
    const create = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      brandId: ids.brand,
      title: 'Was scheduled',
      mediaAssetId: null,
      variants: [
        { socialAccountId: accounts.x, caption: 'Hello', scheduledAt: '2099-05-01T09:00:00.000Z' },
      ],
    });
    const post = create.body.post as PostDto;
    expect(post.approvalState).toBe('not_needed');
    expect(post.variants[0]?.status).toBe('scheduled');

    const held = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId: ids.brand,
      title: 'Was scheduled',
      mediaAssetId: null,
      holdForApproval: true,
      variants: [
        { socialAccountId: accounts.x, caption: 'Hello', scheduledAt: '2099-05-01T09:00:00.000Z' },
      ],
    });
    const heldPostDto = held.body.post as PostDto;
    expect(heldPostDto.approvalState).toBe('awaiting_approval');
    expect(heldPostDto.variants[0]).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: '2099-05-01T09:00:00.000Z',
    });
    expect(await run((deps) => nextWakeTime(deps.db), FAR_FUTURE)).toBeNull();

    const released = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId: ids.brand,
      title: 'Was scheduled',
      mediaAssetId: null,
      holdForApproval: false,
      variants: [
        { socialAccountId: accounts.x, caption: 'Hello', scheduledAt: '2099-05-01T09:00:00.000Z' },
      ],
    });
    expect((released.body.post as PostDto).approvalState).toBe('not_needed');
    expect((released.body.post as PostDto).variants[0]).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-05-01T09:00:00.000Z',
    });
  });

  it('cannot be held once an account has been published', async () => {
    const post = (
      await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
        brandId: ids.brand,
        title: 'Already out',
        mediaAssetId: null,
        variants: [{ socialAccountId: accounts.x, caption: 'Out', scheduledAt: null }],
      })
    ).body.post as PostDto;
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: new Date() })
        .where(eq(schema.publicationVariants.postId, post.id))
        .run();
    });
    const response = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId: ids.brand,
      title: 'Already out',
      mediaAssetId: null,
      holdForApproval: true,
      variants: [{ socialAccountId: accounts.x, caption: 'Out', scheduledAt: null }],
    });
    expect(response.status).toBe(409);
  });
});

describe('times worked out from the schedule', () => {
  it('fills in the time of each account from the plan, with Facebook and Instagram sharing', async () => {
    const post = await heldPost(
      [
        { account: 'linkedin' },
        { account: 'x' },
        { account: 'instagram' },
        { account: 'facebook' },
      ],
      { plannedWeek: 1, plannedWeekday: 2 },
    );
    // Tuesday 6 January 2099 is GMT, so wall times are UTC times.
    expect(post.plannedOn).toBe('2099-01-06');
    expect(variantFor(post, 'linkedin')).toMatchObject({
      plannedAt: '2099-01-06T08:00:00.000Z',
      plannedAtSource: 'calculated',
    });
    expect(variantFor(post, 'x').plannedAt).toBe('2099-01-06T12:30:00.000Z');
    expect(variantFor(post, 'instagram').plannedAt).toBe('2099-01-06T12:00:00.000Z');
    expect(variantFor(post, 'facebook').plannedAt).toBe('2099-01-06T12:00:00.000Z');
  });

  it('puts a second post on the same account later, and one on another account at the window start', async () => {
    const first = await heldPost([{ account: 'linkedin' }, { account: 'instagram' }], {
      plannedWeek: 2,
      plannedWeekday: 3,
    });
    const second = await heldPost([{ account: 'linkedin' }, { account: 'facebook' }], {
      plannedWeek: 2,
      plannedWeekday: 3,
    });
    const otherDay = await heldPost([{ account: 'linkedin' }], {
      plannedWeek: 2,
      plannedWeekday: 4,
    });
    expect(variantFor(first, 'linkedin').plannedAt).toBe('2099-01-14T08:00:00.000Z');
    expect(variantFor(first, 'instagram').plannedAt).toBe('2099-01-14T12:00:00.000Z');
    // LinkedIn's window is 08:00 to 09:00 and the gap is 3 hours, so the second post on the same
    // account goes outside the window, the first time 3 hours after the first: 11:00.
    expect(variantFor(second, 'linkedin').plannedAt).toBe('2099-01-14T11:00:00.000Z');
    // Facebook is another account, so it has the window start to itself.
    expect(variantFor(second, 'facebook').plannedAt).toBe('2099-01-14T12:00:00.000Z');
    expect(variantFor(otherDay, 'linkedin').plannedAt).toBe('2099-01-15T08:00:00.000Z');
  });

  it('uses a fixed date, in London time across the change of clocks', async () => {
    const post = await heldPost([{ account: 'linkedin' }], { plannedDate: '2099-06-10' });
    // 10 June is BST, so 08:00 London is 07:00 UTC.
    expect(variantFor(post, 'linkedin').plannedAt).toBe('2099-06-10T07:00:00.000Z');
    expect(post.plannedOn).toBe('2099-06-10');
  });

  it('keeps every time when the settings change, and offers the new ones as a plan', async () => {
    const post = await heldPost(
      [{ account: 'linkedin', at: '2099-07-01T15:00:00.000Z' }, { account: 'x' }],
      { plannedWeek: 3, plannedWeekday: 1 },
    );
    expect(variantFor(post, 'linkedin')).toMatchObject({
      plannedAt: '2099-07-01T15:00:00.000Z',
      plannedAtSource: 'manual',
    });
    expect(variantFor(post, 'x')).toMatchObject({
      plannedAt: '2099-01-19T12:30:00.000Z',
      plannedAtSource: 'calculated',
    });

    const settings = await alice.put(`/api/v1/workspaces/${ids.ws}/schedule-settings`, {
      ...slotSettings,
      breakStart: '2099-01-19',
      breakWeeks: 1,
    });
    expect(settings.status).toBe(200);
    const after = await reload(post.id);
    // Saving settings changed nothing, although week 3 Monday is now 26 January.
    expect(variantFor(after, 'x').plannedAt).toBe('2099-01-19T12:30:00.000Z');
    expect(variantFor(after, 'linkedin').plannedAt).toBe('2099-07-01T15:00:00.000Z');
    const plan = await alice.post(`/api/v1/workspaces/${ids.ws}/plan`, { recalculate: true });
    const row = (plan.body.rows as Array<Record<string, unknown>>).find(
      (item) => item['variantId'] === variantFor(post, 'x').id,
    );
    expect(row).toMatchObject({
      currentAt: '2099-01-19T12:30:00.000Z',
      proposedAt: '2099-01-26T12:30:00.000Z',
      changed: true,
    });
    // Put the settings back for the other tests.
    await alice.put(`/api/v1/workspaces/${ids.ws}/schedule-settings`, slotSettings);
    expect(variantFor(await reload(post.id), 'x').plannedAt).toBe('2099-01-19T12:30:00.000Z');
  });

  it('works out the calculated times again when the planned day of a held post changes', async () => {
    const post = await heldPost(
      [{ account: 'x' }, { account: 'linkedin', at: '2099-07-05T15:00:00.000Z' }],
      {
        plannedDate: '2099-05-04',
      },
    );
    expect(variantFor(post, 'x').plannedAt).toBe('2099-05-04T11:30:00.000Z');
    const moved = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId: ids.brand,
      title: 'Held post',
      mediaAssetId: null,
      plannedDate: '2099-05-06',
      variants: post.variants.map((variant) => ({
        socialAccountId: variant.socialAccountId,
        caption: variant.caption,
        scheduledAt: variant.plannedAt,
      })),
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const after = moved.body.post as PostDto;
    expect(variantFor(after, 'x')).toMatchObject({
      plannedAt: '2099-05-06T11:30:00.000Z',
      plannedAtSource: 'calculated',
    });
    expect(variantFor(after, 'linkedin')).toMatchObject({
      plannedAt: '2099-07-05T15:00:00.000Z',
      plannedAtSource: 'manual',
    });
  });
});

describe('approving', () => {
  it('schedules every account at its planned time, and records who and when', async () => {
    const post = await heldPost(
      [
        { account: 'linkedin', at: '2099-08-02T09:00:00.000Z' },
        { account: 'instagram', at: '2099-08-02T12:00:00.000Z' },
      ],
      { format: 'carousel' },
    );
    const response = await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const body = response.body as ApprovePostResponse;
    expect(body).toMatchObject({ scheduledAccounts: 2, draftAccounts: 0 });
    expect(body.post).toMatchObject({
      approvalState: 'approved',
      approvalDecidedByName: 'appr_alice',
    });
    expect(body.post.approvalDecidedAt).not.toBeNull();
    expect(variantFor(body.post, 'linkedin')).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-08-02T09:00:00.000Z',
    });
    const row = await withDb((db) =>
      db.select().from(schema.posts).where(eq(schema.posts.id, post.id)).get(),
    );
    expect(row?.approvalDecidedBy).toBe(aliceId);

    // The engine now acts on it: a by-hand account becomes ready when due.
    await run((deps) => runTick(deps), FAR_FUTURE);
    const after = await reload(post.id);
    expect(variantFor(after, 'linkedin').status).toBe('ready_to_post');
    expect(variantFor(after, 'instagram').status).toBe('ready_to_post');
  });

  it('publishes an automatic account once it is approved and due', async () => {
    const upload = await alice.request('POST', `/api/v1/workspaces/${ids.ws}/media`, {
      headers: { 'Content-Type': 'image/jpeg', 'X-Filename': 'a.jpg' },
      raw: new Uint8Array([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x04, 0x38,
        0x04, 0x38, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
      ]),
    });
    const post = await heldPost([{ account: 'instagram', at: '2099-08-03T12:00:00.000Z' }], {
      mediaAssetId: upload.body.media.id as string,
    });
    const approve = await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    expect(approve.status).toBe(200);
    // Five minutes after its time: any later and it would count as missed.
    const result = await run((deps) => runTick(deps), new Date('2099-08-03T12:05:00.000Z'));
    expect(result.results).toHaveLength(1);
    expect(instagramProvider.published).toHaveLength(1);
    expect(variantFor(await reload(post.id), 'instagram').status).toBe('published');
  });

  it('schedules only the ticked accounts and leaves the rest as drafts with their plans', async () => {
    const post = await heldPost([
      { account: 'linkedin', at: '2099-09-01T08:00:00.000Z' },
      { account: 'x', at: '2099-09-01T12:30:00.000Z' },
      { account: 'facebook', at: '2099-09-01T12:00:00.000Z' },
    ]);
    const ticked = [variantFor(post, 'linkedin').id, variantFor(post, 'x').id];
    const response = await alice.post(`/api/v1/posts/${post.id}/approve`, { variantIds: ticked });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ scheduledAccounts: 2, draftAccounts: 1 });
    const after = response.body.post as PostDto;
    expect(variantFor(after, 'linkedin').status).toBe('scheduled');
    expect(variantFor(after, 'facebook')).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: '2099-09-01T12:00:00.000Z',
    });
    // The unticked account is not touched by the engine.
    await run((deps) => runTick(deps), FAR_FUTURE);
    expect(variantFor(await reload(post.id), 'facebook').status).toBe('draft');
  });

  it('refuses to approve with no account ticked, or an account that is not the post own', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-09-02T08:00:00.000Z' }]);
    const none = await alice.post(`/api/v1/posts/${post.id}/approve`, { variantIds: [] });
    expect(none.status).toBe(400);
    const foreign = await alice.post(`/api/v1/posts/${post.id}/approve`, {
      variantIds: [crypto.randomUUID()],
    });
    expect(foreign.status).toBe(400);
    expect((await reload(post.id)).approvalState).toBe('awaiting_approval');
    const empty = await heldPost([]);
    expect((await alice.post(`/api/v1/posts/${empty.id}/approve`, {})).status).toBe(400);
  });

  it('refuses with a reason for each account whose time is past, and changes nothing', async () => {
    const post = await heldPost([
      { account: 'linkedin', at: '2020-01-01T08:00:00.000Z' },
      { account: 'x', at: '2099-09-03T12:30:00.000Z' },
    ]);
    const response = await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('cannot_schedule');
    const fields = response.body.error.fields as Array<{ path: string; message: string }>;
    expect(fields).toHaveLength(1);
    expect(fields[0]?.path).toBe(`variants.${variantFor(post, 'linkedin').id}`);
    expect(fields[0]?.message).toContain('in the past');
    const after = await reload(post.id);
    expect(after.approvalState).toBe('awaiting_approval');
    expect(after.variants.every((variant) => variant.status === 'draft')).toBe(true);
  });

  it('moves a past time to the next free recommended time when asked, and keeps later ones as planned', async () => {
    const post = await heldPost([
      { account: 'linkedin', at: '2020-01-01T08:00:00.000Z' },
      { account: 'x', at: '2099-09-04T12:30:00.000Z' },
    ]);
    // 2099-02-01 is a Sunday in winter, so London time is UTC. LinkedIn's window is 08:00 to 09:00
    // every day, and nothing else uses that account on that day.
    const result = await withDb((db) =>
      approvePost(db, post.id, {
        userId: aliceId,
        useNextFreeSlot: true,
        now: new Date('2099-02-01T00:00:00.000Z'),
      }),
    );
    expect(result).toMatchObject({ scheduledAccounts: 2, draftAccounts: 0 });
    const after = await reload(post.id);
    expect(variantFor(after, 'linkedin')).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-02-01T08:00:00.000Z',
      plannedAtSource: 'manual',
    });
    expect(variantFor(after, 'x').scheduledAt).toBe('2099-09-04T12:30:00.000Z');
  });

  it("never moves a time past midnight: late in the evening it is the next day's window", async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2020-01-01T08:00:00.000Z' }]);
    // LinkedIn's window is 08:00 to 09:00. At 23:41 that day has no time left.
    await withDb((db) =>
      approvePost(db, post.id, {
        userId: aliceId,
        useNextFreeSlot: true,
        now: new Date('2099-11-10T23:41:00.000Z'),
      }),
    );
    expect(variantFor(await reload(post.id), 'linkedin').scheduledAt).toBe(
      '2099-11-11T08:00:00.000Z',
    );
  });

  it('gives two posts moved to the next free time different times', async () => {
    const one = await heldPost([{ account: 'x', at: '2020-01-01T12:30:00.000Z' }]);
    const two = await heldPost([{ account: 'x', at: '2020-01-01T12:30:00.000Z' }]);
    const now = new Date('2099-02-01T00:00:00.000Z');
    await withDb((db) => approvePost(db, one.id, { userId: aliceId, useNextFreeSlot: true, now }));
    await withDb((db) => approvePost(db, two.id, { userId: aliceId, useNextFreeSlot: true, now }));
    // X's window is 12:30 to 13:30 and the gap is 3 hours: the first post takes 12:30 on the first
    // day, so the second cannot go in the window that day and takes the next day's start.
    expect(variantFor(await reload(one.id), 'x').scheduledAt).toBe('2099-02-01T12:30:00.000Z');
    expect(variantFor(await reload(two.id), 'x').scheduledAt).toBe('2099-02-02T12:30:00.000Z');
  });

  it('puts an account with no time in the next free slot when asked', async () => {
    const post = await heldPost([{ account: 'linkedin' }]);
    await withDb((db) =>
      approvePost(db, post.id, {
        userId: aliceId,
        useNextFreeSlot: true,
        now: new Date('2099-12-14T00:00:00.000Z'),
      }),
    );
    expect(variantFor(await reload(post.id), 'linkedin')).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-12-14T08:00:00.000Z',
    });
  });

  it("uses the campaign's dates for the next free slot, and today when they have not started", async () => {
    const made = await alice.post(`/api/v1/workspaces/${ids.ws}/campaigns`, {
      brandId: ids.brand,
      name: 'Spring push',
      startDate: '2099-03-10',
      endDate: '2099-03-31',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const campaignId = (made.body as { campaign: { id: string } }).campaign.id;
    const post = await heldPost([{ account: 'linkedin' }], { campaignId });
    await withDb((db) =>
      approvePost(db, post.id, {
        userId: aliceId,
        useNextFreeSlot: true,
        now: new Date('2099-02-01T00:00:00.000Z'),
      }),
    );
    // The campaign starts on Tuesday 10 March, so the slot is in its first window, not today's.
    expect(variantFor(await reload(post.id), 'linkedin').scheduledAt).toBe(
      '2099-03-10T08:00:00.000Z',
    );
  });

  it('says so when there is no recommended time in the next 60 days, and changes nothing', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2020-01-01T08:00:00.000Z' }]);
    const settings = {
      ...slotSettings,
      times: { ...testTimes, linkedin: { ...testTimes.linkedin, windows: [] } },
    };
    expect(
      (await alice.put(`/api/v1/workspaces/${ids.ws}/schedule-settings`, settings)).status,
    ).toBe(200);
    try {
      const refused = await alice.post(`/api/v1/posts/${post.id}/approve`, {
        useNextFreeSlot: true,
      });
      expect(refused.status).toBe(422);
      expect(refused.body.error.fields).toEqual([
        {
          path: `variants.${variantFor(post, 'linkedin').id}`,
          message: 'There is no free recommended time in the next 60 days.',
        },
      ]);
      expect((await reload(post.id)).approvalState).toBe('awaiting_approval');
    } finally {
      await alice.put(`/api/v1/workspaces/${ids.ws}/schedule-settings`, slotSettings);
    }
  });

  it('takes a time given for an account instead of the planned one', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2020-01-01T08:00:00.000Z' }]);
    const variantId = variantFor(post, 'linkedin').id;
    const response = await alice.post(`/api/v1/posts/${post.id}/approve`, {
      times: { [variantId]: '2099-10-01T10:15:00.000Z' },
    });
    expect(response.status).toBe(200);
    expect(variantFor((response.body as ApprovePostResponse).post, 'linkedin')).toMatchObject({
      scheduledAt: '2099-10-01T10:15:00.000Z',
      plannedAtSource: 'manual',
    });
  });

  it('puts an account with no time in the next free slot, and refuses one that breaks a platform rule', async () => {
    const noTime = await heldPost([{ account: 'linkedin' }]);
    const placed = await withDb((db) =>
      approvePost(db, noTime.id, { userId: aliceId, now: new Date('2099-02-01T00:00:00.000Z') }),
    );
    expect(placed).toMatchObject({ scheduledAccounts: 1, draftAccounts: 0 });
    const placedVariant = variantFor(await reload(noTime.id), 'linkedin');
    expect(placedVariant.status).toBe('scheduled');
    // The first free LinkedIn slot from then (the window is 08:00 to 09:00 each day).
    expect(placedVariant.scheduledAt).toMatch(/^2099-02-\d\dT08:\d\d:00\.000Z$/);

    const noImage = await heldPost([
      { account: 'instagram', at: '2099-10-02T12:00:00.000Z' },
      { account: 'linkedin', at: '2099-10-02T08:00:00.000Z', caption: 'x'.repeat(3001) },
    ]);
    const refused = await alice.post(`/api/v1/posts/${noImage.id}/approve`, {});
    expect(refused.status).toBe(422);
    const text = (refused.body.error.fields as Array<{ message: string }>)
      .map((field) => field.message)
      .join(' ');
    expect(text).toContain('Instagram posts need an image');
    expect(text).toContain('LinkedIn allows 3000');
  });

  it('does not need an Instagram image for a carousel', async () => {
    const post = await heldPost([{ account: 'instagram', at: '2099-10-03T12:00:00.000Z' }], {
      format: 'carousel',
    });
    expect((await alice.post(`/api/v1/posts/${post.id}/approve`, {})).status).toBe(200);
  });

  it('cannot be approved twice, and cannot be approved after a rejection', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-10-04T08:00:00.000Z' }]);
    expect((await alice.post(`/api/v1/posts/${post.id}/approve`, {})).status).toBe(200);
    const again = await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    expect(again.status).toBe(409);
    expect(again.body.error.message).toContain('already been approved');
    const plain = (
      await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
        brandId: ids.brand,
        title: 'No approval',
        mediaAssetId: null,
        variants: [],
      })
    ).body.post as PostDto;
    expect((await alice.post(`/api/v1/posts/${plain.id}/approve`, {})).status).toBe(409);
  });

  it('keeps the approval when the approved post is edited and saved again', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-10-05T08:00:00.000Z' }]);
    await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    const resaved = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId: ids.brand,
      title: 'Retitled',
      mediaAssetId: null,
      variants: [
        {
          socialAccountId: accounts.linkedin,
          caption: 'A caption',
          scheduledAt: '2099-10-05T08:00:00.000Z',
        },
      ],
    });
    expect((resaved.body.post as PostDto).approvalState).toBe('approved');
    expect((resaved.body.post as PostDto).approvalDecidedByName).toBe('appr_alice');
  });
});

describe('rejecting and reopening', () => {
  it('rejects with a reason, keeps the post held and visible under Rejected', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-11-01T08:00:00.000Z' }]);
    const response = await alice.post(`/api/v1/posts/${post.id}/reject`, { reason: 'Wrong tone.' });
    expect(response.status).toBe(200);
    expect(response.body.post).toMatchObject({
      approvalState: 'rejected',
      approvalNote: 'Wrong tone.',
      approvalDecidedByName: 'appr_alice',
    });
    const awaiting = (await alice.get('/api/v1/approvals')).body as ApprovalListDto;
    expect(awaiting.items.some((item) => item.post.id === post.id)).toBe(false);
    const rejected = (await alice.get('/api/v1/approvals?state=rejected')).body as ApprovalListDto;
    expect(rejected.items.some((item) => item.post.id === post.id)).toBe(true);
    // Held: nothing happens, and it cannot be approved or posted.
    await run((deps) => runTick(deps), FAR_FUTURE);
    expect(variantFor(await reload(post.id), 'linkedin').status).toBe('draft');
    expect((await alice.post(`/api/v1/posts/${post.id}/approve`, {})).status).toBe(409);
    expect(
      (await alice.post(`/api/v1/posts/${post.id}/publish-now`, {})).body.results[0].outcome,
    ).toBe('skipped');
    const summary = (await alice.get('/api/v1/publishing/summary')).body.summary;
    const counted = (await alice.get('/api/v1/approvals')).body.items.length;
    expect(summary.awaitingApproval).toBe(counted);
  });

  it('reopens a rejected post, once', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-11-02T08:00:00.000Z' }]);
    await alice.post(`/api/v1/posts/${post.id}/reject`, {});
    const reopened = await alice.post(`/api/v1/posts/${post.id}/reopen`, {});
    expect(reopened.status).toBe(200);
    expect(reopened.body.post).toMatchObject({
      approvalState: 'awaiting_approval',
      approvalDecidedByName: null,
      approvalNote: null,
    });
    expect((await alice.post(`/api/v1/posts/${post.id}/reopen`, {})).status).toBe(409);
    expect((await alice.post(`/api/v1/posts/${post.id}/approve`, {})).status).toBe(200);
  });

  it('cannot reject a post twice or one that is approved', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-11-03T08:00:00.000Z' }]);
    expect((await alice.post(`/api/v1/posts/${post.id}/reject`, {})).status).toBe(200);
    expect((await alice.post(`/api/v1/posts/${post.id}/reject`, {})).status).toBe(409);
    const other = await heldPost([{ account: 'linkedin', at: '2099-11-04T08:00:00.000Z' }]);
    await alice.post(`/api/v1/posts/${other.id}/approve`, {});
    expect((await alice.post(`/api/v1/posts/${other.id}/reject`, {})).status).toBe(409);
  });

  it('can be edited while rejected, and the edit keeps it rejected', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-11-05T08:00:00.000Z' }]);
    await alice.post(`/api/v1/posts/${post.id}/reject`, { reason: 'Fix the caption.' });
    const resaved = await alice.put(`/api/v1/posts/${post.id}`, {
      brandId: ids.brand,
      title: 'Held post',
      mediaAssetId: null,
      variants: [
        {
          socialAccountId: accounts.linkedin,
          caption: 'Fixed',
          scheduledAt: '2099-11-05T08:00:00.000Z',
        },
      ],
    });
    expect((resaved.body.post as PostDto).approvalState).toBe('rejected');
    expect((resaved.body.post as PostDto).approvalNote).toBe('Fix the caption.');
  });
});

describe('undoing an approval', () => {
  it('returns an approved post to approval, with its accounts as drafts and times kept', async () => {
    const post = await heldPost([
      { account: 'linkedin', at: '2099-11-10T08:00:00.000Z' },
      { account: 'x', at: '2099-11-10T12:00:00.000Z' },
    ]);
    const approved = await alice.post(`/api/v1/posts/${post.id}/approve`, {
      times: { [variantFor(post, 'x').id]: '2099-11-11T09:30:00.000Z' },
    });
    expect(approved.status).toBe(200);
    const undone = await alice.post(`/api/v1/posts/${post.id}/unapprove`, {});
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    const body = undone.body.post as PostDto;
    expect(body).toMatchObject({
      approvalState: 'awaiting_approval',
      approvalDecidedByName: null,
      approvalDecidedAt: null,
    });
    expect(variantFor(body, 'linkedin')).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: '2099-11-10T08:00:00.000Z',
    });
    // The time typed when approving stays as the plan.
    expect(variantFor(body, 'x')).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: '2099-11-11T09:30:00.000Z',
    });
    const list = (await alice.get('/api/v1/approvals')).body as ApprovalListDto;
    expect(list.items.some((item) => item.post.id === post.id)).toBe(true);
    // Held again: nothing is made ready or published.
    await run((deps) => runTick(deps), FAR_FUTURE);
    expect(variantFor(await reload(post.id), 'linkedin').status).toBe('draft');
    // And it can be approved again.
    expect((await alice.post(`/api/v1/posts/${post.id}/approve`, {})).status).toBe(200);
  });

  it('also takes back a by-hand account that is already on Ready to post', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-11-12T08:00:00.000Z' }]);
    await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    await run((deps) => runTick(deps), FAR_FUTURE);
    expect(variantFor(await reload(post.id), 'linkedin').status).toBe('ready_to_post');
    expect((await alice.post(`/api/v1/posts/${post.id}/unapprove`, {})).status).toBe(200);
    expect(variantFor(await reload(post.id), 'linkedin').status).toBe('draft');
  });

  it('is refused once an account has gone out, and changes nothing', async () => {
    const post = await heldPost([
      { account: 'linkedin', at: '2099-11-13T08:00:00.000Z' },
      { account: 'x', at: '2099-11-13T09:00:00.000Z' },
    ]);
    await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    const linkedinId = variantFor(post, 'linkedin').id;
    await withDb((db) =>
      db
        .update(schema.publicationVariants)
        .set({
          status: 'published',
          publishedAt: new Date('2099-11-13T08:00:00.000Z'),
          updatedAt: new Date('2099-11-13T08:00:00.000Z'),
        })
        .where(eq(schema.publicationVariants.id, linkedinId))
        .run(),
    );
    const refused = await alice.post(`/api/v1/posts/${post.id}/unapprove`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(
      'Part of this post has already gone out, so the approval cannot be undone.',
    );
    const after = await reload(post.id);
    expect(after.approvalState).toBe('approved');
    expect(variantFor(after, 'x').status).toBe('scheduled');
  });

  it('is refused for a post that is not approved', async () => {
    const waiting = await heldPost([{ account: 'linkedin', at: '2099-11-14T08:00:00.000Z' }]);
    expect((await alice.post(`/api/v1/posts/${waiting.id}/unapprove`, {})).status).toBe(409);
    await alice.post(`/api/v1/posts/${waiting.id}/reject`, {});
    expect((await alice.post(`/api/v1/posts/${waiting.id}/unapprove`, {})).status).toBe(409);
    expect((await reload(waiting.id)).approvalState).toBe('rejected');
  });

  it('needs the right to manage the workspace', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-11-15T08:00:00.000Z' }]);
    await alice.post(`/api/v1/posts/${post.id}/approve`, {});
    expect((await bob.post(`/api/v1/posts/${post.id}/unapprove`, {})).status).toBe(403);
    expect((await dave.post(`/api/v1/posts/${post.id}/unapprove`, {})).status).toBe(404);
    expect((await reload(post.id)).approvalState).toBe('approved');
  });
});

describe('approving many posts', () => {
  it('approves the posts that can be and reports the others', async () => {
    const good = await heldPost([{ account: 'linkedin', at: '2099-12-01T08:00:00.000Z' }]);
    const past = await heldPost([{ account: 'x', at: '2020-01-01T08:00:00.000Z' }]);
    const also = await heldPost([{ account: 'x', at: '2099-12-01T12:30:00.000Z' }]);
    const missing = crypto.randomUUID();
    const response = await alice.post('/api/v1/approvals/approve-many', {
      posts: [{ postId: good.id }, { postId: past.id }, { postId: also.id }, { postId: missing }],
    });
    expect(response.status).toBe(200);
    const results = (response.body as ApproveManyResponse).results;
    expect(results.map((result) => result.outcome)).toEqual([
      'approved',
      'refused',
      'approved',
      'refused',
    ]);
    expect(results[1]?.reasons[0]).toContain('in the past');
    expect(results[3]?.reasons[0]).toContain('not found');
    expect((await reload(good.id)).approvalState).toBe('approved');
    expect((await reload(past.id)).approvalState).toBe('awaiting_approval');
    expect((await reload(also.id)).approvalState).toBe('approved');
  });

  it('can move past times to the next free slot for the whole batch', async () => {
    const past = await heldPost([{ account: 'x', at: '2020-01-01T08:00:00.000Z' }]);
    const response = await alice.post('/api/v1/approvals/approve-many', {
      posts: [{ postId: past.id, useNextFreeSlot: true }],
    });
    expect((response.body as ApproveManyResponse).results[0]?.outcome).toBe('approved');
  });

  it('refuses a post in a workspace the user cannot manage, and one in another organisation', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-12-02T08:00:00.000Z' }]);
    for (const [client, text] of [
      [bob, 'cannot approve'],
      [dave, 'not found'],
      [carol, 'not found'],
    ] as const) {
      const response = await client.post('/api/v1/approvals/approve-many', {
        posts: [{ postId: post.id }],
      });
      expect(response.status).toBe(200);
      const result = (response.body as ApproveManyResponse).results[0];
      expect(result?.outcome).toBe('refused');
      expect(result?.reasons[0]).toContain(text);
    }
    expect((await reload(post.id)).approvalState).toBe('awaiting_approval');
  });
});

describe('who can decide', () => {
  it('lets an editor see the list but not approve, reject or reopen', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-12-03T08:00:00.000Z' }]);
    const list = (await bob.get('/api/v1/approvals')).body as ApprovalListDto;
    const item = list.items.find((entry) => entry.post.id === post.id);
    expect(item?.canManage).toBe(false);
    expect((await bob.post(`/api/v1/posts/${post.id}/approve`, {})).status).toBe(403);
    expect((await bob.post(`/api/v1/posts/${post.id}/reject`, {})).status).toBe(403);
    expect((await bob.post(`/api/v1/posts/${post.id}/reopen`, {})).status).toBe(403);
  });

  it('hides posts from people outside the workspace and the organisation', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-12-04T08:00:00.000Z' }]);
    for (const outsider of [carol, dave]) {
      const list = (await outsider.get('/api/v1/approvals')).body as ApprovalListDto;
      expect(list.items.some((entry) => entry.post.id === post.id)).toBe(false);
      expect((await outsider.post(`/api/v1/posts/${post.id}/approve`, {})).status).toBe(404);
      expect((await outsider.post(`/api/v1/posts/${post.id}/reject`, {})).status).toBe(404);
    }
    expect((await new ContentClient().get('/api/v1/approvals')).status).toBe(401);
    const summary = (await dave.get('/api/v1/publishing/summary')).body.summary;
    expect(summary.awaitingApproval).toBe(0);
  });

  it('lists posts in the order they go out: by day, then time', async () => {
    const later = await heldPost([{ account: 'linkedin', at: '2099-12-20T15:00:00.000Z' }]);
    const sooner = await heldPost([{ account: 'linkedin', at: '2099-12-20T09:00:00.000Z' }]);
    const earlierDay = await heldPost([{ account: 'linkedin', at: '2099-12-19T20:00:00.000Z' }]);
    const list = (await alice.get('/api/v1/approvals')).body as ApprovalListDto;
    const order = list.items.map((entry) => entry.post.id);
    expect(order.indexOf(earlierDay.id)).toBeLessThan(order.indexOf(sooner.id));
    expect(order.indexOf(sooner.id)).toBeLessThan(order.indexOf(later.id));
  });
});

beforeEach(() => {
  instagramProvider = createMockProvider('instagram');
});

describe('TikTok can only be scheduled 30 days ahead', () => {
  const now = new Date('2099-02-01T00:00:00.000Z');
  const approve = (postId: string, extra: Record<string, unknown> = {}) =>
    withDb((db) => approvePost(db, postId, { userId: aliceId, now, ...extra }));
  const tick = (at: Date) =>
    withDb((db) =>
      scheduleAwaitingTiktok({
        db,
        providers: new Map(),
        logger: silentLogger,
        media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
        now: () => at,
      }),
    );

  it('approves a TikTok account more than 30 days away and holds it, scheduling the rest', async () => {
    const post = await heldPost([
      { account: 'x', at: '2099-03-20T12:30:00.000Z' },
      { account: 'tiktok', at: '2099-03-20T17:00:00.000Z' },
    ]);
    const result = await approve(post.id);
    expect(result).toMatchObject({ scheduledAccounts: 1, draftAccounts: 0 });
    expect(result.waitingForTiktok).toEqual([
      {
        variantId: variantFor(post, 'tiktok').id,
        plannedAt: '2099-03-20T17:00:00.000Z',
        canScheduleFrom: '2099-02-18',
      },
    ]);
    const after = await reload(post.id);
    expect(after.approvalState).toBe('approved');
    expect(variantFor(after, 'x').status).toBe('scheduled');
    expect(variantFor(after, 'tiktok')).toMatchObject({
      status: 'draft',
      scheduledAt: null,
      plannedAt: '2099-03-20T17:00:00.000Z',
    });
  });

  it('marks a by-hand account already posted, so it never comes back, and Undo returns it', async () => {
    const post = await heldPost([
      { account: 'x', at: '2099-03-21T12:30:00.000Z' },
      { account: 'tiktok', at: '2099-03-21T17:00:00.000Z' },
    ]);
    const tiktokId = variantFor(post, 'tiktok').id;
    const result = await approve(post.id, { postedVariantIds: [tiktokId] });
    expect(result).toMatchObject({
      scheduledAccounts: 1,
      draftAccounts: 0,
      waitingForTiktok: [],
    });
    const after = await reload(post.id);
    expect(variantFor(after, 'x').status).toBe('scheduled');
    expect(variantFor(after, 'tiktok')).toMatchObject({
      status: 'published',
      // The day it goes out, not the day it was approved.
      publishedAt: '2099-03-21T17:00:00.000Z',
    });
    await tick(new Date('2099-03-21T17:00:00.000Z'));
    await run((deps) => runTick(deps), FAR_FUTURE);
    expect(variantFor(await reload(post.id), 'tiktok').status).toBe('published');
    await withDb((db) => unapprovePost(db, post.id));
    const undone = await reload(post.id);
    expect(undone.approvalState).toBe('awaiting_approval');
    expect(variantFor(undone, 'tiktok')).toMatchObject({
      status: 'draft',
      publishedAt: null,
      scheduledAt: null,
      plannedAt: '2099-03-21T17:00:00.000Z',
    });
  });

  it('approves a post whose only account is already posted, with no time and through the API', async () => {
    const post = await heldPost([{ account: 'tiktok' }]);
    const postedVariantIds = [variantFor(post, 'tiktok').id];
    const response = await alice.post('/api/v1/approvals/approve-many', {
      posts: [{ postId: post.id, variantIds: [], postedVariantIds }],
    });
    expect(response.body.results).toMatchObject([{ outcome: 'approved', scheduledAccounts: 0 }]);
    const after = await reload(post.id);
    expect(after.approvalState).toBe('approved');
    expect(variantFor(after, 'tiktok').status).toBe('published');
  });

  it('keeps the time typed for an account already posted, and uses now for one in the past', async () => {
    const typed = await heldPost([{ account: 'tiktok', at: '2099-03-23T17:00:00.000Z' }]);
    const typedId = variantFor(typed, 'tiktok').id;
    await approve(typed.id, {
      postedVariantIds: [typedId],
      times: { [typedId]: '2099-02-10T18:30:00.000Z' },
    });
    expect(variantFor(await reload(typed.id), 'tiktok')).toMatchObject({
      status: 'published',
      publishedAt: '2099-02-10T18:30:00.000Z',
    });
    const past = await heldPost([{ account: 'tiktok', at: '2099-01-20T17:00:00.000Z' }]);
    await approve(past.id, { postedVariantIds: [variantFor(past, 'tiktok').id] });
    expect(variantFor(await reload(past.id), 'tiktok').publishedAt).toBe(now.toISOString());
  });

  it('refuses to mark an account the app posts to as already posted, and changes nothing', async () => {
    const post = await heldPost([
      { account: 'x', at: '2099-03-22T12:30:00.000Z' },
      { account: 'instagram', at: '2099-03-22T12:30:00.000Z' },
    ]);
    const response = await alice.post(`/api/v1/posts/${post.id}/approve`, {
      postedVariantIds: [variantFor(post, 'instagram').id],
    });
    expect(response.status).toBe(400);
    expect((await reload(post.id)).approvalState).toBe('awaiting_approval');
  });

  it('schedules the held TikTok account once its time is inside the window, and not before', async () => {
    const post = await heldPost([{ account: 'tiktok', at: '2099-03-20T17:00:00.000Z' }]);
    // Approving with only TikTok ticked and far ahead still works.
    expect(await approve(post.id)).toMatchObject({ scheduledAccounts: 0 });
    await tick(new Date('2099-02-17T00:00:00.000Z'));
    expect(variantFor(await reload(post.id), 'tiktok').status).toBe('draft');
    expect(await tick(new Date('2099-02-18T17:00:00.000Z'))).toBeGreaterThanOrEqual(1);
    expect(variantFor(await reload(post.id), 'tiktok')).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-03-20T17:00:00.000Z',
    });
    // Nothing is scheduled twice.
    expect(await tick(new Date('2099-02-19T00:00:00.000Z'))).toBe(0);
  });

  it('wakes the scheduler when the window opens', async () => {
    const post = await heldPost([{ account: 'tiktok', at: '2099-04-20T17:00:00.000Z' }]);
    await approve(post.id);
    const wake = await withDb((db) => nextWakeTime(db));
    expect(wake?.getTime()).toBeLessThanOrEqual(Date.parse('2099-03-21T17:00:00.000Z'));
  });

  it('does not schedule a held account after the approval is undone', async () => {
    const post = await heldPost([{ account: 'tiktok', at: '2099-05-20T17:00:00.000Z' }]);
    await approve(post.id);
    await withDb((db) => unapprovePost(db, post.id));
    await tick(new Date('2099-05-19T00:00:00.000Z'));
    expect(variantFor(await reload(post.id), 'tiktok').status).toBe('draft');
  });

  it('schedules a TikTok account that is inside the window straight away, 30 days exactly included', async () => {
    const post = await heldPost([
      { account: 'tiktok', at: '2099-03-03T00:00:00.000Z' },
      { account: 'x', at: '2099-02-10T12:30:00.000Z' },
    ]);
    const result = await approve(post.id);
    expect(result).toMatchObject({ scheduledAccounts: 2, waitingForTiktok: [] });
    expect(variantFor(await reload(post.id), 'tiktok').status).toBe('scheduled');
  });

  it('puts a TikTok account with no time in the next free slot inside the window', async () => {
    const post = await heldPost([{ account: 'tiktok' }]);
    const result = await approve(post.id);
    expect(result).toMatchObject({ scheduledAccounts: 1, waitingForTiktok: [] });
    const at = variantFor(await reload(post.id), 'tiktok').scheduledAt ?? '';
    expect(Date.parse(at)).toBeGreaterThan(now.getTime());
    expect(Date.parse(at)).toBeLessThanOrEqual(now.getTime() + 30 * 86_400_000);
  });

  it('does not limit a TikTok account the app posts to itself (a video, through Postiz)', async () => {
    const accountId = await withDb(
      (db) =>
        db
          .insert(schema.socialAccounts)
          .values({
            workspaceId: ids.ws,
            brandId: ids.brand,
            platform: 'tiktok',
            handle: 'appr_tt_postiz',
            postizIntegrationId: `appr-channel-${crypto.randomUUID()}`,
            postizChannelName: 'Channel',
            connectionStatus: 'connected',
          })
          .returning({ id: schema.socialAccounts.id })
          .get().id,
    );
    const video = await storeVideo(ids.ws, { bytes: new Uint8Array(300_000).fill(5) });
    const created = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      brandId: ids.brand,
      title: 'Automated TikTok',
      videoAssetId: video.id,
      holdForApproval: true,
      variants: [
        {
          socialAccountId: accountId,
          caption: 'A caption',
          scheduledAt: '2099-06-20T17:00:00.000Z',
        },
      ],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const post = created.body.post as PostDto;
    const result = await approve(post.id);
    expect(result).toMatchObject({ scheduledAccounts: 1, waitingForTiktok: [] });
    expect((await reload(post.id)).variants[0]).toMatchObject({
      status: 'scheduled',
      scheduledAt: '2099-06-20T17:00:00.000Z',
    });
  });

  it('does not hold back other platforms planned just as far ahead', async () => {
    const post = await heldPost([{ account: 'linkedin', at: '2099-06-02T08:30:00.000Z' }]);
    expect(await approve(post.id)).toMatchObject({ scheduledAccounts: 1, waitingForTiktok: [] });
  });
});
