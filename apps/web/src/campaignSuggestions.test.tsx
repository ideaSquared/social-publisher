import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { CampaignSuggestionDto } from '@sp/contracts';
import { App } from './App.js';
import {
  accountDto,
  brandDto,
  campaignDto,
  errorReply,
  mockApi,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

const ALPHA = '7c1d2c3e-1111-4222-8333-444455556601';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function workspaceRoutes(canManage = true) {
  return {
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto({ canManage }) } },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: [brandDto({ id: ALPHA, name: 'Alpha' })] },
    },
    'GET /workspaces/w1/accounts': {
      status: 200,
      body: { accounts: [accountDto({ id: 'a1', brandId: ALPHA })] },
    },
  };
}

function suggestion(overrides: Partial<CampaignSuggestionDto> = {}): CampaignSuggestionDto {
  return {
    id: 's1',
    key: 'SUG-1',
    state: 'suggested',
    workspaceId: 'w1',
    workspaceName: 'Main workspace',
    brandId: ALPHA,
    brandName: 'Alpha',
    name: 'Autumn renewals',
    goal: 'Get more renewals',
    audience: 'Existing landlords',
    callToAction: 'Renew today',
    startDate: '2099-09-01',
    endDate: '2099-09-30',
    reason: 'Renewals dipped last autumn.',
    sources: [{ claim: 'Renewals fell 12%', source: 'Internal report, October' }],
    campaignId: null,
    canManage: true,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const NOTHING = { status: 200, body: { campaigns: [] } };

describe('suggested campaigns on the Campaigns screen', () => {
  it('shows each suggestion with its details, reason and a Claim and Source table', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': NOTHING,
      'GET /campaign-suggestions': { status: 200, body: { suggestions: [suggestion()] } },
    });
    renderApp('/campaigns');
    const section = await screen.findByRole('region', { name: 'Suggested campaigns' });
    expect(
      within(section).getByRole('heading', { name: 'Suggested campaigns' }),
    ).toBeInTheDocument();
    expect(
      within(section).getByText(
        'These come from the weekly drafting task. Nothing is created until you choose "Review and create".',
      ),
    ).toBeInTheDocument();
    expect(within(section).getByRole('heading', { name: 'Autumn renewals' })).toBeInTheDocument();
    for (const text of [
      'Alpha',
      'Get more renewals',
      'Existing landlords',
      'Renew today',
      '1 to 30 September 2099',
      'Renewals dipped last autumn.',
    ]) {
      expect(within(section).getByText(text)).toBeInTheDocument();
    }
    const table = within(section).getByRole('table', { name: 'Sources for Autumn renewals' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Claim', 'Source']);
    expect(within(table).getByText('Renewals fell 12%')).toBeInTheDocument();
    expect(within(table).getByText('Internal report, October')).toBeInTheDocument();
    expect(
      within(section).getByRole('button', { name: 'Review and create Autumn renewals' }),
    ).toBeInTheDocument();
    expect(
      within(section).getByRole('button', { name: 'Dismiss Autumn renewals' }),
    ).toBeInTheDocument();
  });

  it('sits above the list of campaigns', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': {
        status: 200,
        body: { campaigns: [campaignDto({ name: 'Existing one' })] },
      },
      'GET /campaign-suggestions': { status: 200, body: { suggestions: [suggestion()] } },
    });
    renderApp('/campaigns');
    const heading = await screen.findByRole('heading', { name: 'Suggested campaigns' });
    const link = await screen.findByRole('link', { name: 'Existing one' });
    expect(heading.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is not shown when there are no suggestions', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [campaignDto()] } },
      'GET /campaign-suggestions': { status: 200, body: { suggestions: [] } },
    });
    renderApp('/campaigns');
    await screen.findByRole('link', { name: 'Spring launch' });
    expect(screen.queryByRole('heading', { name: 'Suggested campaigns' })).not.toBeInTheDocument();
    expect(screen.queryByText(/weekly drafting task/)).not.toBeInTheDocument();
  });

  it('leaves out suggestions for a venture that is not shown', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': NOTHING,
      'GET /campaign-suggestions': {
        status: 200,
        body: { suggestions: [suggestion({ workspaceId: 'w9', name: 'Elsewhere' })] },
      },
    });
    renderApp('/campaigns');
    await screen.findByText('Main workspace has no campaigns yet.');
    expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument();
  });

  it('says so when they cannot be loaded, and still shows the campaigns', async () => {
    mockApi({
      ...workspaceRoutes(),
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [campaignDto()] } },
      'GET /campaign-suggestions': errorReply(500, 'internal_error', 'Try again later.'),
    });
    renderApp('/campaigns');
    expect(await screen.findByRole('link', { name: 'Spring launch' })).toBeInTheDocument();
    const alert = await screen.findByText(/Suggested campaigns could not be loaded/);
    expect(alert).toHaveTextContent('Try again later.');
  });

  it('says no dates were suggested, and has no buttons for someone who cannot manage campaigns', async () => {
    mockApi({
      ...workspaceRoutes(false),
      'GET /workspaces/w1/campaigns': NOTHING,
      'GET /campaign-suggestions': {
        status: 200,
        body: {
          suggestions: [
            suggestion({ startDate: null, endDate: null, canManage: false, sources: [], goal: '' }),
          ],
        },
      },
    });
    renderApp('/campaigns');
    const section = await screen.findByRole('region', { name: 'Suggested campaigns' });
    expect(
      within(section).getByText('No dates suggested. Enter them when you review it.'),
    ).toBeInTheDocument();
    expect(within(section).getByText('No sources were given.')).toBeInTheDocument();
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });

  describe('Review and create', () => {
    it('opens the campaign form filled in, and saving it sends the edited fields to approve', async () => {
      const user = userEvent.setup();
      let approved = false;
      const { calls } = mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/campaigns': () => ({
          status: 200,
          body: {
            campaigns: approved ? [campaignDto({ id: 'new', name: 'Autumn renewals' })] : [],
          },
        }),
        'GET /campaign-suggestions': () => ({
          status: 200,
          body: { suggestions: approved ? [] : [suggestion()] },
        }),
        'POST /campaign-suggestions/s1/approve': () => {
          approved = true;
          return {
            status: 201,
            body: {
              suggestion: suggestion({ state: 'approved', campaignId: 'new' }),
              campaign: campaignDto({ id: 'new', name: 'Autumn renewals' }),
            },
          };
        },
      });
      renderApp('/campaigns');
      await user.click(
        await screen.findByRole('button', { name: 'Review and create Autumn renewals' }),
      );
      const form = await screen.findByRole('form', {
        name: 'Create campaign from Autumn renewals',
      });
      expect(within(form).getByText('Brand: Alpha')).toBeInTheDocument();
      expect(within(form).getByLabelText('Name')).toHaveValue('Autumn renewals');
      expect(within(form).getByLabelText('Goal (optional)')).toHaveValue('Get more renewals');
      expect(within(form).getByLabelText('Who it is for (optional)')).toHaveValue(
        'Existing landlords',
      );
      expect(within(form).getByLabelText('Main call to action (optional)')).toHaveValue(
        'Renew today',
      );
      expect(within(form).getByLabelText('Start date')).toHaveValue('2099-09-01');
      expect(within(form).getByLabelText('End date')).toHaveValue('2099-09-30');
      // Nothing is sent until it is saved.
      expect(calls.some((call) => call.method === 'POST')).toBe(false);

      const goal = within(form).getByLabelText('Goal (optional)');
      await user.clear(goal);
      await user.type(goal, 'Double the renewals');
      await user.click(within(form).getByRole('button', { name: 'Create campaign' }));

      expect(
        await screen.findByText('Created the campaign "Autumn renewals" from the suggestion.'),
      ).toBeInTheDocument();
      const post = calls.find((call) => call.method === 'POST');
      expect(post?.path).toBe('/campaign-suggestions/s1/approve');
      expect(post?.body).toMatchObject({
        name: 'Autumn renewals',
        goal: 'Double the renewals',
        audience: 'Existing landlords',
        startDate: '2099-09-01',
        endDate: '2099-09-30',
      });
      expect(post?.body).not.toHaveProperty('brandId');
      // The suggestion has gone and the new campaign is in the list.
      expect(await screen.findByRole('link', { name: 'Autumn renewals' })).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Suggested campaigns' }),
      ).not.toBeInTheDocument();
      // The ordinary form for a new campaign was not used.
      expect(
        calls.some((call) => call.method === 'POST' && call.path.includes('/workspaces/')),
      ).toBe(false);
    });

    it('asks for the dates when none were suggested', async () => {
      const user = userEvent.setup();
      mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/campaigns': NOTHING,
        'GET /campaign-suggestions': {
          status: 200,
          body: { suggestions: [suggestion({ startDate: null, endDate: null })] },
        },
      });
      renderApp('/campaigns');
      await user.click(
        await screen.findByRole('button', { name: 'Review and create Autumn renewals' }),
      );
      const form = await screen.findByRole('form', {
        name: 'Create campaign from Autumn renewals',
      });
      await user.click(within(form).getByRole('button', { name: 'Create campaign' }));
      expect(await within(form).findByText('Enter a start date.')).toBeInTheDocument();
      expect(within(form).getByText('Enter an end date.')).toBeInTheDocument();
    });

    it('shows a name that is now taken against the Name field, and keeps the form open', async () => {
      const user = userEvent.setup();
      mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/campaigns': NOTHING,
        'GET /campaign-suggestions': { status: 200, body: { suggestions: [suggestion()] } },
        'POST /campaign-suggestions/s1/approve': errorReply(409, 'conflict', 'Taken.'),
      });
      renderApp('/campaigns');
      await user.click(
        await screen.findByRole('button', { name: 'Review and create Autumn renewals' }),
      );
      const form = await screen.findByRole('form', {
        name: 'Create campaign from Autumn renewals',
      });
      await user.click(within(form).getByRole('button', { name: 'Create campaign' }));
      expect(
        await within(form).findByText('This brand already has a campaign with that name.'),
      ).toBeInTheDocument();
      expect(within(form).getByLabelText('Name')).toHaveValue('Autumn renewals');
    });

    it('closes the form with Cancel and creates nothing', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/campaigns': NOTHING,
        'GET /campaign-suggestions': { status: 200, body: { suggestions: [suggestion()] } },
      });
      renderApp('/campaigns');
      await user.click(
        await screen.findByRole('button', { name: 'Review and create Autumn renewals' }),
      );
      const panel = (await screen.findByRole('form', { name: /Create campaign from/ })).closest(
        '.panel',
      ) as HTMLElement;
      await user.click(within(panel).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('form', { name: /Create campaign from/ })).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Review and create Autumn renewals' }),
      ).toBeInTheDocument();
      expect(calls.some((call) => call.method === 'POST')).toBe(false);
    });
  });

  describe('Dismiss', () => {
    it('asks first, and sends nothing until confirmed', async () => {
      const user = userEvent.setup();
      let dismissed = false;
      const { calls } = mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/campaigns': NOTHING,
        'GET /campaign-suggestions': () => ({
          status: 200,
          body: { suggestions: dismissed ? [] : [suggestion()] },
        }),
        'POST /campaign-suggestions/s1/dismiss': () => {
          dismissed = true;
          return { status: 200, body: { suggestion: suggestion({ state: 'dismissed' }) } };
        },
      });
      renderApp('/campaigns');
      await user.click(await screen.findByRole('button', { name: 'Dismiss Autumn renewals' }));
      const confirm = screen.getByRole('group', { name: 'Confirm dismissing Autumn renewals' });
      expect(confirm).toHaveTextContent(
        'Dismiss the suggestion "Autumn renewals"? No campaign is created, and the weekly drafting task will not suggest this name again for Alpha.',
      );
      expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus();
      expect(calls.some((call) => call.method === 'POST')).toBe(false);

      await user.click(within(confirm).getByRole('button', { name: 'Confirm dismiss' }));
      expect(
        await screen.findByText(
          'Dismissed the suggestion "Autumn renewals". No campaign was created.',
        ),
      ).toBeInTheDocument();
      expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
        '/campaign-suggestions/s1/dismiss',
      ]);
      expect(
        screen.queryByRole('heading', { name: 'Suggested campaigns' }),
      ).not.toBeInTheDocument();
    });

    it('keeps the suggestion when cancelled', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/campaigns': NOTHING,
        'GET /campaign-suggestions': { status: 200, body: { suggestions: [suggestion()] } },
      });
      renderApp('/campaigns');
      await user.click(await screen.findByRole('button', { name: 'Dismiss Autumn renewals' }));
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByRole('button', { name: 'Dismiss Autumn renewals' })).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: /Confirm dismissing/ })).not.toBeInTheDocument();
      expect(calls.some((call) => call.method === 'POST')).toBe(false);
    });

    it('shows an error and keeps the suggestion when dismissing fails', async () => {
      const user = userEvent.setup();
      mockApi({
        ...workspaceRoutes(),
        'GET /workspaces/w1/campaigns': NOTHING,
        'GET /campaign-suggestions': { status: 200, body: { suggestions: [suggestion()] } },
        'POST /campaign-suggestions/s1/dismiss': errorReply(
          409,
          'conflict',
          'This suggestion has already been approved.',
        ),
      });
      renderApp('/campaigns');
      await user.click(await screen.findByRole('button', { name: 'Dismiss Autumn renewals' }));
      await user.click(screen.getByRole('button', { name: 'Confirm dismiss' }));
      expect(
        await screen.findByText('This suggestion has already been approved.'),
      ).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Autumn renewals' })).toBeInTheDocument();
    });
  });
});
