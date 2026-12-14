import { beforeAll, describe, expect, it } from 'vitest';
import type { CampaignDetailDto, CampaignDto, PostDto } from '@sp/contracts';
import { ContentClient } from './content-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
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

const campaignBody = (brandId: string, name: string, extra: Record<string, unknown> = {}) => ({
  brandId,
  name,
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
      goal: 'Get sign-ups',
      audience: 'Small teams',
      callToAction: 'Join the waiting list',
      watchFor: 'Replies and saves',
    });
    expect(campaign).toMatchObject({
      stage: 'consideration',
      type: 'Direct ask',
      status: 'active',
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
    const slots = {
      linkedin: { firstTime: '08:00', gapMinutes: 180 },
      x: { firstTime: '12:30', gapMinutes: 180 },
      meta: { firstTime: '12:00', gapMinutes: 180 },
      tiktok: { firstTime: '17:00', gapMinutes: 120 },
      youtube: { firstTime: '16:00', gapMinutes: 180 },
      discord: { firstTime: '19:00', gapMinutes: 60 },
    };
    const saved = await alice.put(`/api/v1/workspaces/${ids.a1}/schedule-settings`, {
      week1Start: '2027-01-04',
      breakStart: null,
      breakWeeks: 0,
      slots,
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
