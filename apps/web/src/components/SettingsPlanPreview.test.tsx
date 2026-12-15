import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { errorReply, mockApi, planDto, planRowDto } from '../test/mockApi.js';
import { SettingsPlanPreview } from './SettingsPlanPreview.js';

const ROUTE = 'POST /workspaces/w1/plan';

describe('the preview after saving the schedule settings', () => {
  it('asks for a recalculated plan and shows only the rows that change', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      [ROUTE]: {
        status: 200,
        body: planDto({
          rows: [
            planRowDto({ variantId: 'v1', postTitle: 'Changes' }),
            planRowDto({ variantId: 'v2', postTitle: 'Stays', changed: false }),
          ],
        }),
      },
    });
    render(<SettingsPlanPreview workspaceId="w1" canManage />);
    await user.click(
      screen.getByRole('button', { name: 'See what the new settings would change' }),
    );
    expect(
      await screen.findByLabelText('Proposed time for Changes on alpha-li'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Proposed time for Stays on alpha-li')).not.toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ recalculate: true });
  });

  it('says when no calculated time would change', async () => {
    const user = userEvent.setup();
    mockApi({ [ROUTE]: { status: 200, body: planDto({ rows: [] }) } });
    render(<SettingsPlanPreview workspaceId="w1" canManage />);
    await user.click(
      screen.getByRole('button', { name: 'See what the new settings would change' }),
    );
    expect(await screen.findByText('No calculated time would change.')).toBeInTheDocument();
  });

  it('shows an error', async () => {
    const user = userEvent.setup();
    mockApi({ [ROUTE]: errorReply(500, 'internal', 'Could not work out the changes.') });
    render(<SettingsPlanPreview workspaceId="w1" canManage />);
    await user.click(
      screen.getByRole('button', { name: 'See what the new settings would change' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not work out the changes.');
  });
});
