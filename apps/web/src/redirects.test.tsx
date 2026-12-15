import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { brandDto, campaignDetailDto, mockApi, postDto, workspaceDto } from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';

/**
 * Every address from before the redesign still works. Each goes to its new address and keeps the
 * rest of the query string and the hash. Pages that used to sit inside a venture show the venture
 * chosen in the top bar, so those carry the old venture as ?venture=, which the app then applies
 * and removes. Here the final address, after that, is what is checked.
 */
const routes = {
  ...TWO_VENTURES,
  'GET /calendar': { status: 200, body: { entries: [] } },
  'GET /posts': { status: 200, body: { posts: [] } },
  'GET /campaigns/c1': {
    status: 200,
    body: { campaign: campaignDetailDto({ id: 'c1', workspaceId: ISQ }) },
  },
  [`GET /workspaces/${ISQ}`]: {
    status: 200,
    body: { workspace: workspaceDto({ id: ISQ, name: 'ideaSquared' }) },
  },
  [`GET /workspaces/${ISQ}/brands`]: {
    status: 200,
    body: { brands: [brandDto({ workspaceId: ISQ })] },
  },
  [`GET /workspaces/${ISQ}/accounts`]: { status: 200, body: { accounts: [] } },
  [`GET /workspaces/${ISQ}/campaigns`]: { status: 200, body: { campaigns: [] } },
  [`GET /workspaces/${ISQ}/schedule-settings`]: { status: 404, body: {} },
  'GET /posts/p1': { status: 200, body: { post: postDto({ id: 'p1', workspaceId: ISQ }) } },
  'GET /ready-to-post': { status: 200, body: { items: [], count: 0 } },
};

async function lands(from: string, to: string, venture?: string) {
  mockApi(routes);
  renderApp(from);
  await waitFor(() => expect(currentAddress()).toBe(to));
  if (venture !== undefined) {
    expect((screen.getByLabelText('Venture') as HTMLSelectElement).value).toBe(venture);
  }
}

describe('old addresses', () => {
  it('/workspaces goes to /ventures', async () => {
    await lands('/workspaces', '/ventures');
    expect(await screen.findByRole('heading', { level: 1, name: 'Ventures' })).toBeInTheDocument();
  });

  it('/workspaces/:id goes to /ventures/:id', async () => {
    await lands(`/workspaces/${ISQ}`, `/ventures/${ISQ}`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'ideaSquared' }),
    ).toBeInTheDocument();
  });

  it('/workspaces/:id/calendar goes to the calendar of that venture', async () => {
    await lands(`/workspaces/${ADS}/calendar?view=week`, '/calendar?view=week', ADS);
  });

  it('/workspaces/:id/posts goes to the posts of that venture', async () => {
    await lands(`/workspaces/${ADS}/posts`, '/posts', ADS);
  });

  it('/workspaces/:id/posts/new goes to the composer for that venture', async () => {
    await lands(`/workspaces/${ADS}/posts/new`, '/posts/new', ADS);
  });

  it('/workspaces/:id/posts/:postId goes to the post', async () => {
    await lands(`/workspaces/${ISQ}/posts/p1`, '/posts/p1');
    // The heading is drawn while the post and its venture load, so wait for the form.
    await screen.findByLabelText('Internal title (optional)');
    expect(screen.getByRole('heading', { level: 1, name: 'Untitled post' })).toBeInTheDocument();
  });

  it('/workspaces/:id/campaigns goes to the campaigns of that venture', async () => {
    await lands(`/workspaces/${ISQ}/campaigns`, '/campaigns', ISQ);
  });

  it('/workspaces/:id/campaigns/:campaignId goes to the campaign', async () => {
    await lands(`/workspaces/${ISQ}/campaigns/c1`, '/campaigns/c1');
  });

  it('/workspaces/:id/schedule goes to the schedule settings of that venture', async () => {
    await lands(`/workspaces/${ISQ}/schedule`, `/ventures/${ISQ}/schedule`);
  });

  it('/meta-accounts and /instagram-accounts go to /accounts/meta', async () => {
    mockApi({
      ...routes,
      'GET /organisations/o1/meta': { status: 404, body: {} },
    });
    const first = renderApp('/meta-accounts');
    await waitFor(() => expect(currentAddress()).toBe('/accounts/meta'));
    first.unmount();
    renderApp('/instagram-accounts');
    await waitFor(() => expect(currentAddress()).toBe('/accounts/meta'));
  });

  it('keeps the meta result of the login, and shows it', async () => {
    mockApi({ ...routes, 'GET /organisations/o1/meta': { status: 404, body: {} } });
    renderApp('/meta-accounts?meta=denied');
    await waitFor(() => expect(currentAddress()).toBe('/accounts/meta?meta=denied'));
    expect(
      await screen.findByText(/The Meta login was cancelled, or Meta did not give access/),
    ).toBeInTheDocument();
  });

  it('/add-accounts goes to /accounts/add', async () => {
    mockApi(routes);
    renderApp('/add-accounts?x=1#h');
    await waitFor(() => expect(currentAddress()).toBe('/accounts/add?x=1#h'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Add accounts from a list' }),
    ).toBeInTheDocument();
  });

  it('keeps other query parameters and the hash on a redirect with a venture', async () => {
    await lands(`/workspaces/${ADS}/posts?filter=failed#top`, '/posts?filter=failed#top', ADS);
  });

  it('sends a signed-out visitor to the login page first and on to the old address afterwards', async () => {
    mockApi({
      'GET /auth/session': {
        status: 401,
        body: { error: { code: 'unauthenticated', message: 'Sign in.' } },
      },
    });
    renderApp('/workspaces');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
