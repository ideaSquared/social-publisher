import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  MAKE_TREND_CONFIRMATION,
  isPastUseBy,
  sortTrends,
  trendSoundLink,
  trendSoundParts,
  trendSwitchProblem,
} from '@sp/contracts';
import type { TrendItemDto } from '@sp/contracts';
import {
  accountDto,
  attentionReply,
  brandDto,
  campaignDto,
  errorReply,
  listItem,
  mockApi,
  postDto,
  sessionDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';
import { renderApp } from './test/helpers.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const IG = '9a1d2c3e-1111-4222-8333-444455556601';
const X = '9a1d2c3e-1111-4222-8333-444455556602';

function trendItem(overrides: Partial<TrendItemDto> = {}): TrendItemDto {
  return {
    postId: 'p1',
    workspaceId: 'w1',
    workspaceName: 'Wellyboot Games',
    workspaceTimezone: 'Europe/London',
    brandId: ALPHA,
    brandName: 'Wellyboot Games',
    title: 'I’m only staying for one drink',
    postCode: 'WBG-01',
    trendSound: 'One drink (original sound)',
    trendUseBy: '2099-01-31',
    pastUseBy: false,
    done: false,
    checkNotes: '',
    image: null,
    images: [],
    video: {
      url: '/media/w1/clip.mp4',
      filename: 'one drink.mp4',
      mimeType: 'video/mp4',
      fileSize: 4_000_000,
      width: 1080,
      height: 1920,
      durationMs: 15_000,
      cover: { url: '/media/w1/cover.jpg', filename: 'cover.jpg', width: 1080, height: 1920 },
    },
    accounts: [
      {
        variantId: 'v-ig',
        socialAccountId: IG,
        platform: 'instagram',
        handle: 'wellyboot',
        profileUrl: null,
        caption: 'Instagram caption #farm',
        posted: false,
        postedAt: null,
        postUrl: null,
        postizChannel: null,
        sentToInboxAt: null,
      },
      {
        variantId: 'v-tt',
        socialAccountId: X,
        platform: 'tiktok',
        handle: 'wellyboot',
        profileUrl: null,
        caption: 'TikTok caption',
        posted: false,
        postedAt: null,
        postUrl: null,
        postizChannel: null,
        sentToInboxAt: null,
      },
    ],
    createdAt: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const trendList = (items: readonly TrendItemDto[]) => ({
  'GET /trends': {
    status: 200,
    body: { items, openCount: items.filter((item) => !item.done).length },
  },
});

describe('the trend rules', () => {
  it('sorts open newest first, then past their use-by date, then done', () => {
    const items = [
      trendItem({ postId: 'a', done: true, createdAt: '2026-12-14T00:00:00.000Z' }),
      trendItem({ postId: 'b', pastUseBy: true, createdAt: '2026-12-13T00:00:00.000Z' }),
      trendItem({ postId: 'c', createdAt: '2026-12-01T00:00:00.000Z' }),
      trendItem({ postId: 'd', createdAt: '2026-12-12T00:00:00.000Z' }),
    ];
    expect(sortTrends(items).map((item) => item.postId)).toEqual(['d', 'c', 'b', 'a']);
  });

  it('says when a use-by date has passed, and reads a link from the sound', () => {
    expect(isPastUseBy('2026-12-14', '2026-12-15')).toBe(true);
    expect(isPastUseBy('2026-12-15', '2026-12-15')).toBe(false);
    expect(isPastUseBy(null, '2026-12-15')).toBe(false);
    expect(trendSoundLink('https://www.tiktok.com/music/x-1')).toBe(
      'https://www.tiktok.com/music/x-1',
    );
    expect(trendSoundLink('One drink (original sound)')).toBeNull();
    expect(trendSoundLink('javascript:alert(1)')).toBeNull();
    expect(trendSoundLink('Last Christmas — https://www.tiktok.com/music/last-1.')).toBe(
      'https://www.tiktok.com/music/last-1',
    );
  });

  it('splits a sound into its name and address, with a TikTok search when there is none', () => {
    expect(trendSoundParts('Last Christmas — https://www.tiktok.com/music/last-1')).toEqual({
      name: 'Last Christmas',
      link: 'https://www.tiktok.com/music/last-1',
      searchLink: null,
    });
    expect(trendSoundParts('Last Christmas (https://www.tiktok.com/music/last-1)')).toEqual({
      name: 'Last Christmas',
      link: 'https://www.tiktok.com/music/last-1',
      searchLink: null,
    });
    expect(trendSoundParts('One drink (original sound)')).toEqual({
      name: 'One drink (original sound)',
      link: null,
      searchLink: 'https://www.tiktok.com/search?q=One%20drink%20(original%20sound)',
    });
    expect(trendSoundParts(null)).toBeNull();
    expect(trendSoundParts('  ')).toBeNull();
  });

  it('shows a named sound with its link, and a sound with no link with a TikTok search', async () => {
    mockApi({
      ...session,
      ...trendList([
        trendItem({ trendSound: 'Last Christmas — https://www.tiktok.com/music/last-1' }),
        trendItem({ postId: 'p2', title: 'Copy the pig', trendSound: 'Pig squeal' }),
      ]),
    });
    renderApp('/trends');
    expect(await screen.findByRole('link', { name: 'Last Christmas' })).toHaveAttribute(
      'href',
      'https://www.tiktok.com/music/last-1',
    );
    expect(screen.getByRole('link', { name: 'Find Pig squeal on TikTok' })).toHaveAttribute(
      'href',
      'https://www.tiktok.com/search?q=Pig%20squeal',
    );
  });

  it('refuses to make a trend of a post the app has sent, is sending or may have sent', () => {
    const base = { status: 'scheduled', externalPostId: null, failureKind: null };
    expect(trendSwitchProblem([base])).toBeNull();
    expect(trendSwitchProblem([{ ...base, status: 'published' }])).toBeNull();
    expect(trendSwitchProblem([{ ...base, status: 'publishing' }])).not.toBeNull();
    expect(trendSwitchProblem([{ ...base, externalPostId: 'ig-1' }])).not.toBeNull();
    expect(
      trendSwitchProblem([{ ...base, status: 'failed', failureKind: 'uncertain' }]),
    ).not.toBeNull();
  });
});

describe('the Trends page', () => {
  it('is in the main navigation with the number of open trends', async () => {
    mockApi({ ...session, 'GET /attention': attentionReply({ openTrends: 3 }), ...trendList([]) });
    renderApp('/trends');
    expect(await screen.findByRole('link', { name: 'Trends 3 to post' })).toHaveAttribute(
      'href',
      '/trends',
    );
    expect(await screen.findByText(/There are no trend posts/)).toBeInTheDocument();
  });

  it('shows the video, its downloads, the sound, the use-by date and each account', async () => {
    mockApi({ ...session, ...trendList([trendItem()]) });
    renderApp('/trends');
    const list = await screen.findByRole('list', { name: 'Trends to post' });
    const card = within(list.children[0] as HTMLElement);
    expect(
      card.getByRole('heading', { name: 'I’m only staying for one drink' }),
    ).toBeInTheDocument();
    expect(card.getByLabelText('Video for I’m only staying for one drink')).toHaveAttribute(
      'poster',
      '/media/w1/cover.jpg',
    );
    const download = card.getByRole('link', { name: 'Download video' });
    expect(download).toHaveAttribute('href', '/media/w1/clip.mp4');
    expect(download).toHaveAttribute('download', 'one drink.mp4');
    expect(card.getByRole('link', { name: 'Download cover image' })).toHaveAttribute(
      'href',
      '/media/w1/cover.jpg',
    );
    expect(card.getByText('One drink (original sound)')).toBeInTheDocument();
    expect(card.getByText('Use by Sat 31 Jan 2099')).toBeInTheDocument();
    expect(card.getByRole('heading', { name: 'Instagram @wellyboot' })).toBeInTheDocument();
    expect(card.getByRole('heading', { name: 'TikTok @wellyboot' })).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Copy caption for Instagram @wellyboot' }));
  });

  it('copies each account’s own caption', async () => {
    const user = userEvent.setup();
    mockApi({ ...session, ...trendList([trendItem()]) });
    renderApp('/trends');
    await user.click(
      await screen.findByRole('button', { name: 'Copy caption for TikTok @wellyboot' }),
    );
    expect(await navigator.clipboard.readText()).toBe('TikTok caption');
    expect(screen.getByText('Caption for TikTok @wellyboot copied.')).toBeInTheDocument();
  });

  it('links a sound given as an address, and marks a trend past its use-by date', async () => {
    mockApi({
      ...session,
      ...trendList([
        trendItem({
          trendSound: 'https://www.tiktok.com/music/one-drink-1',
          trendUseBy: '2026-12-01',
          pastUseBy: true,
        }),
      ]),
    });
    renderApp('/trends');
    expect(
      await screen.findByRole('link', { name: 'https://www.tiktok.com/music/one-drink-1' }),
    ).toHaveAttribute('href', 'https://www.tiktok.com/music/one-drink-1');
    expect(screen.getByText('Past its use-by date (Tue 1 Dec 2026)')).toBeInTheDocument();
  });

  it('marks an account as posted with its address, then undoes it', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...trendList([trendItem()]),
      'POST /variants/v-ig/mark-posted': { status: 200, body: { post: postDto() } },
      'POST /variants/v-ig/undo-posted': { status: 200, body: { post: postDto() } },
    });
    renderApp('/trends');
    await user.type(
      await screen.findByLabelText('Post address on Instagram (optional)'),
      'https://www.instagram.com/reel/abc/',
    );
    await user.click(screen.getByRole('button', { name: 'Mark as posted: Instagram @wellyboot' }));
    expect(await screen.findByText(/^Marked as posted: Instagram @wellyboot/)).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/variants/v-ig/mark-posted')?.body).toEqual({
      postUrl: 'https://www.instagram.com/reel/abc/',
    });
    expect(screen.getByRole('link', { name: 'View the post on Instagram' })).toHaveAttribute(
      'href',
      'https://www.instagram.com/reel/abc/',
    );
    await user.click(
      screen.getByRole('button', { name: 'Undo: mark Instagram @wellyboot as not posted' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Mark as posted: Instagram @wellyboot' }),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/variants/v-ig/undo-posted')).toBe(true);
  });

  it('refuses an address on another site without sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ ...session, ...trendList([trendItem()]) });
    renderApp('/trends');
    await user.type(
      await screen.findByLabelText('Post address on Instagram (optional)'),
      'https://example.com/p/1',
    );
    await user.click(screen.getByRole('button', { name: 'Mark as posted: Instagram @wellyboot' }));
    expect(screen.getByLabelText('Post address on Instagram (optional)')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('moves a trend posted on every account to the collapsed Done section', async () => {
    const user = userEvent.setup();
    const one = trendItem({ accounts: trendItem().accounts.slice(0, 1) });
    mockApi({
      ...session,
      ...trendList([
        one,
        trendItem({
          postId: 'p2',
          title: 'Copy the pig',
          done: true,
          accounts: trendItem().accounts.map((account) => ({
            ...account,
            variantId: `${account.variantId}-2`,
            posted: true,
            postedAt: '2026-12-12T10:00:00.000Z',
          })),
        }),
      ]),
      'POST /variants/v-ig/mark-posted': { status: 200, body: { post: postDto() } },
    });
    renderApp('/trends');
    const done = await screen.findByText('Done (1)', { selector: 'summary' });
    expect(done.closest('details')).not.toHaveAttribute('open');
    await user.click(screen.getByRole('button', { name: 'Mark as posted: Instagram @wellyboot' }));
    expect(await screen.findByText('Done (2)', { selector: 'summary' })).toBeInTheDocument();
    expect(screen.getByText('Every trend has been posted.')).toBeInTheDocument();
    await user.click(screen.getByText('Done (2)', { selector: 'summary' }));
    const posted = screen.getByRole('list', { name: 'Trends posted' });
    expect(within(posted).getAllByRole('heading', { level: 2 })).toHaveLength(2);
  });

  it('has a step-by-step runbook, closed until asked for', async () => {
    mockApi({ ...session, ...trendList([]) });
    renderApp('/trends');
    const summary = await screen.findByText('Step by step: how to post a trend');
    const runbook = summary.closest('details') as HTMLElement;
    expect(runbook).not.toHaveAttribute('open');
    await userEvent.click(summary);
    expect(runbook).toHaveAttribute('open');
    const steps = within(runbook);
    expect(
      steps.getByRole('heading', { name: 'Part 1. Game-footage trends (Wellyboot Games only)' }),
    ).toBeInTheDocument();
    expect(
      steps.getByRole('heading', { name: 'Part 2. Post a trend (every trend)' }),
    ).toBeInTheDocument();
    expect(steps.getByText('python trend_build.py --game')).toBeInTheDocument();
  });

  it('shows an error when the list cannot be read', async () => {
    mockApi({
      ...session,
      'GET /trends': errorReply(500, 'internal_error', 'Something went wrong.'),
    });
    renderApp('/trends');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
  });
});

describe('the posts list', () => {
  it('tags a trend post', async () => {
    mockApi({
      ...session,
      'GET /posts': {
        status: 200,
        body: {
          posts: [listItem(postDto({ title: 'Copy the pig', kind: 'trend' }))],
          hiddenPast: 0,
        },
      },
    });
    renderApp('/posts');
    expect(await screen.findByText('Trend')).toHaveClass('post-kind-tag');
  });
});

function composerRoutes() {
  return {
    ...session,
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': {
      status: 200,
      body: {
        accounts: [
          accountDto({ id: IG, brandId: ALPHA, handle: 'alpha_ig' }),
          accountDto({ id: X, brandId: ALPHA, platform: 'x', handle: 'alpha_x' }),
        ],
      },
    },
    'GET /workspaces/w1/campaigns': {
      status: 200,
      body: { campaigns: [campaignDto({ brandId: ALPHA })] },
    },
  };
}

