import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accountDto, brandDto, campaignDto, mockApi, postDto } from './test/mockApi.js';
import { ADS, ISQ, SESSION, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';
import { ads, isq } from './test/helpers.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';
const BETA = '7c1d2c3e-1111-4222-8333-444455556602';
const alpha = brandDto({ id: ALPHA, workspaceId: ISQ, name: 'Alpha' });
const beta = brandDto({ id: BETA, workspaceId: ISQ, name: 'Beta', slug: 'beta' });

function ventureRoutes(id: string, brands: ReturnType<typeof brandDto>[]) {
  return {
    [`GET /workspaces/${id}`]: { status: 200, body: { workspace: id === ISQ ? isq : ads } },
    [`GET /workspaces/${id}/brands`]: { status: 200, body: { brands } },
    [`GET /workspaces/${id}/accounts`]: {
      status: 200,
      body: {
        accounts: [accountDto({ id: 'acc1', workspaceId: id, brandId: ALPHA, handle: 'alpha_ig' })],
      },
    },
    [`GET /workspaces/${id}/campaigns`]: { status: 200, body: { campaigns: [] } },
  };
}

describe('the composer and the brand', () => {
  it('selects the brand when the venture has exactly one', async () => {
    mockApi({ ...TWO_VENTURES, ...ventureRoutes(ISQ, [alpha]) });
    renderApp(`/posts/new?venture=${ISQ}`);
    const select = await screen.findByLabelText('Brand');
    expect(select).toHaveValue(ALPHA);
    expect(await screen.findByLabelText(/@alpha_ig/)).toBeInTheDocument();
  });

  it('selects no brand when there are several, never the first by name', async () => {
    mockApi({ ...TWO_VENTURES, ...ventureRoutes(ISQ, [alpha, beta]) });
    renderApp(`/posts/new?venture=${ISQ}`);
    const select = await screen.findByLabelText('Brand');
    expect(select).toHaveValue('');
    expect(within(select).getByRole('option', { name: 'Choose a brand' })).toBeDisabled();
    expect(screen.getByText('Choose a brand to see its accounts.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/@alpha_ig/)).not.toBeInTheDocument();
  });

  it('refuses to save without a brand, says so on the field and sends nothing', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ ...TWO_VENTURES, ...ventureRoutes(ISQ, [alpha, beta]) });
    renderApp(`/posts/new?venture=${ISQ}`);
    await screen.findByLabelText('Brand');
    const save = screen.getByRole('button', { name: 'Save draft' });
    expect(save).toBeEnabled();
    await user.click(save);
    const select = screen.getByLabelText('Brand');
    expect(select).toHaveAccessibleDescription(/Choose a brand\./);
    // The summary at the top takes focus, and its link moves focus to the field.
    await user.click(screen.getByRole('link', { name: 'Brand: Choose a brand.' }));
    expect(select).toHaveFocus();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('uses the chosen venture and shows its name with a way to change it', async () => {
    mockApi({ ...TWO_VENTURES, ...ventureRoutes(ADS, [alpha]) });
    renderApp(`/posts/new?venture=${ADS}`);
    expect(await screen.findByRole('button', { name: 'Change venture' })).toBeInTheDocument();
    expect(screen.getByText('AdoptDontShop', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to posts' })).toHaveAttribute('href', '/posts');
    await waitFor(() => expect(currentAddress()).toBe('/posts/new'));
  });

  it('goes straight to the composer when the user sees one venture only', async () => {
    mockApi({
      ...SESSION,
      ...ventureRoutes(ISQ, [alpha]),
      'GET /workspaces': { status: 200, body: { workspaces: [isq] } },
    });
    renderApp('/posts/new');
    expect(await screen.findByLabelText('Brand')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change venture' })).not.toBeInTheDocument();
  });

  it('asks which venture first when it is not clear, with no default', async () => {
    const user = userEvent.setup();
    mockApi({ ...TWO_VENTURES, ...ventureRoutes(ISQ, [alpha]), ...ventureRoutes(ADS, [alpha]) });
    renderApp('/posts/new');
    expect(await screen.findByRole('heading', { level: 1, name: 'New post' })).toBeInTheDocument();
    const select = await screen.findByLabelText('Which venture is this post for?');
    expect(select).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(select).toHaveAccessibleDescription(/Choose a venture\./);
    await user.selectOptions(select, 'AdoptDontShop');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByLabelText('Brand')).toBeInTheDocument();
    expect(screen.getByText('AdoptDontShop', { selector: 'strong' })).toBeInTheDocument();
    // The switcher in the top bar is not changed by this.
    expect(screen.getByLabelText('Venture')).toHaveValue('');
  });

  it('lets a new post change its venture', async () => {
    const user = userEvent.setup();
    mockApi({ ...TWO_VENTURES, ...ventureRoutes(ISQ, [alpha]), ...ventureRoutes(ADS, [alpha]) });
    renderApp(`/posts/new?venture=${ISQ}`);
    await user.click(await screen.findByRole('button', { name: 'Change venture' }));
    expect(await screen.findByLabelText('Which venture is this post for?')).toBeInTheDocument();
  });

  it('keeps the saved brand of an existing post', async () => {
    mockApi({
      ...TWO_VENTURES,
      ...ventureRoutes(ISQ, [alpha, beta]),
      'GET /posts/p1': {
        status: 200,
        body: { post: postDto({ id: 'p1', workspaceId: ISQ, brandId: BETA, brandName: 'Beta' }) },
      },
    });
    renderApp('/posts/p1');
    expect(await screen.findByText('Brand: Beta')).toBeInTheDocument();
  });
});

describe('a new campaign and the brand', () => {
  const campaignRoutes = (brands: ReturnType<typeof brandDto>[]) => ({
    ...TWO_VENTURES,
    ...ventureRoutes(ISQ, brands),
    ...ventureRoutes(ADS, [alpha]),
    'POST /workspaces/3e1d2c3e-1111-4222-8333-444455556601/campaigns': {
      status: 201,
      body: { campaign: campaignDto() },
    },
  });

  it('selects the only brand, and none when there are several', async () => {
    const first = (mockApi(campaignRoutes([alpha])), renderApp(`/campaigns?venture=${ISQ}`));
    const form = await screen.findByRole('form', { name: 'New campaign' });
    expect(within(form).getByLabelText('Brand')).toHaveValue(ALPHA);
    first.unmount();
    mockApi(campaignRoutes([alpha, beta]));
    renderApp(`/campaigns?venture=${ISQ}`);
    const form2 = await screen.findByRole('form', { name: 'New campaign' });
    expect(within(form2).getByLabelText('Brand')).toHaveValue('');
  });

  it('refuses to add without a brand', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(campaignRoutes([alpha, beta]));
    renderApp(`/campaigns?venture=${ISQ}`);
    const form = await screen.findByRole('form', { name: 'New campaign' });
    await user.type(within(form).getByLabelText('Name'), 'Launch');
    await user.click(within(form).getByRole('button', { name: 'Add campaign' }));
    expect(within(form).getByLabelText('Brand')).toHaveAccessibleDescription(/Choose a brand\./);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('needs a venture to be chosen first when All ventures is shown and there are several', async () => {
    const user = userEvent.setup();
    mockApi(campaignRoutes([alpha]));
    renderApp('/campaigns');
    await screen.findByRole('heading', { level: 2, name: 'New campaign' });
    const picker = within(screen.getByRole('main')).getByLabelText('Venture');
    expect(picker).toHaveValue('');
    expect(screen.queryByRole('form', { name: 'New campaign' })).not.toBeInTheDocument();
    await user.selectOptions(picker, 'ideaSquared');
    expect(await screen.findByRole('form', { name: 'New campaign' })).toBeInTheDocument();
  });

  it('groups campaigns under each venture’s name', async () => {
    mockApi({
      ...campaignRoutes([alpha]),
      [`GET /workspaces/${ISQ}/campaigns`]: {
        status: 200,
        body: { campaigns: [campaignDto({ id: 'c1', name: 'Spring' })] },
      },
    });
    renderApp('/campaigns');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'ideaSquared' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'AdoptDontShop' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Spring' })).toHaveAttribute('href', '/campaigns/c1');
    expect(screen.getByText('AdoptDontShop has no campaigns yet.')).toBeInTheDocument();
  });
});
