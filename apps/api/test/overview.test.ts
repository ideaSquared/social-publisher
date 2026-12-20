import { beforeAll, describe, expect, it } from 'vitest';
import {
  ATTENTION_LIST_LIMIT,
  SEARCH_GROUP_LIMIT,
  type FailureKind,
  type Platform,
  type VariantStatus,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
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
 * Attention, search and the lists across workspaces, against the real database.
 *
 *   Org A: alice (owner), bob (member; viewer in Alpha only)
 *          Alpha (brands One, Two), Beta (brand Three)
 *   Org B: dave (owner); Gamma (brand Four)
 *   Org C: erin (owner); Capped, which holds more than the list limits
 *
 * Everything is placed directly in the database, with times in 2031.
 */
const ids = {
  alpha: '',
  beta: '',
  gamma: '',
  capped: '',
  one: '',
  two: '',
  three: '',
  four: '',
  cappedBrand: '',
};
const accountIds: Record<string, string> = {};
const postIds: Record<string, string> = {};
let alice: ContentClient;
let bob: ContentClient;
let dave: ContentClient;
let erin: ContentClient;

interface VariantSeed {
  readonly account: string;
  readonly status: VariantStatus;
  readonly caption?: string;
  readonly scheduledAt?: string;
  readonly failureKind?: FailureKind;
  readonly failureReason?: string;
}

interface AccountSeed {
  readonly key: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly platform: Platform;
  readonly handle: string;
  readonly displayName?: string;
  readonly connectionStatus?: 'connected' | 'needs_attention';
  readonly metaConnectionId?: string;
}

const addAccount = (seed: AccountSeed): Promise<void> =>
  withDb((db) => {
    accountIds[seed.key] = db
      .insert(schema.socialAccounts)
      .values({
        workspaceId: seed.workspaceId,
        brandId: seed.brandId,
        platform: seed.platform,
        handle: seed.handle,
        displayName: seed.displayName ?? '',
        connectionStatus: seed.connectionStatus ?? 'not_connected',
        metaConnectionId: seed.metaConnectionId ?? null,
      })
      .returning({ id: schema.socialAccounts.id })
      .get().id;
  });

let postCounter = 0;
const addPost = (seed: {
  readonly key: string;
  readonly workspaceId: string;
  readonly brandId: string;
  readonly title: string;
  readonly postCode?: string;
  readonly approvalState?: 'awaiting_approval' | 'rejected';
  readonly campaignId?: string;
  readonly variants: readonly VariantSeed[];
}): Promise<void> =>
  withDb((db) => {
    postCounter += 1;
    const id = db
      .insert(schema.posts)
      .values({
        workspaceId: seed.workspaceId,
        brandId: seed.brandId,
        title: seed.title,
        postCode: seed.postCode ?? null,
        approvalState: seed.approvalState ?? 'not_needed',
        campaignId: seed.campaignId ?? null,
        // One minute apart, so "newest created first" is predictable.
        createdAt: new Date(Date.UTC(2031, 0, 1, 0, postCounter)),
      })
      .returning({ id: schema.posts.id })
      .get().id;
    postIds[seed.key] = id;
    for (const variant of seed.variants) {
      db.insert(schema.publicationVariants)
        .values({
          workspaceId: seed.workspaceId,
          postId: id,
          socialAccountId: accountIds[variant.account] ?? '',
          caption: variant.caption ?? '',
          status: variant.status,
          scheduledAt: variant.scheduledAt === undefined ? null : new Date(variant.scheduledAt),
          failureKind: variant.failureKind ?? null,
          failureReason: variant.failureReason ?? null,
        })
        .run();
    }
  });

const addCampaign = (workspaceId: string, brandId: string, name: string): Promise<string> =>
  withDb(
    (db) =>
      db
        .insert(schema.campaigns)
        .values({ workspaceId, brandId, name })
        .returning({ id: schema.campaigns.id })
        .get().id,
  );

beforeAll(async () => {
  const orgA = await createOrganisation('Org a');
  const orgB = await createOrganisation('Org b');
  const orgC = await createOrganisation('Org c');
  const aliceUser = await createUser('alice', { organisationId: orgA, role: 'owner' });
  const bobUser = await createUser('bob', { organisationId: orgA, role: 'member' });
  const daveUser = await createUser('dave', { organisationId: orgB, role: 'owner' });
  const erinUser = await createUser('erin', { organisationId: orgC, role: 'owner' });
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  dave = new ContentClient().as(daveUser.id);
  erin = new ContentClient().as(erinUser.id);

  ids.alpha = await createWorkspace(orgA, 'Alpha');
  ids.beta = await createWorkspace(orgA, 'Beta');
  ids.gamma = await createWorkspace(orgB, 'Gamma');
  ids.capped = await createWorkspace(orgC, 'Capped');
  ids.one = await createBrand(ids.alpha, 'One');
  ids.two = await createBrand(ids.alpha, 'Two');
  ids.three = await createBrand(ids.beta, 'Three');
  ids.four = await createBrand(ids.gamma, 'Four');
  ids.cappedBrand = await createBrand(ids.capped, 'Cap');
  await addWorkspaceMember(ids.alpha, bobUser.id, 'viewer');

  // A login that ran out long ago: its accounts read as needing attention without being stored so.
  const expiredLogin = await withDb(
    (db) =>
      db
        .insert(schema.metaConnections)
        .values({
          organisationId: orgA,
          status: 'connected',
          expiresAt: new Date('2000-01-01T00:00:00Z'),
        })
        .returning({ id: schema.metaConnections.id })
        .get().id,
  );

  const alphaOne = { workspaceId: ids.alpha, brandId: ids.one };
  const alphaTwo = { workspaceId: ids.alpha, brandId: ids.two };
  const beta = { workspaceId: ids.beta, brandId: ids.three };
  await addAccount({
    key: 'alphaIg',
    ...alphaOne,
    platform: 'instagram',
    handle: 'alpha_ig',
    connectionStatus: 'connected',
  });
  await addAccount({
    key: 'alphaX',
    ...alphaOne,
    platform: 'x',
    handle: 'alpha_x',
    displayName: 'Alpha Xylophone',
  });
  await addAccount({ key: 'alphaLi', ...alphaTwo, platform: 'linkedin', handle: 'alpha_li' });
  await addAccount({
    key: 'alphaReco',
    ...alphaTwo,
    platform: 'instagram',
    handle: 'alpha_reco',
    connectionStatus: 'needs_attention',
  });
  // Differs from alpha_x only where an underscore is a wildcard.
  await addAccount({ key: 'decoy', ...alphaTwo, platform: 'tiktok', handle: 'alphabx' });
  await addAccount({
    key: 'betaIg',
    ...beta,
    platform: 'instagram',
    handle: 'beta_ig',
    connectionStatus: 'connected',
    metaConnectionId: expiredLogin,
  });
  await addAccount({
    key: 'betaX',
    ...beta,
    platform: 'x',
    handle: 'beta_x',
    connectionStatus: 'needs_attention',
  });
  await addAccount({
    key: 'gammaIg',
    workspaceId: ids.gamma,
    brandId: ids.four,
    platform: 'instagram',
    handle: 'gamma_ig',
    connectionStatus: 'needs_attention',
  });

  const springId = await addCampaign(ids.alpha, ids.one, 'Spring Push');
  await addCampaign(ids.beta, ids.three, 'Beta Launch');
  await addCampaign(ids.gamma, ids.four, 'Gamma Secret Campaign');

  await addPost({
    key: 'launch',
    ...alphaOne,
    title: 'Launch day',
    postCode: 'ALP-001',
    campaignId: springId,
    variants: [
      {
        account: 'alphaIg',
        status: 'failed',
        caption: 'Big news',
        scheduledAt: '2031-01-05T10:00:00Z',
        failureKind: 'rejected',
        failureReason: 'Caption too long',
      },
      {
        account: 'alphaX',
        status: 'ready_to_post',
        caption: 'Summer sale starts now',
        scheduledAt: '2031-01-02T09:00:00Z',
      },
      {
        // No failure kind: still counts as failed, not as an unknown result.
        account: 'alphaLi',
        status: 'failed',
        caption: 'Big news for LinkedIn',
        scheduledAt: '2031-01-06T10:00:00Z',
      },
    ],
  });
  await addPost({
    key: 'uncertain',
    ...alphaTwo,
    title: 'Unsure one',
    variants: [
      {
        account: 'alphaLi',
        status: 'failed',
        caption: 'Did this go out?',
        scheduledAt: '2031-01-07T10:00:00Z',
        failureKind: 'uncertain',
        failureReason: 'The platform did not answer.',
      },
    ],
  });
  await addPost({
    key: 'draft',
    ...alphaOne,
    title: 'Just a draft',
    variants: [{ account: 'alphaIg', status: 'draft', caption: 'Not yet' }],
  });
  await addPost({
    key: 'awaiting',
    ...alphaOne,
    title: 'Needs a look',
    approvalState: 'awaiting_approval',
    variants: [{ account: 'alphaIg', status: 'draft', caption: 'Please approve' }],
  });
  await addPost({
    key: 'rejected',
    ...alphaOne,
    title: 'Turned down',
    approvalState: 'rejected',
    variants: [{ account: 'alphaIg', status: 'draft', caption: 'Rejected text' }],
  });
  await addPost({
    key: 'published',
    ...alphaOne,
    title: 'Already out',
    variants: [
      {
        account: 'alphaIg',
        status: 'published',
        caption: 'Out now',
        scheduledAt: '2031-01-03T10:00:00Z',
      },
    ],
  });
  await addPost({
    key: 'percent',
    ...alphaTwo,
    title: '100% sure',
    variants: [],
  });
  await addPost({ key: 'percentDecoy', ...alphaTwo, title: '100 sure', variants: [] });
  await addPost({ key: 'underscore', ...alphaTwo, title: 'a_x test', variants: [] });
  await addPost({ key: 'underscoreDecoy', ...alphaTwo, title: 'abx test', variants: [] });
  await addPost({
    key: 'long',
    ...alphaTwo,
    title: 'Long caption',
    variants: [{ account: 'alphaLi', status: 'draft', caption: `paragraph ${'word '.repeat(60)}` }],
  });
  await addPost({
    key: 'beta',
    ...beta,
    title: 'Beta post',
    variants: [
      {
        account: 'betaIg',
        status: 'failed',
        caption: 'Beta words',
        scheduledAt: '2031-01-04T10:00:00Z',
        failureKind: 'gave_up',
        failureReason: 'Tried five times.',
      },
      {
        account: 'betaX',
        status: 'ready_to_post',
        caption: 'Beta by hand',
        scheduledAt: '2031-01-01T08:00:00Z',
      },
    ],
  });
  await addPost({
    key: 'gamma',
    workspaceId: ids.gamma,
    brandId: ids.four,
    title: 'Gamma secret post',
    postCode: 'GAM-001',
    variants: [
      {
        account: 'gammaIg',
        status: 'failed',
        caption: 'Gamma secret words',
        scheduledAt: '2031-01-08T10:00:00Z',
        failureKind: 'rejected',
        failureReason: 'Nope',
      },
    ],
  });

  // The capped workspace: more than the list limits, and every count exact.
  const capped = { workspaceId: ids.capped, brandId: ids.cappedBrand };
  const cappedAccountCount = ATTENTION_LIST_LIMIT + 5;
  for (let i = 1; i <= cappedAccountCount; i += 1) {
    await addAccount({
      key: `cap${i}`,
      ...capped,
      platform: 'x',
      handle: `cap_${String(i).padStart(2, '0')}`,
      connectionStatus: 'needs_attention',
    });
  }
  for (let i = 1; i <= SEARCH_GROUP_LIMIT + 2; i += 1) {
    const n = String(i).padStart(2, '0');
    await addAccount({ key: `bulk${i}`, ...capped, platform: 'tiktok', handle: `bulkacct_${n}` });
    await addCampaign(ids.capped, ids.cappedBrand, `Bulk campaign ${n}`);
    await addPost({ key: `bulk${i}`, ...capped, title: `Bulk item ${n}`, variants: [] });
  }
  for (let i = 1; i <= cappedAccountCount; i += 1) {
    await addPost({
      key: `capFailed${i}`,
      ...capped,
      title: `Failed ${i}`,
      variants: [
        {
          account: `cap${i}`,
          status: 'failed',
          scheduledAt: new Date(Date.UTC(2031, 1, 1, 0, i)).toISOString(),
          failureKind: 'gave_up',
        },
      ],
    });
  }
  for (let i = 1; i <= ATTENTION_LIST_LIMIT + 2; i += 1) {
    await addPost({
      key: `capUnknown${i}`,
      ...capped,
      title: `Unknown ${i}`,
      variants: [
        {
          account: `cap${i}`,
          status: 'failed',
          scheduledAt: new Date(Date.UTC(2031, 2, 1, 0, i)).toISOString(),
          failureKind: 'uncertain',
        },
      ],
    });
  }
});

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();
const handles = (list: readonly { handle: string }[]): string[] => list.map((item) => item.handle);
const titlesOf = (list: readonly { title: string }[]): string[] => list.map((item) => item.title);

describe('GET /attention', () => {
  it('counts what needs the person across every workspace the user can see', async () => {
    const { status, body, headers } = await alice.get('/api/v1/attention');
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(body.counts).toEqual({
      // Launch day (rejected, no kind) x2 and the Beta post.
      failed: 3,
      unknownResult: 1,
      // Alpha: alpha_reco. Beta: beta_ig (login expired) and beta_x.
      accountsNeedingReconnection: 3,
      readyToPost: 2,
      awaitingApproval: 1,
      deletionRequests: 0,
      testPostsLeftLive: 0,
      openTrends: 0,
    });
    expect(body.oldestReadyToPostAt).toBe('2031-01-01T08:00:00.000Z');
  });

  it('lists failures newest due first, with where and why', async () => {
    const { body } = await alice.get('/api/v1/attention');
    expect(body.failed).toHaveLength(3);
    expect(handles(body.failed)).toEqual(['alpha_li', 'alpha_ig', 'beta_ig']);
    expect(body.failed[1]).toEqual({
      variantId: expect.any(String),
      postId: postIds.launch,
      workspaceId: ids.alpha,
      workspaceName: 'Alpha',
      brandName: 'One',
      platform: 'instagram',
      handle: 'alpha_ig',
      title: 'Launch day',
      captionPreview: 'Big news',
      failureKind: 'rejected',
      failureReason: 'Caption too long',
      scheduledAt: '2031-01-05T10:00:00.000Z',
    });
    expect(body.failed[0].failureKind).toBeNull();
    expect(body.unknownResult).toHaveLength(1);
    expect(body.unknownResult[0]).toMatchObject({
      postId: postIds.uncertain,
      failureKind: 'uncertain',
      handle: 'alpha_li',
    });
  });

  it('lists accounts to reconnect by workspace, platform and handle', async () => {
    const { body } = await alice.get('/api/v1/attention');
    expect(body.accountsNeedingReconnection).toEqual([
      {
        accountId: accountIds.alphaReco,
        workspaceId: ids.alpha,
        workspaceName: 'Alpha',
        brandName: 'Two',
        platform: 'instagram',
        handle: 'alpha_reco',
        connectionStatus: 'needs_attention',
      },
      expect.objectContaining({ handle: 'beta_ig', workspaceName: 'Beta' }),
      expect.objectContaining({ handle: 'beta_x', workspaceName: 'Beta' }),
    ]);
  });

  it('agrees with the accounts list about which accounts need reconnecting', async () => {
    const attention = (await alice.get('/api/v1/attention')).body;
    const list = (await alice.get('/api/v1/accounts')).body;
    const needing = list.accounts
      .filter(
        (account: { connectionStatus: string }) => account.connectionStatus === 'needs_attention',
      )
      .map((account: { id: string }) => account.id)
      .sort();
    expect(
      attention.accountsNeedingReconnection
        .map((account: { accountId: string }) => account.accountId)
        .sort(),
    ).toEqual(needing);
  });

  it('matches the publishing summary for the same scope', async () => {
    for (const scope of ['', `?workspaceId=${ids.alpha}`, `?workspaceId=${ids.beta}`]) {
      const attention = (await alice.get(`/api/v1/attention${scope}`)).body;
      const summary = (await alice.get(`/api/v1/publishing/summary${scope}`)).body.summary;
      expect(attention.counts.readyToPost).toBe(summary.readyToPost);
      expect(attention.counts.awaitingApproval).toBe(summary.awaitingApproval);
      expect(attention.counts.failed + attention.counts.unknownResult).toBe(summary.failed);
    }
  });

  it('narrows to one workspace', async () => {
    const alpha = (await alice.get(`/api/v1/attention?workspaceId=${ids.alpha}`)).body;
    expect(alpha.counts).toEqual({
      failed: 2,
      unknownResult: 1,
      accountsNeedingReconnection: 1,
      readyToPost: 1,
      awaitingApproval: 1,
      deletionRequests: 0,
      testPostsLeftLive: 0,
      openTrends: 0,
    });
    expect(alpha.oldestReadyToPostAt).toBe('2031-01-02T09:00:00.000Z');
    const beta = (await alice.get(`/api/v1/attention?workspaceId=${ids.beta}`)).body;
    expect(beta.counts).toEqual({
      failed: 1,
      unknownResult: 0,
      accountsNeedingReconnection: 2,
      readyToPost: 1,
      awaitingApproval: 0,
      deletionRequests: 0,
      testPostsLeftLive: 0,
      openTrends: 0,
    });
    expect(beta.unknownResult).toEqual([]);
  });

  it('gives null for the oldest ready item when none is ready', async () => {
    const { body } = await erin.get('/api/v1/attention');
    expect(body.counts.readyToPost).toBe(0);
    expect(body.oldestReadyToPostAt).toBeNull();
  });

  it('caps the lists but never the counts', async () => {
    const { body } = await erin.get('/api/v1/attention');
    expect(body.counts).toEqual({
      failed: ATTENTION_LIST_LIMIT + 5,
      unknownResult: ATTENTION_LIST_LIMIT + 2,
      accountsNeedingReconnection: ATTENTION_LIST_LIMIT + 5,
      readyToPost: 0,
      awaitingApproval: 0,
      deletionRequests: 0,
      testPostsLeftLive: 0,
      openTrends: 0,
    });
    expect(body.failed).toHaveLength(ATTENTION_LIST_LIMIT);
    expect(body.unknownResult).toHaveLength(ATTENTION_LIST_LIMIT);
    expect(body.accountsNeedingReconnection).toHaveLength(ATTENTION_LIST_LIMIT);
    // Newest due time first: the last failure created is the first listed.
    expect(body.failed[0].title).toBe(`Failed ${ATTENTION_LIST_LIMIT + 5}`);
    expect(body.accountsNeedingReconnection[0].handle).toBe('cap_01');
  });

  it('shows a member only the workspaces they can see, and others nothing of them', async () => {
    const bobs = (await bob.get('/api/v1/attention')).body;
    expect(bobs.counts).toEqual({
      failed: 2,
      unknownResult: 1,
      accountsNeedingReconnection: 1,
      readyToPost: 1,
      awaitingApproval: 1,
      deletionRequests: 0,
      testPostsLeftLive: 0,
      openTrends: 0,
    });
    expect(JSON.stringify(bobs)).not.toMatch(/beta|gamma/i);
    const daves = (await dave.get('/api/v1/attention')).body;
    expect(daves.counts.failed).toBe(1);
    expect(JSON.stringify(daves)).not.toMatch(/alpha|beta/i);
  });

  it('answers 404 for a workspace the user cannot see, and 400 for a bad ID', async () => {
    for (const client of [bob, dave]) {
      const response = await client.get(`/api/v1/attention?workspaceId=${ids.beta}`);
      expect(response.status).toBe(404);
      expect(response.body.error.message).toBe('Workspace not found.');
    }
    expect((await alice.get('/api/v1/attention?workspaceId=nope')).status).toBe(400);
  });

  it('refuses a request with no session', async () => {
    expect((await new ContentClient().get('/api/v1/attention')).status).toBe(401);
  });
});

describe('GET /posts', () => {
  it('lists every post in scope, newest created first, with its workspace', async () => {
    const { status, body, headers } = await alice.get('/api/v1/posts');
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(titlesOf(body.posts)).toEqual([
      'Beta post',
      'Long caption',
      'abx test',
      'a_x test',
      '100 sure',
      '100% sure',
      'Already out',
      'Turned down',
      'Needs a look',
      'Just a draft',
      'Unsure one',
      'Launch day',
    ]);
    expect(body.posts[0]).toMatchObject({
      workspaceId: ids.beta,
      workspaceName: 'Beta',
      workspaceTimezone: 'Europe/London',
    });
  });

  it('builds the same post as the per-workspace list', async () => {
    const perWorkspace = (await alice.get(`/api/v1/workspaces/${ids.alpha}/posts`)).body.posts;
    const all = (await alice.get(`/api/v1/posts?workspaceId=${ids.alpha}`)).body.posts;
    expect(all).toHaveLength(perWorkspace.length);
    const stripped = all.map(
      ({ workspaceName: _name, workspaceTimezone: _zone, ...post }: Record<string, unknown>) =>
        post,
    );
    expect(stripped).toEqual(perWorkspace);
    expect(all.every((post: { workspaceName: string }) => post.workspaceName === 'Alpha')).toBe(
      true,
    );
  });

  it('filters by failed, leaving out unknown results', async () => {
    const { body } = await alice.get('/api/v1/posts?filter=failed');
    expect(titlesOf(body.posts)).toEqual(['Beta post', 'Launch day']);
  });

  it('filters by unknown result', async () => {
    const { body } = await alice.get('/api/v1/posts?filter=unknown_result');
    expect(titlesOf(body.posts)).toEqual(['Unsure one']);
  });

  it('filters by a plain status', async () => {
    const ready = (await alice.get('/api/v1/posts?filter=ready_to_post')).body;
    expect(titlesOf(ready.posts)).toEqual(['Beta post', 'Launch day']);
    const published = (await alice.get('/api/v1/posts?filter=published')).body;
    expect(titlesOf(published.posts)).toEqual(['Already out']);
    const cancelled = (await alice.get('/api/v1/posts?filter=cancelled')).body;
    expect(cancelled.posts).toEqual([]);
  });

  it('combines a filter with a workspace', async () => {
    const { body } = await alice.get(
      `/api/v1/posts?${query({ filter: 'failed', workspaceId: ids.alpha })}`,
    );
    expect(titlesOf(body.posts)).toEqual(['Launch day']);
  });

  it('keeps /posts apart from /posts/:postId', async () => {
    const one = await alice.get(`/api/v1/posts/${postIds.launch}`);
    expect(one.status).toBe(200);
    expect(one.body.post.title).toBe('Launch day');
  });

  it('shows a member only their workspaces, and 404 for another', async () => {
    const { body } = await bob.get('/api/v1/posts');
    expect(
      body.posts.every((post: { workspaceId: string }) => post.workspaceId === ids.alpha),
    ).toBe(true);
    expect(titlesOf(body.posts)).not.toContain('Beta post');
    expect(titlesOf((await dave.get('/api/v1/posts')).body.posts)).toEqual(['Gamma secret post']);
    expect((await bob.get(`/api/v1/posts?workspaceId=${ids.beta}`)).status).toBe(404);
  });

  it('rejects an unknown filter, and refuses a request with no session', async () => {
    expect((await alice.get('/api/v1/posts?filter=bogus')).status).toBe(400);
    expect((await new ContentClient().get('/api/v1/posts')).status).toBe(401);
  });
});

describe('GET /accounts', () => {
  it('lists every account in scope by workspace, brand, platform and handle', async () => {
    const { status, body, headers } = await alice.get('/api/v1/accounts');
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(handles(body.accounts)).toEqual([
      // Alpha, brand One: instagram, x. Brand Two: instagram, linkedin, tiktok.
      'alpha_ig',
      'alpha_x',
      'alpha_reco',
      'alpha_li',
      'alphabx',
      // Beta, brand Three.
      'beta_ig',
      'beta_x',
    ]);
    expect(body.accounts[0].workspaceName).toBe('Alpha');
    expect(body.accounts[5].workspaceName).toBe('Beta');
  });

  it('shows the same fields as the per-workspace list, including a login that has expired', async () => {
    const perWorkspace = (await alice.get(`/api/v1/workspaces/${ids.beta}/accounts`)).body.accounts;
    const all = (await alice.get(`/api/v1/accounts?workspaceId=${ids.beta}`)).body.accounts;
    const stripped = all.map(
      ({ workspaceName: _name, ...account }: Record<string, unknown>) => account,
    );
    expect(stripped).toEqual(perWorkspace);
    expect(all[0]).toMatchObject({
      handle: 'beta_ig',
      connectionStatus: 'needs_attention',
      workspaceName: 'Beta',
    });
  });

  it('shows a member only their workspaces, and 404 for another', async () => {
    const { body } = await bob.get('/api/v1/accounts');
    expect(handles(body.accounts)).toEqual([
      'alpha_ig',
      'alpha_x',
      'alpha_reco',
      'alpha_li',
      'alphabx',
    ]);
    expect(handles((await dave.get('/api/v1/accounts')).body.accounts)).toEqual(['gamma_ig']);
    expect((await bob.get(`/api/v1/accounts?workspaceId=${ids.beta}`)).status).toBe(404);
    expect((await dave.get(`/api/v1/accounts?workspaceId=${ids.alpha}`)).status).toBe(404);
  });

  it('refuses a request with no session', async () => {
    expect((await new ContentClient().get('/api/v1/accounts')).status).toBe(401);
  });
});

describe('GET /publishing/summary and /ready-to-post with a workspace', () => {
  it('leaves the answer unchanged without a workspace and narrows with one', async () => {
    const all = (await alice.get('/api/v1/publishing/summary')).body.summary;
    expect(all).toMatchObject({ readyToPost: 2, failed: 4, published: 1, awaitingApproval: 1 });
    const beta = (await alice.get(`/api/v1/publishing/summary?workspaceId=${ids.beta}`)).body
      .summary;
    expect(beta).toMatchObject({ readyToPost: 1, failed: 1, published: 0, awaitingApproval: 0 });
  });

  it('narrows the ready list', async () => {
    const all = (await alice.get('/api/v1/ready-to-post')).body;
    expect(all.count).toBe(2);
    const beta = (await alice.get(`/api/v1/ready-to-post?workspaceId=${ids.beta}`)).body;
    expect(beta.count).toBe(1);
    expect(beta.items[0]).toMatchObject({ handle: 'beta_x', workspaceName: 'Beta' });
    expect(all.items[0].handle).toBe('beta_x');
  });

  it('cannot be widened or pointed at a workspace the user cannot see', async () => {
    for (const path of ['/api/v1/publishing/summary', '/api/v1/ready-to-post']) {
      expect((await bob.get(`${path}?workspaceId=${ids.beta}`)).status).toBe(404);
      expect((await bob.get(`${path}?workspaceId=${ids.gamma}`)).status).toBe(404);
    }
    expect((await bob.get('/api/v1/ready-to-post')).body.count).toBe(1);
    expect((await bob.get('/api/v1/publishing/summary')).body.summary.failed).toBe(3);
  });
});

describe('GET /search', () => {
  const search = (client: ContentClient, q: string, extra: Record<string, string> = {}) =>
    client.get(`/api/v1/search?${query({ q, ...extra })}`);

  it('finds a post by title', async () => {
    const { status, body, headers } = await search(alice, 'launch day');
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(body.posts).toEqual([
      {
        postId: postIds.launch,
        workspaceId: ids.alpha,
        workspaceName: 'Alpha',
        brandName: 'One',
        title: 'Launch day',
        postCode: 'ALP-001',
        // No caption matched, so the first caption is shown.
        captionPreview: 'Big news',
        platforms: ['instagram', 'x', 'linkedin'],
      },
    ]);
    expect(body.campaigns).toEqual([]);
    expect(body.accounts).toEqual([]);
  });

  it('finds a post by code, ignoring case', async () => {
    const { body } = await search(alice, 'alp-001');
    expect(body.posts.map((post: { postId: string }) => post.postId)).toEqual([postIds.launch]);
  });

  it('finds a post by a caption and shows the caption that matched', async () => {
    const { body } = await search(alice, 'SUMMER SALE');
    expect(body.posts).toHaveLength(1);
    expect(body.posts[0]).toMatchObject({
      postId: postIds.launch,
      captionPreview: 'Summer sale starts now',
    });
  });

  it('cuts a long caption to 140 characters', async () => {
    const { body } = await search(alice, 'paragraph');
    expect([...body.posts[0].captionPreview]).toHaveLength(140);
    expect(body.posts[0].captionPreview.endsWith('…')).toBe(true);
  });

  it('finds a campaign by name', async () => {
    const { body } = await search(alice, 'spring');
    expect(body.campaigns).toEqual([
      {
        campaignId: expect.any(String),
        workspaceId: ids.alpha,
        workspaceName: 'Alpha',
        brandName: 'One',
        name: 'Spring Push',
      },
    ]);
  });

  it('finds an account by handle with or without a leading @, and by display name', async () => {
    for (const q of ['alpha_x', '@alpha_x', 'ALPHA_X']) {
      const { body } = await search(alice, q);
      expect(body.accounts).toEqual([
        {
          accountId: accountIds.alphaX,
          workspaceId: ids.alpha,
          workspaceName: 'Alpha',
          brandName: 'One',
          platform: 'x',
          handle: 'alpha_x',
          displayName: 'Alpha Xylophone',
        },
      ]);
    }
    const byName = await search(alice, 'xylophone');
    expect(handles(byName.body.accounts)).toEqual(['alpha_x']);
  });

  it('treats % and _ as plain characters', async () => {
    const percent = await search(alice, '% s');
    expect(titlesOf(percent.body.posts)).toEqual(['100% sure']);
    const underscore = await search(alice, 'a_x t');
    expect(titlesOf(underscore.body.posts)).toEqual(['a_x test']);
    // "!" is the escape character in the query, and is literal too.
    expect((await search(alice, 'a!x')).body.posts).toEqual([]);
  });

  it('orders accounts by workspace, platform and handle', async () => {
    const { body } = await search(alice, 'alpha');
    expect(handles(body.accounts)).toEqual([
      'alpha_ig',
      'alpha_reco',
      'alpha_li',
      'alphabx',
      'alpha_x',
    ]);
  });

  it('caps each group but returns the newest, first by name', async () => {
    const { body } = await search(erin, 'bulk');
    expect(body.posts).toHaveLength(SEARCH_GROUP_LIMIT);
    expect(body.campaigns).toHaveLength(SEARCH_GROUP_LIMIT);
    expect(body.accounts).toHaveLength(SEARCH_GROUP_LIMIT);
    expect(titlesOf(body.posts)[0]).toBe(`Bulk item ${SEARCH_GROUP_LIMIT + 2}`);
    expect(body.campaigns[0].name).toBe('Bulk campaign 01');
    expect(body.accounts[0].handle).toBe('bulkacct_01');
  });

  it('narrows to one workspace', async () => {
    const { body } = await search(alice, 'beta', { workspaceId: ids.alpha });
    expect(body).toEqual({ posts: [], campaigns: [], accounts: [] });
    const inBeta = await search(alice, 'beta', { workspaceId: ids.beta });
    expect(titlesOf(inBeta.body.posts)).toEqual(['Beta post']);
    expect(inBeta.body.campaigns).toHaveLength(1);
    expect(handles(inBeta.body.accounts)).toEqual(['beta_ig', 'beta_x']);
  });

  it('never returns what the user cannot see', async () => {
    const seen = await search(bob, 'beta');
    expect(seen.body).toEqual({ posts: [], campaigns: [], accounts: [] });
    const gamma = await search(bob, 'gamma');
    expect(gamma.body).toEqual({ posts: [], campaigns: [], accounts: [] });
    expect((await search(dave, 'alpha')).body).toEqual({ posts: [], campaigns: [], accounts: [] });
    expect((await search(dave, 'gamma secret')).body.posts).toHaveLength(1);
    expect((await search(bob, 'beta', { workspaceId: ids.beta })).status).toBe(404);
  });

  it('answers 400 for a query that is too short or missing', async () => {
    expect((await search(alice, 'a')).status).toBe(400);
    expect((await search(alice, '  a  ')).status).toBe(400);
    expect((await alice.get('/api/v1/search')).status).toBe(400);
  });

  it('refuses a request with no session', async () => {
    expect((await search(new ContentClient(), 'alpha')).status).toBe(401);
  });
});