describe('the Trend switch in the composer', () => {
  it('asks first, then saves the post as a trend with its sound, and hides the times', async () => {
    const user = userEvent.setup();
    const saved = postDto({
      id: 'p7',
      brandId: ALPHA,
      approvalState: 'awaiting_approval',
      variants: [
        variantDto({
          id: 'v-x',
          socialAccountId: X,
          platform: 'x',
          handle: 'alpha_x',
          plannedAt: '2099-07-01T08:30:00.000Z',
        }),
      ],
    });
    const trend = postDto({
      ...saved,
      kind: 'trend',
      approvalState: 'not_needed',
      variants: [variantDto({ ...saved.variants[0], plannedAt: null, publishMode: 'manual' })],
    });
    const { calls } = mockApi({
      ...composerRoutes(),
      'GET /posts/p7': { status: 200, body: { post: saved } },
      'PUT /posts/p7': { status: 200, body: { post: trend } },
    });
    renderApp('/posts/p7');
    const toggle = await screen.findByRole('switch', { name: 'Trend' });
    await user.click(toggle);
    expect(screen.getByText(MAKE_TREND_CONFIRMATION)).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Make it a trend' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    const body = calls.find((call) => call.method === 'PUT')?.body as Record<string, unknown>;
    expect(body).toMatchObject({ kind: 'trend' });
    expect(body).not.toHaveProperty('holdForApproval');
    expect(body.variants).toEqual([{ socialAccountId: X, caption: '', scheduledAt: null }]);
    expect((await screen.findAllByText(/Post it by hand from/)).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Sound to use (optional)')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'At a set time' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save trend' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save and post now' })).not.toBeInTheDocument();
  });

  it('cancels without changing anything', async () => {
    const user = userEvent.setup();
    const saved = postDto({ id: 'p8', brandId: ALPHA, variants: [] });
    const { calls } = mockApi({
      ...composerRoutes(),
      'GET /posts/p8': { status: 200, body: { post: saved } },
    });
    renderApp('/posts/p8');
    await user.click(await screen.findByRole('switch', { name: 'Trend' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('switch', { name: 'Trend' })).not.toBeChecked();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('cannot be switched on once the app has published the post', async () => {
    const saved = postDto({
      id: 'p9',
      brandId: ALPHA,
      variants: [
        variantDto({
          socialAccountId: IG,
          status: 'published',
          externalPostId: 'ig-1',
          publishedAt: '2026-12-01T10:00:00.000Z',
        }),
      ],
    });
    mockApi({ ...composerRoutes(), 'GET /posts/p9': { status: 200, body: { post: saved } } });
    renderApp('/posts/p9');
    const toggle = await screen.findByRole('switch', { name: 'Trend' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription(/The app has published this post/);
  });

  it('makes a new post a trend with its sound and use-by date, without asking', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...composerRoutes(),
      'POST /workspaces/w1/posts': {
        status: 201,
        body: { post: postDto({ id: 'p10', kind: 'trend', brandId: ALPHA, variants: [] }) },
      },
      'GET /posts/p10': {
        status: 200,
        body: { post: postDto({ id: 'p10', kind: 'trend', brandId: ALPHA, variants: [] }) },
      },
    });
    renderApp('/posts/new');
    await user.click(await screen.findByRole('switch', { name: 'Trend' }));
    await user.type(screen.getByLabelText('Sound to use (optional)'), 'Copy the pig sound');
    await user.type(screen.getByLabelText('Use by (optional)'), '2099-02-01');
    await user.click(screen.getByRole('button', { name: 'Save trend' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      kind: 'trend',
      trendSound: 'Copy the pig sound',
      trendUseBy: '2099-02-01',
    });
  });
});
