import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, postListItemDto, variantDto } from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';
import type { RecordedCall } from './test/mockApi.js';

function postRequests(calls: readonly RecordedCall[]): string[] {
  return calls.filter((call) => call.path.startsWith('/posts')).map((call) => call.path);
}

const failedPost = postListItemDto({
  id: 'p1',
  title: 'Sunday sale',
  workspaceId: ISQ,
  workspaceName: 'ideaSquared',
  brandName: 'ideaSquared',
  variants: [variantDto({ status: 'failed', failureReason: 'Rejected.', failureKind: 'rejected' })],
});
const otherPost = postListItemDto({
  id: 'p2',
  title: 'Biscuit',
  workspaceId: ADS,
  workspaceName: 'AdoptDontShop',
  workspaceTimezone: 'America/New_York',
  brandName: 'AdoptDontShop',
  variants: [
    variantDto({
      id: 'v2',
      status: 'scheduled',
      scheduledAt: '2027-07-01T14:30:00.000Z',
    }),
  ],
});

describe('the Posts page', () => {
  it('lists every venture’s posts with the venture on each row and each post’s own time zone', async () => {
    const { calls } = mockApi({
      ...TWO_VENTURES,
      'GET /posts': { status: 200, body: { posts: [failedPost, otherPost] } },
    });
    renderApp('/posts');
    expect(await screen.findByRole('link', { name: 'Biscuit' })).toHaveAttribute(
      'href',
      '/posts/p2',
    );
    expect(screen.getByRole('link', { name: 'Sunday sale' })).toHaveAttribute('href', '/posts/p1');
    expect(screen.getByText('Venture: ideaSquared · Brand: ideaSquared')).toBeInTheDocument();
    expect(screen.getByText('Venture: AdoptDontShop · Brand: AdoptDontShop')).toBeInTheDocument();
    // 14:30 UTC in July is 10:30 in New York.
    expect(
      screen.getByText('@alpha_ig (Instagram), Scheduled, 1 Jul 2027, 10:30 (America/New_York)'),
    ).toBeInTheDocument();
    expect(postRequests(calls)).toEqual(['/posts']);
  });

  it('has a Show filter whose choices are the contract’s filters', async () => {
    mockApi({ ...TWO_VENTURES, 'GET /posts': { status: 200, body: { posts: [] } } });
    renderApp('/posts');
    const select = await screen.findByLabelText('Show');
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'All posts',
      'Failed',
      'Unknown result',
      'Draft',
      'Scheduled',
      'Ready to post',
      'Publishing',
      'Published',
      'Cancelled',
      'Deleted',
    ]);
  });

  it('takes the filter from the address and asks the API for it, so links from Needs you work', async () => {
    const { calls } = mockApi({
      ...TWO_VENTURES,
      'GET /posts': { status: 200, body: { posts: [failedPost] } },
    });
    renderApp('/posts?filter=unknown_result');
    await screen.findByRole('link', { name: 'Sunday sale' });
    expect(screen.getByLabelText('Show')).toHaveValue('unknown_result');
    expect(postRequests(calls)).toEqual(['/posts?filter=unknown_result']);
  });

  it('puts a chosen filter in the address and asks again', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...TWO_VENTURES,
      'GET /posts': { status: 200, body: { posts: [failedPost] } },
    });
    renderApp('/posts');
    await user.selectOptions(await screen.findByLabelText('Show'), 'failed');
    expect(currentAddress()).toBe('/posts?filter=failed');
    await waitFor(() => expect(postRequests(calls)).toContain('/posts?filter=failed'));
    await user.selectOptions(screen.getByLabelText('Show'), '');
    expect(currentAddress()).toBe('/posts');
  });

  it('ignores a filter it does not know', async () => {
    const { calls } = mockApi({
      ...TWO_VENTURES,
      'GET /posts': { status: 200, body: { posts: [] } },
    });
    renderApp('/posts?filter=nonsense');
    await screen.findByText('There are no posts yet.');
    expect(screen.getByLabelText('Show')).toHaveValue('');
    expect(postRequests(calls)).toEqual(['/posts']);
  });

  it('combines the filter with the chosen venture', async () => {
    const { calls } = mockApi({
      ...TWO_VENTURES,
      'GET /posts': { status: 200, body: { posts: [] } },
    });
    renderApp(`/posts?filter=failed&venture=${ADS}`);
    await screen.findByText('No failed posts in AdoptDontShop.');
    expect(postRequests(calls)).toEqual([`/posts?workspaceId=${ADS}&filter=failed`]);
  });

  it('says exactly which filter and venture found nothing, and offers to show all posts', async () => {
    const user = userEvent.setup();
    mockApi({
      ...TWO_VENTURES,
      'GET /posts': (call) =>
        call.path.includes('filter=')
          ? { status: 200, body: { posts: [] } }
          : { status: 200, body: { posts: [otherPost] } },
    });
    renderApp('/posts?filter=failed');
    expect(await screen.findByText('No failed posts in any venture.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all posts' }));
    expect(await screen.findByRole('link', { name: 'Biscuit' })).toBeInTheDocument();
    expect(currentAddress()).toBe('/posts');
  });

  it('words each filter’s empty state in plain words', async () => {
    mockApi({ ...TWO_VENTURES, 'GET /posts': { status: 200, body: { posts: [] } } });
    renderApp('/posts?filter=unknown_result');
    expect(
      await screen.findByText('No posts with an unknown result in any venture.'),
    ).toBeInTheDocument();
  });

  it('says when a venture has no posts at all', async () => {
    mockApi({ ...TWO_VENTURES, 'GET /posts': { status: 200, body: { posts: [] } } });
    renderApp(`/posts?venture=${ISQ}`);
    expect(await screen.findByText('ideaSquared has no posts yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show all posts' })).not.toBeInTheDocument();
  });

  it('keeps the campaign and approval filters, made from the posts shown', async () => {
    const user = userEvent.setup();
    mockApi({
      ...TWO_VENTURES,
      'GET /posts': {
        status: 200,
        body: {
          posts: [
            postListItemDto({ id: 'p1', title: 'In it', campaignId: 'c1', campaignName: 'Spring' }),
            postListItemDto({ id: 'p2', title: 'Loose' }),
          ],
        },
      },
    });
    renderApp('/posts');
    await screen.findByRole('link', { name: 'Loose' });
    await user.selectOptions(screen.getByLabelText('Campaign'), 'Spring');
    expect(screen.queryByRole('link', { name: 'Loose' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'In it' })).toBeInTheDocument();
  });

  it('shows an error without hiding the filter', async () => {
    mockApi({
      ...TWO_VENTURES,
      'GET /posts': {
        status: 500,
        body: { error: { code: 'internal_error', message: 'Posts are not available.' } },
      },
    });
    renderApp('/posts');
    expect(await screen.findByText('Posts are not available.')).toBeInTheDocument();
    expect(screen.getByLabelText('Show')).toBeInTheDocument();
  });
});

