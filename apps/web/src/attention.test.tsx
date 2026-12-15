import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttentionProvider, useAttention } from './attention.js';
import { ATTENTION_REFRESH_MS } from './attention.js';
import { attentionReply, errorReply, mockApi, workspaceDto } from './test/mockApi.js';
import { VentureProvider, useVenture } from './venture.js';

function Probe() {
  const { attention, error, refresh } = useAttention();
  const { ventures, setVentureId } = useVenture();
  return (
    <div>
      <p data-testid="ready">{attention === undefined ? 'none' : attention.counts.readyToPost}</p>
      <p data-testid="error">{error === undefined ? 'no error' : error.message}</p>
      <button type="button" onClick={refresh}>
        Refresh
      </button>
      {ventures.map((venture) => (
        <button key={venture.id} type="button" onClick={() => setVentureId(venture.id)}>
          Choose {venture.name}
        </button>
      ))}
    </div>
  );
}

function renderProbe() {
  return render(
    <MemoryRouter>
      <VentureProvider>
        <AttentionProvider>
          <Probe />
        </AttentionProvider>
      </VentureProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

const ventures = {
  'GET /workspaces': {
    status: 200,
    body: { workspaces: [workspaceDto({ id: 'w1', name: 'One' })] },
  },
};

describe('what needs attention', () => {
  it('reads once, then again when asked, and keeps the last answer when a read fails', async () => {
    const user = userEvent.setup();
    let answer: ReturnType<typeof attentionReply> | ReturnType<typeof errorReply> = attentionReply({
      readyToPost: 4,
    });
    const { calls } = mockApi({ ...ventures, 'GET /attention': () => answer });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('ready')).toHaveTextContent('4'));
    expect(calls.filter((call) => call.path === '/attention')).toHaveLength(1);

    answer = attentionReply({ readyToPost: 6 });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByTestId('ready')).toHaveTextContent('6'));

    answer = errorReply(500, 'internal_error', 'Not now.');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Not now.'));
    expect(screen.getByTestId('ready')).toHaveTextContent('6');
  });

  it('reads again every 60 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { calls } = mockApi({
      ...ventures,
      'GET /attention': attentionReply({ readyToPost: 1 }),
    });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('ready')).toHaveTextContent('1'));
    const before = calls.filter((call) => call.path === '/attention').length;
    await act(async () => {
      vi.advanceTimersByTime(ATTENTION_REFRESH_MS);
    });
    await waitFor(() =>
      expect(calls.filter((call) => call.path === '/attention').length).toBe(before + 1),
    );
  });

  it('reads for the chosen venture and does not show another venture’s numbers meanwhile', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...ventures,
      'GET /attention': (call) =>
        attentionReply({ readyToPost: call.path.includes('workspaceId=w1') ? 2 : 9 }),
    });
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('ready')).toHaveTextContent('9'));
    await user.click(await screen.findByRole('button', { name: 'Choose One' }));
    await waitFor(() => expect(screen.getByTestId('ready')).toHaveTextContent('2'));
    expect(calls.some((call) => call.path === '/attention?workspaceId=w1')).toBe(true);
  });
});
