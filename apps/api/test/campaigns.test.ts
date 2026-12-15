import { beforeAll, describe, expect, it } from 'vitest';
import type { CampaignDetailDto, CampaignDto, PostDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { findCampaign, getCampaignDto, listCampaigns } from '../src/campaigns/service.js';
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
 * Campaigns and the details a post carries from the planning sheet.
 *
 *   Org A: alice (owner), bob (editor in A1, cannot manage), carol (member, no workspace)
 *          workspace A1 with brands "one" and "two"; workspace A2 with brand "three"
 *   Org B: dave (owner); workspace B1 with brand "four"
 */
const ids = { orgA: '', a1: '', a2: '', b1: '', one: '', two: '', three: '', four: '' };
let alice: ContentClient;
let bob: ContentClient;
let carol: ContentClient;
let dave: ContentClient;
let oneAccount = '';

/** Every campaign has a period, so a body without dates is only for the tests that need none. */
const campaignBody = (brandId: string, name: string, extra: Record<string, unknown> = {}) => ({
  brandId,
  name,
  startDate: '2099-03-01',
  endDate: '2099-03-31',
  ...extra,
});

async function createCampaign(
  client: ContentClient,
  workspaceId: string,
  brandId: string,
  name: string,
  extra: Record<string, unknown> = {},
): Promise<CampaignDto> {
  const response = await client.post(
    `/api/v1/workspaces/${workspaceId}/campaigns`,
    campaignBody(brandId, name, extra),
  );
  expect(response.status).toBe(201);
  return response.body.campaign as CampaignDto;
}

const postBody = (brandId: string, extra: Record<string, unknown> = {}) => ({
  brandId,
  title: 'A post',
  mediaAssetId: null,
  variants: [],
  ...extra,
});

async function createPost(
  client: ContentClient,
  workspaceId: string,
  brandId: string,
  extra: Record<string, unknown> = {},
): Promise<PostDto> {
  const response = await client.post(
    `/api/v1/workspaces/${workspaceId}/posts`,
    postBody(brandId, extra),
  );
  expect(response.status).toBe(201);
  return response.body.post as PostDto;
}

beforeAll(async () => {
  ids.orgA = await createOrganisation('Camp org a');
  const orgB = await createOrganisation('Camp org b');
  const aliceUser = await createUser('camp_alice', { organisationId: ids.orgA, role: 'owner' });
  const bobUser = await createUser('camp_bob', { organisationId: ids.orgA, role: 'member' });
  const carolUser = await createUser('camp_carol', { organisationId: ids.orgA, role: 'member' });
  const daveUser = await createUser('camp_dave', { organisationId: orgB, role: 'owner' });
  ids.a1 = await createWorkspace(ids.orgA, 'camp a1');
  ids.a2 = await createWorkspace(ids.orgA, 'camp a2');
  ids.b1 = await createWorkspace(orgB, 'camp b1');
  ids.one = await createBrand(ids.a1, 'Camp one');
  ids.two = await createBrand(ids.a1, 'Camp two');
  ids.three = await createBrand(ids.a2, 'Camp three');
  ids.four = await createBrand(ids.b1, 'Camp four');
  await addWorkspaceMember(ids.a1, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  carol = new ContentClient().as(carolUser.id);
  dave = new ContentClient().as(daveUser.id);
  const account = await alice.post(`/api/v1/brands/${ids.one}/accounts`, {
    platform: 'instagram',
    handle: 'camp_one_ig',
  });
  oneAccount = account.body.account.id as string;
});

describe('campaigns', () => {
  it('creates a campaign with defaults and lists it', async () => {
    const campaign = await createCampaign(alice, ids.a1, ids.one, 'Spring launch');
    expect(campaign).toMatchObject({
      name: 'Spring launch',
      brandId: ids.one,
      brandName: 'Camp one',
      status: 'planned',
      statusSource: 'dates',
      paused: false,
      startDate: '2099-03-01',
      endDate: '2099-03-31',
      pacing: 'even',
      stage: null,
      type: '',
      goal: '',
      counts: { total: 0, awaitingApproval: 0, scheduled: 0, published: 0 },
    });
    const list = await alice.get(`/api/v1/workspaces/${ids.a1}/campaigns`);
    expect(list.status).toBe(200);
    expect((list.body.campaigns as CampaignDto[]).map((item) => item.name)).toContain(
      'Spring launch',
    );
  });

  it('stores every field', async () => {
    const campaign = await createCampaign(alice, ids.a1, ids.one, 'Full campaign', {
      stage: 'consideration',
      type: 'Direct ask',
      status: 'active',
      pacing: 'phases',
      goal: 'Get sign-ups',
      audience: 'Small teams',
      callToAction: 'Join the waiting list',
      watchFor: 'Replies and saves',
    });
    // The status follows the dates, which are in 2099, so the campaign has not started.
    expect(campaign).toMatchObject({
      stage: 'consideration',
      type: 'Direct ask',
      status: 'planned',
      pacing: 'phases',
      goal: 'Get sign-ups',
      audience: 'Small teams',
      callToAction: 'Join the waiting list',
      watchFor: 'Replies and saves',
    });
  });

  it('keeps names unique within a brand, ignoring case, but not across brands', async () => {
    await createCampaign(alice, ids.a1, ids.one, 'Unique name');
    const same = await alice.post(
      `/api/v1/workspaces/${ids.a1}/campaigns`,
      campaignBody(ids.one, '  UNIQUE NAME '),
    );
    expect(same.status).toBe(409);
    const otherBrand = await alice.post(
      `/api/v1/workspaces/${ids.a1}/campaigns`,
      campaignBody(ids.two, 'Unique name'),
    );
    expect(otherBrand.status).toBe(201);
  });

  it('refuses a name that is empty, a status it does not know and a brand from elsewhere', async () => {
    const empty = await alice.post(
      `/api/v1/workspaces/${ids.a1}/campaigns`,
      campaignBody(ids.one, '   '),
    );
    expect(empty.status).toBe(400);
    const status = await alice.post(
      `/api/v1/workspaces/${ids.a1}/campaigns`,
      campaignBody(ids.one, 'Odd status', { status: 'cancelled' }),
    );
    expect(status.status).toBe(400);
    const elsewhere = await alice.post(
      `/api/v1/workspaces/${ids.a1}/campaigns`,
      campaignBody(ids.three, 'Wrong workspace'),
    );
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.error.fields[0].path).toBe('brandId');
  });

  it('updates a campaign, and refuses a name another campaign of the brand has', async () => {
    const first = await createCampaign(alice, ids.a1, ids.one, 'Update me');
    const second = await createCampaign(alice, ids.a1, ids.one, 'Other one');
    const changed = await alice.patch(`/api/v1/campaigns/${first.id}`, {
      status: 'paused',
      goal: 'New goal',
    });
    expect(changed.status).toBe(200);
    expect(changed.body.campaign).toMatchObject({ status: 'paused', goal: 'New goal' });
    const clash = await alice.patch(`/api/v1/campaigns/${second.id}`, { name: 'update ME' });
    expect(clash.status).toBe(409);
    const nothing = await alice.patch(`/api/v1/campaigns/${first.id}`, {});
    expect(nothing.status).toBe(400);
  });

  describe('who can do what', () => {
    it('lets an editor see campaigns but not change them', async () => {
      const campaign = await createCampaign(alice, ids.a1, ids.one, 'Editor sees');
      expect((await bob.get(`/api/v1/workspaces/${ids.a1}/campaigns`)).status).toBe(200);
      expect((await bob.get(`/api/v1/campaigns/${campaign.id}`)).status).toBe(200);
      expect(
        (await bob.post(`/api/v1/workspaces/${ids.a1}/campaigns`, campaignBody(ids.one, 'No')))
          .status,
      ).toBe(403);
      expect((await bob.patch(`/api/v1/campaigns/${campaign.id}`, { goal: 'x' })).status).toBe(403);
      expect(
        (await bob.post(`/api/v1/campaigns/${campaign.id}/delete`, { confirmName: campaign.name }))
          .status,
      ).toBe(403);
      expect((await bob.post(`/api/v1/campaigns/${campaign.id}/delete-keep-posts`)).status).toBe(
        403,
      );
    });

    it('hides a workspace from a member who is not in it, and from another organisation', async () => {
      const campaign = await createCampaign(alice, ids.a1, ids.one, 'Hidden');
      for (const outsider of [carol, dave]) {
        expect((await outsider.get(`/api/v1/workspaces/${ids.a1}/campaigns`)).status).toBe(404);
        expect((await outsider.get(`/api/v1/campaigns/${campaign.id}`)).status).toBe(404);
        expect(
          (await outsider.patch(`/api/v1/campaigns/${campaign.id}`, { goal: 'x' })).status,
        ).toBe(404);
        expect(
          (
            await outsider.post(`/api/v1/campaigns/${campaign.id}/delete`, {
              confirmName: campaign.name,
            })
          ).status,
        ).toBe(404);
      }
      expect(
        (await dave.post(`/api/v1/workspaces/${ids.a1}/campaigns`, campaignBody(ids.one, 'No')))
          .status,
      ).toBe(404);
    });

    it('answers 401 without a session', async () => {
      const anonymous = new ContentClient();
      expect((await anonymous.get(`/api/v1/workspaces/${ids.a1}/campaigns`)).status).toBe(401);
    });
  });

  describe('posts in a campaign', () => {
    it('puts a post in a campaign of its own brand and counts it', async () => {
      const campaign = await createCampaign(alice, ids.a1, ids.one, 'Counting');
      const post = await createPost(alice, ids.a1, ids.one, { campaignId: campaign.id });
      expect(post.campaignId).toBe(campaign.id);
      expect(post.campaignName).toBe('Counting');
      const detail = (await alice.get(`/api/v1/campaigns/${campaign.id}`)).body
        .campaign as CampaignDetailDto;
      expect(detail.counts.total).toBe(1);
      expect(detail.posts.map((item) => item.id)).toEqual([post.id]);
    });

    it('refuses a campaign of another brand or workspace', async () => {
      const otherBrand = await createCampaign(alice, ids.a1, ids.two, 'Other brand');
      const refused = await alice.post(
        `/api/v1/workspaces/${ids.a1}/posts`,
        postBody(ids.one, { campaignId: otherBrand.id }),
      );
      expect(refused.status).toBe(400);
      expect(refused.body.error.fields[0].path).toBe('campaignId');
      const elsewhere = await createCampaign(alice, ids.a2, ids.three, 'Elsewhere');
      const refusedToo = await alice.post(
        `/api/v1/workspaces/${ids.a1}/posts`,
        postBody(ids.one, { campaignId: elsewhere.id }),
      );
      expect(refusedToo.status).toBe(400);
    });

    it('keeps the campaign when a save leaves it out, and clears it with null', async () => {
      const campaign = await createCampaign(alice, ids.a1, ids.one, 'Keep or clear');
      const post = await createPost(alice, ids.a1, ids.one, { campaignId: campaign.id });
      const kept = await alice.put(`/api/v1/posts/${post.id}`, postBody(ids.one));
      expect(kept.body.post.campaignId).toBe(campaign.id);
      const cleared = await alice.put(
        `/api/v1/posts/${post.id}`,
        postBody(ids.one, { campaignId: null }),
      );
      expect(cleared.body.post.campaignId).toBeNull();
    });

    it('lists the posts of a campaign in schedule order, those with no time last', async () => {
      const campaign = await createCampaign(alice, ids.a1, ids.one, 'Ordered');
      const make = (title: string, at: string | null) =>
        createPost(alice, ids.a1, ids.one, {
          title,
          campaignId: campaign.id,
          variants: [{ socialAccountId: oneAccount, caption: 'x', scheduledAt: at }],
          mediaAssetId: null,
        });
      // Instagram needs an image to be scheduled, so these are held as drafts with planned times.
      const later = await createPost(alice, ids.a1, ids.one, {
        title: 'Later',
        campaignId: campaign.id,
        holdForApproval: true,
        variants: [
          { socialAccountId: oneAccount, caption: 'x', scheduledAt: '2099-02-01T09:00:00.000Z' },
        ],
      });
      const sooner = await createPost(alice, ids.a1, ids.one, {
        title: 'Sooner',
        campaignId: campaign.id,
        holdForApproval: true,
        variants: [
          { socialAccountId: oneAccount, caption: 'x', scheduledAt: '2099-01-01T09:00:00.000Z' },
        ],
      });
      const none = await make('No time', null);
      const detail = (await alice.get(`/api/v1/campaigns/${campaign.id}`)).body
        .campaign as CampaignDetailDto;
      expect(detail.posts.map((item) => item.id)).toEqual([sooner.id, later.id, none.id]);
    });
  });
});

describe('post details', () => {
  it('stores code, pillar, format, notes, link and a planned slot, and returns them', async () => {
    const post = await createPost(alice, ids.a1, ids.one, {
      postCode: 'ISQ-V00',
      pillar: 'Education',
      format: 'carousel',
      checkNotes: 'Check the figures against the report.',
      link: 'https://example.com/report',
      plannedWeek: 3,
      plannedWeekday: 2,
    });
    expect(post).toMatchObject({
      postCode: 'ISQ-V00',
      pillar: 'Education',
      format: 'carousel',
      effectiveFormat: 'carousel',
      checkNotes: 'Check the figures against the report.',
      link: 'https://example.com/report',
      plannedWeek: 3,
      plannedWeekday: 2,
      plannedDate: null,
      approvalState: 'not_needed',
    });
  });

  it('defaults the format to text without an image and card with one', async () => {
    const text = await createPost(alice, ids.a1, ids.one);
    expect(text.format).toBeNull();
    expect(text.effectiveFormat).toBe('text');
    const upload = await alice.request('POST', `/api/v1/workspaces/${ids.a1}/media`, {
      headers: { 'Content-Type': 'image/jpeg', 'X-Filename': 'a.jpg' },
      raw: new Uint8Array([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x04, 0x38,
        0x04, 0x38, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
      ]),
    });
    expect(upload.status).toBe(201);
    const card = await createPost(alice, ids.a1, ids.one, {
      mediaAssetId: upload.body.media.id as string,
    });
    expect(card.effectiveFormat).toBe('card');
    const explicit = await createPost(alice, ids.a1, ids.one, {
      mediaAssetId: upload.body.media.id as string,
      format: 'text',
    });
    expect(explicit.effectiveFormat).toBe('text');
  });

  it('keeps post codes unique across the organisation, ignoring case, and by brand-free scope', async () => {
    await createPost(alice, ids.a1, ids.one, { postCode: 'UNI-001' });
    const sameBrand = await alice.post(
      `/api/v1/workspaces/${ids.a1}/posts`,
      postBody(ids.one, { postCode: 'uni-001' }),
    );
    expect(sameBrand.status).toBe(400);
    expect(sameBrand.body.error.fields[0].path).toBe('postCode');
    const otherWorkspace = await alice.post(
      `/api/v1/workspaces/${ids.a2}/posts`,
      postBody(ids.three, { postCode: 'UNI-001' }),
    );
    expect(otherWorkspace.status).toBe(400);
    // Another organisation has its own codes.
    const otherOrganisation = await dave.post(
      `/api/v1/workspaces/${ids.b1}/posts`,
      postBody(ids.four, { postCode: 'UNI-001' }),
    );
    expect(otherOrganisation.status).toBe(201);
  });

  it('lets a post keep its own code when saved again, and release it with null', async () => {
    const post = await createPost(alice, ids.a1, ids.one, { postCode: 'KEEP-1' });
    const again = await alice.put(
      `/api/v1/posts/${post.id}`,
      postBody(ids.one, { postCode: 'keep-1' }),
    );
    expect(again.status).toBe(200);
    expect(again.body.post.postCode).toBe('keep-1');
    const released = await alice.put(
      `/api/v1/posts/${post.id}`,
      postBody(ids.one, { postCode: null }),
    );
    expect(released.body.post.postCode).toBeNull();
    const reused = await alice.post(
      `/api/v1/workspaces/${ids.a1}/posts`,
      postBody(ids.one, { postCode: 'KEEP-1' }),
    );
    expect(reused.status).toBe(201);
  });

  it('checks the shape of the details', async () => {
    const bad = async (extra: Record<string, unknown>, path: string) => {
      const response = await alice.post(
        `/api/v1/workspaces/${ids.a1}/posts`,
        postBody(ids.one, extra),
      );
      expect(response.status, JSON.stringify(extra)).toBe(400);
      expect(response.body.error.fields.map((field: { path: string }) => field.path)).toContain(
        path,
      );
    };
    await bad({ postCode: '-bad' }, 'postCode');
    await bad({ postCode: 'has space' }, 'postCode');
    await bad({ format: 'reel' }, 'format');
    await bad({ link: 'http://example.com' }, 'link');
    await bad({ link: 'not a link' }, 'link');
    await bad({ plannedWeek: 3 }, 'plannedWeekday');
    await bad({ plannedWeekday: 8, plannedWeek: 1 }, 'plannedWeekday');
    await bad({ plannedWeek: 1, plannedWeekday: 1, plannedDate: '2026-12-25' }, 'plannedDate');
    await bad({ plannedDate: '2026-02-30' }, 'plannedDate');
  });

  it('plans with a week and weekday or a fixed date, and one replaces the other', async () => {
    const post = await createPost(alice, ids.a1, ids.one, { plannedWeek: 2, plannedWeekday: 4 });
    const dated = await alice.put(
      `/api/v1/posts/${post.id}`,
      postBody(ids.one, { plannedDate: '2026-12-25' }),
    );
    expect(dated.body.post).toMatchObject({
      plannedDate: '2026-12-25',
      plannedWeek: null,
      plannedWeekday: null,
      plannedOn: '2026-12-25',
    });
    const weekly = await alice.put(
      `/api/v1/posts/${post.id}`,
      postBody(ids.one, { plannedWeek: 1, plannedWeekday: 1 }),
    );
    expect(weekly.body.post).toMatchObject({
      plannedDate: null,
      plannedWeek: 1,
      plannedWeekday: 1,
    });
  });

  it('works out the planned date from the schedule settings once week 1 is set', async () => {
    const post = await createPost(alice, ids.a1, ids.one, { plannedWeek: 2, plannedWeekday: 3 });
    expect(post.plannedOn).toBeNull();
    const saved = await alice.put(`/api/v1/workspaces/${ids.a1}/schedule-settings`, {
      week1Start: '2027-01-04',
      breakStart: null,
      breakWeeks: 0,
      times: testTimes,
    });
    expect(saved.status).toBe(200);
    const read = await alice.get(`/api/v1/posts/${post.id}`);
    expect(read.body.post.plannedOn).toBe('2027-01-13');
  });

  it('keeps the existing details when a save leaves them out', async () => {
    const post = await createPost(alice, ids.a1, ids.one, {
      postCode: 'LEAVE-1',
      pillar: 'Proof',
      checkNotes: 'Notes',
      format: 'video',
    });
    const resaved = await alice.put(`/api/v1/posts/${post.id}`, postBody(ids.one, { title: 'x' }));
    expect(resaved.body.post).toMatchObject({
      postCode: 'LEAVE-1',
      pillar: 'Proof',
      checkNotes: 'Notes',
      format: 'video',
    });
  });

  it('shows the code, campaign and format on the calendar and in the ready list', async () => {
    const campaign = await createCampaign(alice, ids.a1, ids.one, 'Calendar camp');
    const post = await createPost(alice, ids.a1, ids.one, {
      postCode: 'CAL-1',
      campaignId: campaign.id,
      format: 'carousel',
      variants: [
        { socialAccountId: oneAccount, caption: 'c', scheduledAt: '2099-03-01T10:00:00.000Z' },
      ],
    });
    expect(post.variants[0]?.status).toBe('scheduled');
    const calendar = await alice.get(
      `/api/v1/calendar?from=2099-03-01T00:00:00.000Z&to=2099-03-02T00:00:00.000Z&workspaceId=${ids.a1}`,
    );
    const entry = (calendar.body.entries as Array<Record<string, unknown>>).find(
      (item) => item['postId'] === post.id,
    );
    expect(entry).toMatchObject({
      postCode: 'CAL-1',
      campaignName: 'Calendar camp',
      format: 'carousel',
      approvalState: 'not_needed',
    });
  });
});

describe('campaign periods', () => {
  const createRaw = (extra: Record<string, unknown>) =>
    alice.post(`/api/v1/workspaces/${ids.a1}/campaigns`, { brandId: ids.one, ...extra });
  const fieldsOf = (response: {
    body: { error: { fields: Array<{ path: string; message: string }> } };
  }) => response.body.error.fields;

  /** A campaign with no dates, as one made before periods existed. */
  async function undatedCampaign(name: string, status: 'planned' | 'active' | 'finished') {
    return withDb(
      (db) =>
        db
          .insert(schema.campaigns)
          .values({ workspaceId: ids.a1, brandId: ids.one, name, status })
          .returning({ id: schema.campaigns.id })
          .get().id,
    );
  }

  it('needs both dates to create a campaign, in order, and at most 731 days', async () => {
    const none = await createRaw({ name: 'No dates' });
    expect(none.status).toBe(400);
    expect(fieldsOf(none)).toEqual(
      expect.arrayContaining([
        { path: 'startDate', message: 'Enter a start date.' },
        { path: 'endDate', message: 'Enter an end date.' },
      ]),
    );
    const backwards = await createRaw({
      name: 'Backwards',
      startDate: '2099-03-02',
      endDate: '2099-03-01',
    });
    expect(fieldsOf(backwards)).toEqual([
      { path: 'endDate', message: 'The end date must be on or after the start date.' },
    ]);
    const oneDay = await createRaw({
      name: 'One day',
      startDate: '2099-03-02',
      endDate: '2099-03-02',
    });
    expect(oneDay.status).toBe(201);
    // 731 days counting both ends: 2099-01-01 to 2100-12-31 is 365 + 365 = 730 days; add one.
    const longest = await createRaw({
      name: 'Longest',
      startDate: '2099-01-01',
      endDate: '2101-01-01',
    });
    expect(longest.status).toBe(201);
    const tooLong = await createRaw({
      name: 'Too long',
      startDate: '2099-01-01',
      endDate: '2101-01-02',
    });
    expect(fieldsOf(tooLong)).toEqual([
      { path: 'endDate', message: 'A campaign can be at most 731 days long.' },
    ]);
    const badPacing = await createRaw({
      name: 'Bad pacing',
      pacing: 'fast',
      startDate: '2099-03-01',
      endDate: '2099-03-02',
    });
    expect(badPacing.status).toBe(400);
  });

  it('stores the pacing and refuses planned or finished for a campaign with dates', async () => {
    const phases = await createRaw({
      name: 'Phases',
      pacing: 'phases',
      startDate: '2099-03-01',
      endDate: '2099-03-31',
    });
    expect(phases.body.campaign.pacing).toBe('phases');
    const refused = await createRaw({
      name: 'Finished at once',
      status: 'finished',
      startDate: '2099-03-01',
      endDate: '2099-03-31',
    });
    expect(refused.status).toBe(400);
    expect(fieldsOf(refused)).toEqual([
      {
        path: 'status',
        message:
          'A campaign with dates is planned, active or finished according to its dates. Change the dates instead.',
      },
    ]);
  });

  it('follows the dates in the workspace time zone, and shows paused until the end', async () => {
    const created = await createCampaign(alice, ids.a1, ids.one, 'Follows dates', {
      startDate: '2099-03-01',
      endDate: '2099-03-31',
    });
    const statusAt = (now: string) =>
      withDb((db) => {
        const campaign = findCampaign(db, created.id);
        if (campaign === undefined) throw new Error('No campaign');
        const dto = getCampaignDto(db, campaign, new Date(now));
        return { status: dto.status, source: dto.statusSource, paused: dto.paused };
      });
    // London is on GMT until Sunday 29 March 2099, then on BST (UTC+1).
    expect(await statusAt('2099-02-28T23:30:00.000Z')).toEqual({
      status: 'planned',
      source: 'dates',
      paused: false,
    });
    expect((await statusAt('2099-03-01T00:00:00.000Z')).status).toBe('active');
    expect((await statusAt('2099-03-31T22:30:00.000Z')).status).toBe('active');
    // 23:30 UTC on 31 March is 00:30 on 1 April in London, after the end date.
    expect((await statusAt('2099-03-31T23:30:00.000Z')).status).toBe('finished');
    expect((await statusAt('2100-01-01T00:00:00.000Z')).status).toBe('finished');

    const paused = await alice.patch(`/api/v1/campaigns/${created.id}`, { status: 'paused' });
    expect(paused.status).toBe(200);
    expect(await statusAt('2099-02-01T00:00:00.000Z')).toEqual({
      status: 'paused',
      source: 'dates',
      paused: true,
    });
    expect((await statusAt('2099-03-15T00:00:00.000Z')).status).toBe('paused');
    expect((await statusAt('2099-04-02T00:00:00.000Z')).status).toBe('finished');
    const resumed = await alice.patch(`/api/v1/campaigns/${created.id}`, { status: 'active' });
    expect(resumed.body.campaign.paused).toBe(false);
    expect((await statusAt('2099-03-15T00:00:00.000Z')).status).toBe('active');

    const listed = await withDb((db) =>
      listCampaigns(db, ids.a1, ids.one, new Date('2099-03-15T00:00:00.000Z')),
    );
    expect(listed.find((item) => item.id === created.id)?.status).toBe('active');
  });

  it('keeps the stored status for a campaign without dates', async () => {
    const id = await undatedCampaign('Old campaign', 'active');
    const detail = (await alice.get(`/api/v1/campaigns/${id}`)).body.campaign as CampaignDetailDto;
    expect(detail).toMatchObject({
      status: 'active',
      statusSource: 'manual',
      paused: false,
      startDate: null,
      endDate: null,
      pacing: 'even',
    });
    // Other fields can still be changed, and any status can be set while it has no dates.
    const changed = await alice.patch(`/api/v1/campaigns/${id}`, {
      goal: 'Still works',
      status: 'finished',
    });
    expect(changed.body.campaign).toMatchObject({
      goal: 'Still works',
      status: 'finished',
      statusSource: 'manual',
    });
  });

  it('sets dates on a campaign without them, only both together', async () => {
    const id = await undatedCampaign('Gets dates', 'planned');
    const one = await alice.patch(`/api/v1/campaigns/${id}`, { startDate: '2099-05-01' });
    expect(one.status).toBe(400);
    expect(fieldsOf(one)).toEqual([{ path: 'endDate', message: 'Enter an end date.' }]);
    const other = await alice.patch(`/api/v1/campaigns/${id}`, { endDate: '2099-05-31' });
    expect(fieldsOf(other)).toEqual([{ path: 'startDate', message: 'Enter a start date.' }]);
    const finished = await alice.patch(`/api/v1/campaigns/${id}`, {
      startDate: '2099-05-01',
      endDate: '2099-05-31',
      status: 'finished',
    });
    expect(finished.status).toBe(400);
    const both = await alice.patch(`/api/v1/campaigns/${id}`, {
      startDate: '2099-05-01',
      endDate: '2099-05-31',
      pacing: 'front_loaded',
    });
    expect(both.body.campaign).toMatchObject({
      startDate: '2099-05-01',
      endDate: '2099-05-31',
      pacing: 'front_loaded',
      status: 'planned',
      statusSource: 'dates',
    });
  });

  it('changes one date against the other stored one, and never clears them', async () => {
    const campaign = await createCampaign(alice, ids.a1, ids.one, 'Changing dates', {
      startDate: '2099-06-10',
      endDate: '2099-06-20',
    });
    const moved = await alice.patch(`/api/v1/campaigns/${campaign.id}`, { endDate: '2099-07-01' });
    expect(moved.body.campaign).toMatchObject({ startDate: '2099-06-10', endDate: '2099-07-01' });
    const before = await alice.patch(`/api/v1/campaigns/${campaign.id}`, { endDate: '2099-06-09' });
    expect(before.status).toBe(400);
    expect(fieldsOf(before)).toEqual([
      { path: 'endDate', message: 'The end date must be on or after the start date.' },
    ]);
    const tooLong = await alice.patch(`/api/v1/campaigns/${campaign.id}`, {
      startDate: '2097-01-01',
    });
    expect(fieldsOf(tooLong)).toEqual([
      { path: 'endDate', message: 'A campaign can be at most 731 days long.' },
    ]);
    for (const body of [
      { startDate: null },
      { endDate: null },
      { startDate: null, endDate: null },
    ]) {
      const cleared = await alice.patch(`/api/v1/campaigns/${campaign.id}`, body);
      expect(cleared.status, JSON.stringify(body)).toBe(400);
      expect(fieldsOf(cleared).length).toBeGreaterThan(0);
    }
    const after = (await alice.get(`/api/v1/campaigns/${campaign.id}`)).body
      .campaign as CampaignDto;
    expect(after).toMatchObject({ startDate: '2099-06-10', endDate: '2099-07-01' });
  });

  it('allows only paused and active for a campaign with dates', async () => {
    const campaign = await createCampaign(alice, ids.a1, ids.one, 'Status rules');
    for (const status of ['planned', 'finished']) {
      const refused = await alice.patch(`/api/v1/campaigns/${campaign.id}`, { status });
      expect(refused.status, status).toBe(400);
      expect(fieldsOf(refused)[0]).toEqual({
        path: 'status',
        message:
          'A campaign with dates is planned, active or finished according to its dates. Change the dates instead.',
      });
    }
    expect(
      (await alice.patch(`/api/v1/campaigns/${campaign.id}`, { status: 'paused' })).status,
    ).toBe(200);
    expect(
      (await alice.patch(`/api/v1/campaigns/${campaign.id}`, { status: 'active' })).status,
    ).toBe(200);
  });
});

describe('a period from the posts', () => {
  // Today is 15 December 2026 in London for every check here.
  const now = new Date('2026-12-15T12:00:00.000Z');

  /** A campaign with no dates of its own, as the sheet import makes them. */
  async function undated(name: string, status: 'planned' | 'paused' = 'planned') {
    return withDb(
      (db) =>
        db
          .insert(schema.campaigns)
          .values({ workspaceId: ids.a1, brandId: ids.one, name, status })
          .returning({ id: schema.campaigns.id })
          .get().id,
    );
  }

  interface Account {
    readonly status: 'draft' | 'scheduled' | 'published' | 'cancelled';
    readonly at?: string;
    readonly handledOutside?: boolean;
  }

  /** A post in the campaign with one account per entry, written straight to the database. */
  async function addPost(
    campaignId: string,
    accounts: readonly Account[],
    post: { approvalState?: 'awaiting_approval' | 'rejected'; plannedDate?: string } = {},
  ) {
    await withDb((db) => {
      const row = db
        .insert(schema.posts)
        .values({
          workspaceId: ids.a1,
          organisationId: ids.orgA,
          brandId: ids.one,
          campaignId,
          title: 'From the sheet',
          approvalState: post.approvalState ?? 'not_needed',
          plannedDate: post.plannedDate ?? null,
        })
        .returning({ id: schema.posts.id })
        .get();
      for (const account of accounts) {
        const at = account.at === undefined ? null : new Date(account.at);
        db.insert(schema.publicationVariants)
          .values({
            workspaceId: ids.a1,
            postId: row.id,
            socialAccountId: oneAccount,
            status: account.status,
            handledOutside: account.handledOutside ?? false,
            publishedAt: account.status === 'published' ? at : null,
            scheduledAt: account.status === 'scheduled' ? at : null,
            plannedAt: account.status === 'draft' ? at : null,
          })
          .run();
      }
    });
  }

  const dtoOf = (campaignId: string) =>
    withDb((db) => {
      const campaign = findCampaign(db, campaignId);
      if (campaign === undefined) throw new Error('No campaign');
      return getCampaignDto(db, campaign, now);
    });

  it('is finished when every post went out before today, handled outside or not', async () => {
    const id = await undated('Sheet: all out');
    await addPost(id, [{ status: 'published', at: '2026-11-02T09:00:00.000Z' }]);
    await addPost(id, [
      { status: 'published', at: '2026-11-20T18:00:00.000Z', handledOutside: true },
    ]);
    expect(await dtoOf(id)).toMatchObject({
      status: 'finished',
      statusSource: 'dates',
      periodSource: 'from_posts',
      period: { startDate: '2026-11-02', endDate: '2026-11-20' },
      startDate: null,
      endDate: null,
      stillToGo: 0,
    });
  });

  it('is active with posts out in the past and posts scheduled or waiting for approval later', async () => {
    const id = await undated('Sheet: running');
    await addPost(id, [{ status: 'published', at: '2026-12-01T09:00:00.000Z' }]);
    await addPost(id, [{ status: 'scheduled', at: '2026-12-20T09:00:00.000Z' }]);
    await addPost(id, [{ status: 'draft', at: '2027-01-05T09:00:00.000Z' }], {
      approvalState: 'awaiting_approval',
    });
    expect(await dtoOf(id)).toMatchObject({
      status: 'active',
      periodSource: 'from_posts',
      period: { startDate: '2026-12-01', endDate: '2027-01-05' },
    });
  });

  it('is planned when every post is still to come, counting a planned day', async () => {
    const id = await undated('Sheet: to come');
    await addPost(id, [{ status: 'draft' }], { plannedDate: '2027-02-01' });
    await addPost(id, [{ status: 'draft', at: '2027-01-10T09:00:00.000Z' }], {
      approvalState: 'awaiting_approval',
    });
    expect(await dtoOf(id)).toMatchObject({
      status: 'planned',
      periodSource: 'from_posts',
      period: { startDate: '2027-01-10', endDate: '2027-02-01' },
    });
  });

  it('stays planned with no dated post, and ignores rejected and cancelled ones', async () => {
    const id = await undated('Sheet: no dates');
    await addPost(id, [{ status: 'draft' }]);
    await addPost(id, [{ status: 'draft', at: '2026-12-01T09:00:00.000Z' }], {
      approvalState: 'rejected',
      plannedDate: '2026-12-01',
    });
    await addPost(id, [{ status: 'cancelled' }]);
    expect(await dtoOf(id)).toMatchObject({
      status: 'planned',
      statusSource: 'manual',
      periodSource: 'none',
      period: null,
    });
  });

  it('keeps a pause until the period from the posts is over', async () => {
    const running = await undated('Sheet: paused running', 'paused');
    await addPost(running, [{ status: 'published', at: '2026-12-01T09:00:00.000Z' }]);
    await addPost(running, [{ status: 'scheduled', at: '2026-12-20T09:00:00.000Z' }]);
    expect(await dtoOf(running)).toMatchObject({ status: 'paused', paused: true });

    const over = await undated('Sheet: paused over', 'paused');
    await addPost(over, [{ status: 'published', at: '2026-12-01T09:00:00.000Z' }]);
    expect(await dtoOf(over)).toMatchObject({ status: 'finished', paused: true });
  });

  it('uses the campaign own dates over the dates of its posts', async () => {
    const campaign = await createCampaign(alice, ids.a1, ids.one, 'Set wins', {
      startDate: '2027-03-01',
      endDate: '2027-03-31',
    });
    await addPost(campaign.id, [{ status: 'published', at: '2026-11-02T09:00:00.000Z' }]);
    expect(await dtoOf(campaign.id)).toMatchObject({
      status: 'planned',
      periodSource: 'set',
      period: { startDate: '2027-03-01', endDate: '2027-03-31' },
    });
  });

  it('stays active after its own end date while posts are still to go out', async () => {
    const campaign = await createCampaign(alice, ids.a1, ids.one, 'Ended with posts left', {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    });
    await addPost(campaign.id, [{ status: 'published', at: '2026-11-10T09:00:00.000Z' }]);
    await addPost(campaign.id, [{ status: 'scheduled', at: '2026-12-18T09:00:00.000Z' }]);
    // A time that was missed in the past is not still to go out.
    await addPost(campaign.id, [{ status: 'draft', at: '2026-12-01T09:00:00.000Z' }], {
      approvalState: 'awaiting_approval',
    });
    expect(await dtoOf(campaign.id)).toMatchObject({ status: 'active', stillToGo: 1 });

    const done = await createCampaign(alice, ids.a1, ids.one, 'Ended and done', {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    });
    await addPost(done.id, [{ status: 'published', at: '2026-11-10T09:00:00.000Z' }]);
    expect(await dtoOf(done.id)).toMatchObject({ status: 'finished', stillToGo: 0 });
  });

  it('reads the posts of hundreds of campaigns in one list', async () => {
    const workspace = await createWorkspace(ids.orgA, 'camp many');
    const brand = await createBrand(workspace, 'Camp many');
    await withDb((db) => {
      for (let index = 0; index < 150; index += 1) {
        const campaign = db
          .insert(schema.campaigns)
          .values({ workspaceId: workspace, brandId: brand, name: `Many ${index}` })
          .returning({ id: schema.campaigns.id })
          .get();
        db.insert(schema.posts)
          .values({
            workspaceId: workspace,
            organisationId: ids.orgA,
            brandId: brand,
            campaignId: campaign.id,
            plannedDate: '2026-11-01',
          })
          .run();
      }
    });
    const list = await withDb((db) => listCampaigns(db, workspace, undefined, now));
    expect(list).toHaveLength(150);
    expect(list.every((campaign) => campaign.status === 'finished')).toBe(true);
  });

  it('sets the dates from the posts as the campaign own through the API', async () => {
    const id = await undated('Sheet: set them');
    await addPost(id, [{ status: 'published', at: '2026-11-02T09:00:00.000Z' }]);
    await addPost(id, [{ status: 'published', at: '2026-11-20T09:00:00.000Z' }]);
    const before = await dtoOf(id);
    const saved = await alice.patch(`/api/v1/campaigns/${id}`, {
      startDate: before.period?.startDate,
      endDate: before.period?.endDate,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.campaign).toMatchObject({
      startDate: '2026-11-02',
      endDate: '2026-11-20',
      periodSource: 'set',
    });
  });
});