describe('searching and filtering the loaded posts', () => {
  const posts = [
    postListItemDto({
      id: 'p1',
      title: 'Spring sale',
      postCode: 'ISQ-001',
      brandId: 'b1',
      brandName: 'Alpha',
      variants: [variantDto({ id: 'v1', platform: 'instagram', caption: 'Fresh arrivals' })],
    }),
    postListItemDto({
      id: 'p2',
      title: 'Hiring',
      brandId: 'b2',
      brandName: 'Beta',
      campaignId: 'c1',
      campaignName: 'Autumn push',
      variants: [variantDto({ id: 'v2', platform: 'linkedin', handle: 'beta-li' })],
    }),
  ];
  const routes = { ...TWO_VENTURES, 'GET /posts': { status: 200, body: { posts } } };

  it('searches title, code, caption, account, brand and campaign without a new request', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes);
    renderApp('/posts');
    await screen.findByRole('link', { name: 'Hiring' });
    expect(screen.getByRole('status')).toHaveTextContent('2 posts');
    const search = screen.getByRole('searchbox', { name: 'Search posts' });
    for (const [text, kept] of [
      ['SPRING', 'Spring sale'],
      ['isq-001', 'Spring sale'],
      ['arrivals', 'Spring sale'],
      ['beta-li', 'Hiring'],
      ['beta', 'Hiring'],
      ['autumn', 'Hiring'],
    ] as const) {
      await user.clear(search);
      await user.type(search, text);
      expect(screen.getByRole('status')).toHaveTextContent('1 post');
      expect(screen.getByRole('link', { name: kept })).toBeInTheDocument();
    }
    expect(currentAddress()).toBe('/posts?q=autumn');
    expect(postRequests(calls)).toEqual(['/posts']);
    await user.clear(search);
    await user.type(search, 'nothing like this');
    expect(screen.getByRole('status')).toHaveTextContent('No posts match these filters.');
  });

  it('filters by platform and by brand, keeps them in the address and clears them', async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderApp('/posts?platform=linkedin');
    await screen.findByRole('link', { name: 'Hiring' });
    expect(screen.queryByRole('link', { name: 'Spring sale' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Platform')).toHaveValue('linkedin');
    await user.selectOptions(screen.getByLabelText('Platform'), '');
    await user.selectOptions(screen.getByLabelText('Brand'), 'Alpha');
    expect(currentAddress()).toBe('/posts?brand=b1');
    expect(screen.queryByRole('link', { name: 'Hiring' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(currentAddress()).toBe('/posts');
    expect(screen.getByRole('status')).toHaveTextContent('2 posts');
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('shows the Brand filter only when the posts have more than one brand', async () => {
    mockApi({
      ...TWO_VENTURES,
      'GET /posts': { status: 200, body: { posts: [posts[0]] } },
    });
    renderApp('/posts');
    await screen.findByRole('link', { name: 'Spring sale' });
    expect(screen.queryByLabelText('Brand')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Platform')).toBeInTheDocument();
  });
});
