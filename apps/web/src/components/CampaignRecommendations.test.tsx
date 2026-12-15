import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { campaignDetailDto, errorReply, mockApi, planDto, planRowDto } from '../test/mockApi.js';
import { CampaignRecommendations } from './CampaignRecommendations.js';

function renderSection(
  options: { canManage?: boolean; dated?: boolean; onChanged?: () => void } = {},
) {
  const onChanged = options.onChanged ?? vi.fn();
  render(
    <CampaignRecommendations
      campaign={campaignDetailDto(
        options.dated === false ? { startDate: null, endDate: null } : {},
      )}
      workspaceId="w1"
      canManage={options.canManage ?? true}
      onChanged={onChanged}
    />,
  );
  return { onChanged };
}

const PREVIEW = 'POST /campaigns/c1/plan';

describe('the recommended times of a campaign', () => {
  it('says what to do for a campaign without dates', () => {
    renderSection({ dated: false });
    expect(
      screen.getByText(
        'This campaign has no dates. Add a start and end date under Change campaign. Until then only posts with a planned week or date get a proposal.',
      ),
    ).toBeInTheDocument();
  });

  it('saves the pacing when it changes, and says no time was changed', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      'PATCH /campaigns/c1': { status: 200, body: { campaign: campaignDetailDto() } },
    });
    const { onChanged } = renderSection();
    await user.selectOptions(screen.getByLabelText('Pacing'), 'front_loaded');
    expect(await screen.findByText(/Pacing saved: .* No time was changed\./)).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ pacing: 'front_loaded' });
    expect(onChanged).toHaveBeenCalled();
  });

  it('puts the pacing back and shows the error when saving it fails', async () => {
    const user = userEvent.setup();
    mockApi({ 'PATCH /campaigns/c1': errorReply(400, 'validation_failed', 'Not saved.') });
    renderSection();
    await user.selectOptions(screen.getByLabelText('Pacing'), 'phases');
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved.');
    expect(screen.getByLabelText('Pacing')).toHaveValue('even');
  });

  it('asks for a plan, with the earlier calculated times only when the box is ticked', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({ [PREVIEW]: { status: 200, body: planDto() } });
    renderSection();
    await user.click(
      screen.getByRole('button', { name: "Recommend times for this campaign's posts" }),
    );
    expect(await screen.findByRole('heading', { name: 'Review proposed times' })).toHaveFocus();
    await user.click(screen.getByLabelText(/Also propose new times for times the app calculated/));
    await user.click(
      screen.getByRole('button', { name: "Recommend times for this campaign's posts" }),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.path === '/campaigns/c1/plan')).toHaveLength(2),
    );
    const bodies = calls.filter((call) => call.method === 'POST').map((call) => call.body);
    expect(bodies).toEqual([{}, { recalculate: true }]);
  });

  it('accepts a plan, adjusted by hand, and tells the page to reload', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      [PREVIEW]: { status: 200, body: planDto() },
      'POST /workspaces/w1/plan/apply': {
        status: 200,
        body: { results: [{ variantId: 'v1', outcome: 'planned', message: null }] },
      },
    });
    const { onChanged } = renderSection();
    await user.click(
      screen.getByRole('button', { name: "Recommend times for this campaign's posts" }),
    );
    const field = await screen.findByLabelText('Proposed time for Launch post on alpha-li');
    fireEvent.change(field, { target: { value: '2099-03-05T10:00' } });
    await user.click(screen.getByRole('button', { name: 'Accept 1 time' }));
    expect(
      await screen.findByText(/1 planned times set\. 0 accounts scheduled\./),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/workspaces/w1/plan/apply')?.body).toEqual({
      rows: [{ variantId: 'v1', at: '2099-03-05T10:00:00.000Z', edited: true }],
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it('discards a plan without sending anything', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      [PREVIEW]: { status: 200, body: planDto({ rows: [planRowDto()] }) },
    });
    const { onChanged } = renderSection();
    await user.click(
      screen.getByRole('button', { name: "Recommend times for this campaign's posts" }),
    );
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(
      screen.queryByRole('heading', { name: 'Review proposed times' }),
    ).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('shows a plan without the accept button to someone who cannot manage', async () => {
    const user = userEvent.setup();
    mockApi({ [PREVIEW]: { status: 200, body: planDto() } });
    renderSection({ canManage: false });
    expect(screen.queryByLabelText('Pacing')).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: "Recommend times for this campaign's posts" }),
    );
    await screen.findByRole('heading', { name: 'Review proposed times' });
    expect(screen.queryByRole('button', { name: /^Accept/ })).not.toBeInTheDocument();
  });

  it('shows an error when the plan cannot be made', async () => {
    const user = userEvent.setup();
    mockApi({ [PREVIEW]: errorReply(500, 'internal', 'The plan could not be made.') });
    renderSection();
    await user.click(
      screen.getByRole('button', { name: "Recommend times for this campaign's posts" }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('The plan could not be made.');
  });
});
