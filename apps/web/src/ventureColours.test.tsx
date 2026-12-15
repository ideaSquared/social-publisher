import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fallbackVentureColour } from '@sp/contracts';
import type { WorkspaceDto } from '@sp/contracts';
import type { RecordedCall } from './test/mockApi.js';
import { errorReply, mockApi, sessionDto, workspaceDto } from './test/mockApi.js';
import { renderApp } from './test/helpers.js';

function routes(role: 'owner' | 'admin' | 'member', start: readonly WorkspaceDto[]) {
  let workspaces = [...start];
  return {
    'GET /auth/session': { status: 200, body: sessionDto(role) },
    'GET /workspaces': () => ({ status: 200, body: { workspaces } }),
    'PATCH /workspaces/w1': (call: RecordedCall) => {
      const colour = (call.body as { colour: string }).colour;
      workspaces = workspaces.map((workspace) =>
        workspace.id === 'w1' ? { ...workspace, colour } : workspace,
      );
      return { status: 200, body: { workspace: workspaces[0] } };
    },
  };
}

describe('the venture colour on the Ventures page', () => {
  it('lets an organisation owner change it, shows the hex and updates the swatches', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      routes('owner', [workspaceDto({ name: 'ideaSquared', colour: '#e8911a' })]),
    );
    renderApp('/ventures');
    const input = await screen.findByLabelText('Colour for ideaSquared');
    expect(input).toHaveAttribute('type', 'color');
    expect(input).toHaveValue('#e8911a');
    expect(input).toHaveAccessibleDescription('#e8911a');
    fireEvent.input(input, { target: { value: '#7c3aed' } });
    expect(input).toHaveAccessibleDescription('#7c3aed');
    await user.click(screen.getByRole('button', { name: 'Save colour for ideaSquared' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Colour saved.');
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ colour: '#7c3aed' });
    // The list is read again, so the swatches everywhere show the new colour.
    const link = screen.getByRole('link', { name: 'ideaSquared' });
    await waitFor(() =>
      expect(link.querySelector('.venture-swatch')).toHaveStyle({ '--venture': '#7c3aed' }),
    );
  });

  it('lets an organisation admin change it too', async () => {
    mockApi(routes('admin', [workspaceDto({ name: 'ideaSquared', colour: '#e8911a' })]));
    renderApp('/ventures');
    expect(await screen.findByLabelText('Colour for ideaSquared')).toBeInTheDocument();
  });

  it('shows a member the colour without a way to change it', async () => {
    mockApi(routes('member', [workspaceDto({ name: 'AdoptDontShop', colour: '#dc1a45' })]));
    renderApp('/ventures');
    const item = (await screen.findByRole('link', { name: 'AdoptDontShop' })).closest('li');
    expect(within(item as HTMLElement).getByText('#dc1a45')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Colour for/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save colour/ })).not.toBeInTheDocument();
  });

  it('says when the colour is a placeholder or picked automatically', async () => {
    mockApi(
      routes('owner', [
        workspaceDto({ name: 'Wellyboot Games', colour: '#2f7d32' }),
        workspaceDto({ id: 'w2', name: 'Something new', colour: null }),
      ]),
    );
    renderApp('/ventures');
    expect(
      await screen.findByText(
        'Placeholder: Wellyboot Games has no brand colour yet. Choose one to replace it.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('No colour chosen: this one is picked automatically.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Colour for Something new')).toHaveValue(
      fallbackVentureColour('w2'),
    );
  });

  it('shows the refusal when the colour cannot be saved', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes('owner', [workspaceDto({ name: 'ideaSquared', colour: '#e8911a' })]),
      'PATCH /workspaces/w1': errorReply(
        403,
        'forbidden',
        "Only an organisation owner or admin can change a venture's colour.",
      ),
    });
    renderApp('/ventures');
    await user.click(await screen.findByRole('button', { name: 'Save colour for ideaSquared' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Only an organisation owner or admin can change a venture's colour.",
    );
  });
});
