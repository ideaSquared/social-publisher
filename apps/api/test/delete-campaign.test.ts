import { INSTAGRAM_DELETE_PERMISSION_MESSAGE } from '@sp/contracts';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  CampaignDetailDto,
  DeleteCampaignKeepPostsResponse,
  DeleteCampaignResponse,
  Platform,
  VariantStatus,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import type { MockProvider } from '../src/publishing/mock-provider.js';
import { ContentClient } from './content-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Deleting a whole campaign goes through the rules for deleting a whole post, one post at a time.
 *
 *   Org A: alice (owner), bob (editor, cannot manage), carol (member, not in the workspace)
 *   Org B: dave (owner)
 */
const ids = { org: '', ws: '', brand: '' };
let alice: ContentClient;
let bob: ContentClient;
let carol: ContentClient;
let dave: ContentClient;
let mock: MockProvider;
let counter = 0;
let connectionId = '';

async function newCampaign(name: string): Promise<{ id: string; name: string }> {
  const response = await alice.post(`/api/v1/workspaces/${ids.ws}/campaigns`, {
    brandId: ids.brand,
    name,
    startDate: '2099-03-01',
    endDate: '2099-03-31',
  });
  expect(response.status).toBe(201);
  return response.body.campaign as { id: string; name: string };
}

interface Made {
  readonly postId: string;
  readonly variantId: string;
  readonly externalPostId: string | null;
}

