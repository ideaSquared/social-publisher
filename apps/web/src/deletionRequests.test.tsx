import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { approvalItemDto, attentionReply, mockApi, sessionDto } from './test/mockApi.js';

/** Deletions the generator asked for: a person ticks, confirms, or keeps. */
const ONE = '9a1d2c3e-1111-4222-8333-444455556601';
const TWO = '9a1d2c3e-1111-4222-8333-444455556602';
const DECIDE = 'POST /approvals/deletion-requests';

const item = (id: string, title: string) =>
  approvalItemDto({ post: { id, title, approvalState: 'approved' } });

function open(routes: Parameters<typeof mockApi>[0], deletionRequests = 2) {
  const api = mockApi({
    'GET /auth/session': { status: 200, body: sessionDto() },
    'GET /attention': attentionReply({ deletionRequests }),
    'GET /approvals?state=awaiting_approval': { status: 200, body: { items: [] } },
    'GET /approvals?state=deletion_requested': {
      status: 200,
      body: { items: [item(ONE, 'Old one'), item(TWO, 'Old two')] },
    },
    ...routes,
  });
  render(
    <MemoryRouter initialEntries={['/needs-approval?view=list']}>
      <App />
    </MemoryRouter>,
  );
  return api;
}
const section = () => screen.findByRole('region', { name: 'Deletions to confirm' });

describe('deletions to confirm', () => {
  it('is not shown, or asked for, when there is none', async () => {
    open({}, 0);
    await screen.findByText(/Nothing waiting for approval/);
    expect(screen.queryByRole('region', { name: 'Deletions to confirm' })).toBeNull();
  });

  it('starts with nothing ticked, and deletes only after a second step', async () => {
    const user = userEvent.setup();
    const api = open({
      [DECIDE]: {
        status: 200,
        body: { results: [{ postId: ONE, outcome: 'deleted', reason: null }] },
      },
    });
    const panel = within(await section());
    expect(panel.getByRole('button', { name: 'Delete ticked' })).toBeDisabled();
    await user.click(panel.getByRole('checkbox', { name: 'Old one' }));
    await user.click(panel.getByRole('button', { name: 'Delete ticked' }));
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false);

    await user.click(panel.getByRole('button', { name: 'Delete 1 post' }));
    await waitFor(() => expect(panel.getByRole('status')).toHaveTextContent('Deleted 1 post.'));
    expect(api.calls.find((call) => call.method === 'POST')?.body).toEqual({
      decision: 'delete',
      postIds: [ONE],
    });
    expect(panel.queryByRole('checkbox', { name: 'Old one' })).toBeNull();
    expect(panel.getByRole('checkbox', { name: 'Old two' })).toBeInTheDocument();
  });

  it('keeps posts, and says why one was refused', async () => {
    const user = userEvent.setup();
    open({
      [DECIDE]: {
        status: 200,
        body: {
          results: [
            { postId: ONE, outcome: 'kept', reason: null },
            { postId: TWO, outcome: 'refused', reason: 'Nobody is asking.' },
          ],
        },
      },
    });
    const panel = within(await section());
    await user.click(panel.getByRole('checkbox', { name: 'Tick all 2' }));
    await user.click(panel.getByRole('button', { name: 'Keep ticked' }));
    await waitFor(() => expect(panel.getByRole('status')).toHaveTextContent('Kept 1 post.'));
    expect(panel.getByRole('status')).toHaveTextContent('Old two: Nobody is asking.');
  });
});
