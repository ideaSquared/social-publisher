import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ResultItemDto } from '@sp/contracts';
import { errorReply, mockApi } from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, renderApp } from './test/helpers.js';

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

const item = (overrides: Partial<ResultItemDto>): ResultItemDto => ({
  variantId: 'v1',
  postId: 'p1',
  workspaceId: ISQ,
  brandName: 'ideaSquared',
  platform: 'tiktok',
  handle: 'ideasquared',
  title: 'The hens',
  publishedAt: daysAgo(10),
  externalUrl: null,
  canManage: true,
  result: null,
  ...overrides,
});

const results = (...items: ResultItemDto[]) => ({
  ...TWO_VENTURES,
  'GET /results': { status: 200, body: { items } },
});

const row = async (title: string) =>
  within((await screen.findByRole('link', { name: title })).closest('li') as HTMLElement);

describe('the Results page', () => {
  it('asks for posts that have been live for a week, and keeps newer ones folded', async () => {
    mockApi(
      results(item({}), item({ variantId: 'v2', title: 'The duck', publishedAt: daysAgo(2) })),
    );
    renderApp('/results');
    expect(await screen.findByRole('heading', { name: 'To fill in (1)' })).toBeInTheDocument();
    expect(screen.getByText('Live for less than 7 days (1)')).toBeInTheDocument();
  });

  it('saves the numbers and moves the post to Filled in', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...results(item({})),
      'PUT /variants/v1/result': {
        status: 200,
        body: { result: { views: 12345, watchedPercent: 41.5, readAt: daysAgo(0) } },
      },
    });
    renderApp('/results');
    const hens = await row('The hens');
    await user.type(hens.getByLabelText('Views'), '12,345');
    await user.type(hens.getByLabelText(/Watched to the end/), '41.5%');
    await user.click(hens.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Filled in (1)' })).toBeInTheDocument();
    expect(screen.getByText(/12,345 views, 41.5% watched to the end/)).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      views: 12345,
      watchedPercent: 41.5,
    });
  });

  it('refuses words and shortened numbers without sending them', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(results(item({})));
    renderApp('/results');
    const hens = await row('The hens');
    await user.type(hens.getByLabelText('Views'), '1.2K');
    await user.type(hens.getByLabelText(/Watched to the end/), '140');
    await user.click(hens.getByRole('button', { name: 'Save' }));
    expect(hens.getAllByRole('alert')).toHaveLength(2);
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('keeps what was typed when saving fails', async () => {
    const user = userEvent.setup();
    mockApi({
      ...results(item({})),
      'PUT /variants/v1/result': errorReply(500, 'internal_error', 'Not now.'),
    });
    renderApp('/results');
    const hens = await row('The hens');
    await user.type(hens.getByLabelText('Views'), '7');
    await user.click(hens.getByRole('button', { name: 'Save' }));
    expect(await hens.findByRole('alert')).toHaveTextContent('Not now.');
    expect(hens.getByLabelText('Views')).toHaveValue('7');
  });

  it('shows only the chosen venture, and no form to somebody who cannot save', async () => {
    mockApi(
      results(
        item({ canManage: false }),
        item({ variantId: 'v2', title: 'The cat', workspaceId: ADS }),
      ),
    );
    renderApp(`/results?venture=${ISQ}`);
    const hens = await row('The hens');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'The cat' })).toBeNull());
    expect(hens.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