/** A post in the campaign with one variant. Facebook and Instagram are linked, others by hand. */
function post(
  campaignId: string,
  platform: Platform,
  status: VariantStatus = 'draft',
  options: { title?: string; externalPostId?: string | null } = {},
): Promise<Made> {
  counter += 1;
  const linked = platform === 'facebook' || platform === 'instagram';
  const externalPostId =
    status === 'published' ? (options.externalPostId ?? `ext_${counter}`) : null;
  return withDb((db) => {
    const accountId = db
      .insert(schema.socialAccounts)
      .values({
        workspaceId: ids.ws,
        brandId: ids.brand,
        platform,
        handle: `del_${counter}`,
        ...(linked
          ? {
              metaConnectionId: connectionId,
              platformAccountId: String(7_000_000 + counter),
              connectionStatus: 'connected' as const,
            }
          : {}),
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
    const postId = db
      .insert(schema.posts)
      .values({
        workspaceId: ids.ws,
        organisationId: ids.org,
        brandId: ids.brand,
        campaignId,
        title: options.title ?? `Campaign post ${counter}`,
        postCode: `DEL-${counter}`,
      })
      .returning({ id: schema.posts.id })
      .get().id;
    const variantId = db
      .insert(schema.publicationVariants)
      .values({
        workspaceId: ids.ws,
        postId,
        socialAccountId: accountId,
        caption: 'Caption',
        status,
        scheduledAt: new Date('2026-12-01T10:00:00Z'),
        publishedAt: status === 'published' ? new Date('2026-12-01T10:00:00Z') : null,
        externalPostId,
      })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
    return { postId, variantId, externalPostId };
  });
}

const postExists = (postId: string) =>
  withDb(
    (db) => db.select().from(schema.posts).where(eq(schema.posts.id, postId)).get() !== undefined,
  );
const campaignExists = (campaignId: string) =>
  withDb(
    (db) =>
      db.select().from(schema.campaigns).where(eq(schema.campaigns.id, campaignId)).get() !==
      undefined,
  );

const remove = (client: ContentClient, campaign: { id: string; name: string }, name?: string) =>
  client.post(`/api/v1/campaigns/${campaign.id}/delete`, { confirmName: name ?? campaign.name });

beforeAll(async () => {
  ids.org = await createOrganisation('Delete camp org');
  const orgB = await createOrganisation('Delete camp org b');
  const aliceUser = await createUser('delc_alice', { organisationId: ids.org, role: 'owner' });
  const bobUser = await createUser('delc_bob', { organisationId: ids.org, role: 'member' });
  const carolUser = await createUser('delc_carol', { organisationId: ids.org, role: 'member' });
  const daveUser = await createUser('delc_dave', { organisationId: orgB, role: 'owner' });
  ids.ws = await createWorkspace(ids.org, 'delete camp ws');
  ids.brand = await createBrand(ids.ws, 'Delete camp brand');
  await addWorkspaceMember(ids.ws, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  carol = new ContentClient().as(carolUser.id);
  dave = new ContentClient().as(daveUser.id);
  connectionId = await withDb(
    (db) =>
      db
        .insert(schema.metaConnections)
        .values({
          organisationId: ids.org,
          tokenCiphertext: 'not-a-real-token',
          expiresAt: new Date(Date.now() + 86_400_000),
        })
        .returning({ id: schema.metaConnections.id })
        .get().id,
  );
});

beforeEach(() => {
  mock = createMockProvider('facebook');
  for (const client of [alice, bob, carol, dave]) {
    client.providers = () =>
      new Map([
        ['facebook', mock],
        ['instagram', mock],
      ]);
  }
});

describe('what the warning says', () => {
  it('counts the posts, the published ones and the platforms they are on', async () => {
    const campaign = await newCampaign('Preview');
    await post(campaign.id, 'facebook', 'published');
    await post(campaign.id, 'facebook', 'published');
    await post(campaign.id, 'linkedin', 'published');
    await post(campaign.id, 'x', 'scheduled');
    await post(campaign.id, 'x', 'draft');
    const detail = (await alice.get(`/api/v1/campaigns/${campaign.id}`)).body
      .campaign as CampaignDetailDto;
    expect(detail.deletion).toEqual({
      posts: 5,
      publishedPosts: 3,
      publishedOn: [
        { platform: 'facebook', accounts: 2 },
        { platform: 'linkedin', accounts: 1 },
      ],
    });
    expect(detail.counts).toMatchObject({ total: 5, scheduled: 1, published: 3 });
  });
});

describe('deleting a campaign and its posts', () => {
  it('needs the name typed exactly, and deletes nothing otherwise', async () => {
    const campaign = await newCampaign('Exact Name');
    const made = await post(campaign.id, 'x');
    for (const typed of ['exact name', 'Exact Name ', '', 'Exact']) {
      const response = await remove(alice, campaign, typed);
      expect(response.status, typed).toBe(400);
      expect(response.body.error.fields[0].path).toBe('confirmName');
    }
    expect(await campaignExists(campaign.id)).toBe(true);
    expect(await postExists(made.postId)).toBe(true);
    const missing = await alice.post(`/api/v1/campaigns/${campaign.id}/delete`, {});
    expect(missing.status).toBe(400);
  });

  it('deletes drafts, scheduled posts and posts made by hand, then the campaign', async () => {
    const campaign = await newCampaign('Everything goes');
    const posts = [
      await post(campaign.id, 'x', 'draft'),
      await post(campaign.id, 'x', 'scheduled'),
      await post(campaign.id, 'linkedin', 'ready_to_post'),
      // Published on a platform the app cannot see: removed from the app only.
      await post(campaign.id, 'linkedin', 'published'),
    ];
    const response = await remove(alice, campaign);
    expect(response.status).toBe(200);
    const body = response.body as DeleteCampaignResponse;
    expect(body.campaignDeleted).toBe(true);
    expect(body.results).toHaveLength(4);
    expect(body.results.every((result) => result.outcome === 'deleted')).toBe(true);
    expect(body.results.every((result) => result.message === null)).toBe(true);
    for (const made of posts) expect(await postExists(made.postId)).toBe(false);
    expect(await campaignExists(campaign.id)).toBe(false);
    expect((await alice.get(`/api/v1/campaigns/${campaign.id}`)).status).toBe(404);
  });

  it('deletes a published Facebook post from Facebook first', async () => {
    const campaign = await newCampaign('On Facebook');
    const made = await post(campaign.id, 'facebook', 'published');
    const response = await remove(alice, campaign);
    expect((response.body as DeleteCampaignResponse).campaignDeleted).toBe(true);
    expect(mock.removeCalls(made.variantId)).toBe(1);
    expect(await postExists(made.postId)).toBe(false);
  });

  it('is a 404 when repeated after it finished, and does no harm', async () => {
    const campaign = await newCampaign('Repeat after done');
    await post(campaign.id, 'x');
    expect((await remove(alice, campaign)).status).toBe(200);
    expect((await remove(alice, campaign)).status).toBe(404);
  });

  it('keeps a post that is being published, deletes the rest, and keeps the campaign', async () => {
    const campaign = await newCampaign('Partly stuck');
    const stuck = await post(campaign.id, 'x', 'publishing', { title: 'Stuck post' });
    const fine = await post(campaign.id, 'x', 'draft');
    const response = await remove(alice, campaign);
    expect(response.status).toBe(200);
    const body = response.body as DeleteCampaignResponse;
    expect(body.campaignDeleted).toBe(false);
    const kept = body.results.find((result) => result.postId === stuck.postId);
    expect(kept).toMatchObject({ outcome: 'kept', title: 'Stuck post' });
    expect(kept?.message).toContain('being published');
    expect(body.results.find((result) => result.postId === fine.postId)?.outcome).toBe('deleted');
    expect(await postExists(stuck.postId)).toBe(true);
    expect(await postExists(fine.postId)).toBe(false);
    expect(await campaignExists(campaign.id)).toBe(true);
    const detail = (await alice.get(`/api/v1/campaigns/${campaign.id}`)).body
      .campaign as CampaignDetailDto;
    expect(detail.posts.map((item) => item.id)).toEqual([stuck.postId]);
  });

  it('can be repeated: it carries on with what is left, and then removes the campaign', async () => {
    const campaign = await newCampaign('Retry later');
    const stuck = await post(campaign.id, 'x', 'publishing');
    await post(campaign.id, 'x', 'draft');
    const first = (await remove(alice, campaign)).body as DeleteCampaignResponse;
    expect(first.campaignDeleted).toBe(false);
    // The attempt finishes.
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: new Date() })
        .where(eq(schema.publicationVariants.id, stuck.variantId))
        .run();
    });
    const second = (await remove(alice, campaign)).body as DeleteCampaignResponse;
    expect(second.results).toHaveLength(1);
    expect(second.results[0]?.outcome).toBe('deleted');
    expect(second.campaignDeleted).toBe(true);
    expect(await campaignExists(campaign.id)).toBe(false);
  });

  it('keeps an Instagram post that Instagram will not let the app delete, until it has been deleted there', async () => {
    const campaign = await newCampaign('Instagram stays');
    const live = await post(campaign.id, 'instagram', 'published');
    mock.scriptRemove(live.variantId, [
      { kind: 'permission_refused', message: INSTAGRAM_DELETE_PERMISSION_MESSAGE },
    ]);
    const response = (await remove(alice, campaign)).body as DeleteCampaignResponse;
    expect(response.campaignDeleted).toBe(false);
    expect(response.results[0]).toMatchObject({ postId: live.postId, outcome: 'kept' });
    expect(response.results[0]?.message).toContain(INSTAGRAM_DELETE_PERMISSION_MESSAGE);
    expect(await postExists(live.postId)).toBe(true);

    mock.deleteExternally(live.externalPostId ?? '');
    const again = (await remove(alice, campaign)).body as DeleteCampaignResponse;
    expect(again.results[0]?.outcome).toBe('deleted');
    expect(again.campaignDeleted).toBe(true);
  });

  it('keeps a Facebook post the platform will not delete, and reports why', async () => {
    const campaign = await newCampaign('Facebook refuses');
    const refused = await post(campaign.id, 'facebook', 'published');
    const fine = await post(campaign.id, 'facebook', 'published');
    mock.scriptRemove(refused.variantId, [
      { kind: 'retry', message: 'Facebook is not answering.' },
    ]);
    const body = (await remove(alice, campaign)).body as DeleteCampaignResponse;
    expect(body.campaignDeleted).toBe(false);
    const result = body.results.find((item) => item.postId === refused.postId);
    expect(result?.outcome).toBe('kept');
    expect(result?.message).toContain('Facebook is not answering');
    expect(await postExists(refused.postId)).toBe(true);
    expect(await postExists(fine.postId)).toBe(false);

    const retry = (await remove(alice, campaign)).body as DeleteCampaignResponse;
    expect(retry.campaignDeleted).toBe(true);
  });

  it('only deletes posts of its own campaign', async () => {
    const campaign = await newCampaign('Own posts only');
    const other = await newCampaign('Not this one');
    const mine = await post(campaign.id, 'x');
    const theirs = await post(other.id, 'x');
    await withDb((db) => {
      db.insert(schema.posts)
        .values({ workspaceId: ids.ws, brandId: ids.brand, title: 'No campaign' })
        .run();
    });
    await remove(alice, campaign);
    expect(await postExists(mine.postId)).toBe(false);
    expect(await postExists(theirs.postId)).toBe(true);
    expect(await campaignExists(other.id)).toBe(true);
  });

  it('is only for people who can manage the workspace', async () => {
    const campaign = await newCampaign('Who may delete');
    const made = await post(campaign.id, 'x');
    expect((await remove(bob, campaign)).status).toBe(403);
    expect((await remove(carol, campaign)).status).toBe(404);
    expect((await remove(dave, campaign)).status).toBe(404);
    expect((await remove(new ContentClient(), campaign)).status).toBe(401);
    expect(await postExists(made.postId)).toBe(true);
    expect(await campaignExists(campaign.id)).toBe(true);
  });
});

describe('deleting a campaign but keeping its posts', () => {
  it('removes only the campaign, and the posts stay with no campaign', async () => {
    const campaign = await newCampaign('Keep the posts');
    const one = await post(campaign.id, 'linkedin', 'published');
    const two = await post(campaign.id, 'x', 'scheduled');
    const response = await alice.post(`/api/v1/campaigns/${campaign.id}/delete-keep-posts`);
    expect(response.status).toBe(200);
    expect((response.body as DeleteCampaignKeepPostsResponse).postsKept).toBe(2);
    expect(await campaignExists(campaign.id)).toBe(false);
    for (const made of [one, two]) {
      const read = await alice.get(`/api/v1/posts/${made.postId}`);
      expect(read.status).toBe(200);
      expect(read.body.post.campaignId).toBeNull();
      expect(read.body.post.campaignName).toBeNull();
    }
    // The scheduled post is untouched.
    expect((await alice.get(`/api/v1/posts/${two.postId}`)).body.post.variants[0].status).toBe(
      'scheduled',
    );
    expect((await alice.post(`/api/v1/campaigns/${campaign.id}/delete-keep-posts`)).status).toBe(
      404,
    );
  });
});
