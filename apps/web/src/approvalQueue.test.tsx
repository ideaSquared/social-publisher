import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PostDto } from '@sp/contracts';
import { App } from './App.js';
import { approvalReturnFromState } from './composer/ComposerForm.js';
import { nextInQueue, previousInQueue } from './approvals.js';
import { UNDO_MS } from './pages/ApprovalQueue.js';
import { ADS, ISQ, SESSION, TWO_VENTURES, currentAddress, renderApp } from './test/helpers.js';
import {
  accountDto,
  approvalItemDto,
  brandDto,
  attentionReply,
  errorReply,
  mediaDto,
  mockApi,
  postDto,
  variantDto,
  workspaceDto,
} from './test/mockApi.js';
import { videoDto } from './test/fakeVideoApi.js';

/**
 * Needs approval, one post at a time: Approve, Reject and Skip, the next post at once, Undo,
 * the keys, and what each post shows.
 */

const QUEUE = '/needs-approval';
const summary = { 'GET /attention': attentionReply({ awaitingApproval: 3 }) };
const approvals = (items: readonly unknown[]) => ({
  'GET /approvals?state=awaiting_approval': { status: 200, body: { items } },
});

const linkedin = (id: string, overrides: Parameters<typeof variantDto>[0] = {}) =>
  variantDto({
    id,
    socialAccountId: '9a1d2c3e-1111-4222-8333-444455556611',
    platform: 'linkedin',
    handle: 'alpha-li',
    status: 'draft',
    caption: 'A LinkedIn caption',
    plannedAt: '2099-01-06T08:00:00.000Z',
    plannedAtSource: 'calculated',
    ...overrides,
  });

function item(id: string, post: Partial<PostDto> = {}, extra: { canManage?: boolean } = {}) {
  return approvalItemDto({
    post: { id, title: `Post ${id}`, variants: [linkedin(`${id}-li`)], ...post },
    ...extra,
  });
}

const approved = (id: string) => ({
  [`POST /posts/${id}/approve`]: {
    status: 200,
    body: { post: postDto({ id }), scheduledAccounts: 1, draftAccounts: 0, waitingForTiktok: [] },
  },
});

const progress = () => document.querySelector('.queue-progress strong')?.textContent;
const postHeading = () => screen.getByRole('heading', { level: 2 });
const texts = (root: ParentNode, selector: string): string[] =>
  [...root.querySelectorAll(selector)].map((element) => element.textContent);

afterEach(() => {
  vi.useRealTimers();
});

describe('the one-at-a-time view', () => {
  it('is the default, and shows progress, the post and one compact row per account', async () => {
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', {
          variants: [
            linkedin('a-li'),
            variantDto({
              id: 'a-ig',
              platform: 'instagram',
              handle: 'alpha_ig',
              status: 'draft',
              caption: 'A LinkedIn caption',
              plannedAt: '2099-01-06T12:30:00.000Z',
            }),
          ],
          media: [mediaDto({ url: '/media/one.jpg' })],
          effectiveFormat: 'card',
        }),
        item('b'),
      ]),
    });
    renderApp(QUEUE);
    expect(await screen.findByRole('heading', { level: 2, name: 'Post a' })).toBeInTheDocument();
    expect(progress()).toBe('Post 1 of 2');
    // The venture, and the brand when it differs from the venture.
    expect(texts(document, '.queue-progress span')).toEqual(['Main workspace · Alpha']);
    expect(screen.queryByRole('heading', { name: 'Post b' })).not.toBeInTheDocument();
    expect(screen.getByAltText('Image for Post a')).toHaveAttribute('src', '/media/one.jpg');
    // The same caption for every account is shown once, with no choice of account.
    expect(screen.getAllByText('A LinkedIn caption')).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Caption for' })).not.toBeInTheDocument();
    const rows = screen.getByRole('list', { name: 'Accounts, times in Europe/London' });
    expect(texts(rows, '.queue-account-name')).toEqual([
      'LinkedIn @alpha-li',
      'Instagram @alpha_ig',
    ]);
    expect(texts(rows, '.who-tag')).toEqual(['Posted by: You', 'Posted by: App']);
    expect(within(rows).getByLabelText('When, LinkedIn @alpha-li')).toHaveValue('2099-01-06T08:00');
    expect(within(rows).getByLabelText('When, Instagram @alpha_ig')).toHaveValue(
      '2099-01-06T12:30',
    );
    // One signal-coloured button: Approve. "New post" in the top bar is hidden here.
    expect(document.querySelectorAll('.primary')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveClass('primary');
    expect(screen.queryByRole('link', { name: /New post/ })).not.toBeInTheDocument();
    // No paragraph of explanation anywhere on the page.
    expect(screen.queryByText(/A post waits here when/)).not.toBeInTheDocument();
  });

  it('shows the code that matches the file names, and nothing when there is none', async () => {
    const user = userEvent.setup();
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', { importRef: 'WBG-V57', postCode: 'Renamed' }),
        item('b', { postCode: 'WBG-V58' }),
        item('c'),
      ]),
    });
    renderApp(QUEUE);
    expect(await screen.findByText('Code: WBG-V57')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByText('Code: WBG-V58')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(postHeading()).toHaveTextContent('Post c');
    expect(screen.queryByText(/^Code:/)).not.toBeInTheDocument();
  });

  it('approves and shows the next post at once, with how many are left, then focuses its title', async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b'), item('c')]),
      'POST /posts/a/approve': () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              status: 200,
              body: {
                post: postDto({ id: 'a' }),
                scheduledAccounts: 1,
                draftAccounts: 0,
                waitingForTiktok: [],
              },
            });
        }),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    // Before the server answers, the next post is already there.
    expect(postHeading()).toHaveTextContent('Post b');
    expect(progress()).toBe('Post 1 of 2');
    expect(screen.getByRole('status')).toHaveTextContent('Approved. 2 left.');
    await waitFor(() => expect(postHeading()).toHaveFocus());
    release();
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
        variantIds: ['a-li'],
        times: {},
        useNextFreeSlot: true,
      }),
    );
  });

  it('brings the post back with the reason when the server refuses the approval', async () => {
    const user = userEvent.setup();
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b')]),
      'POST /posts/a/approve': errorReply(
        422,
        'cannot_schedule',
        'This post cannot be approved yet.',
        [{ path: 'variants.a-li', message: 'LinkedIn refused the image.' }],
      ),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Error: Not approved: Post a. LinkedIn refused the image.',
    );
    expect(postHeading()).toHaveTextContent('Post a');
    expect(progress()).toBe('Post 1 of 2');
  });

  it('rejects with an optional reason typed in a small field', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b')]),
      'POST /posts/a/reject': { status: 200, body: { post: postDto({ id: 'a' }) } },
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    const field = screen.getByLabelText('Reason (optional)');
    await waitFor(() => expect(field).toHaveFocus());
    await user.type(field, 'Wrong tone.');
    await user.click(screen.getByRole('button', { name: 'Reject post' }));
    expect(postHeading()).toHaveTextContent('Post b');
    expect(screen.getByRole('status')).toHaveTextContent('Rejected. 1 left.');
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/a/reject')?.body).toEqual({
        reason: 'Wrong tone.',
      }),
    );
  });

  it('rejects with no reason, and Cancel goes back to the three buttons', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a')]),
      'POST /posts/a/reject': { status: 200, body: { post: postDto({ id: 'a' }) } },
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Reason (optional)')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.click(screen.getByRole('button', { name: 'Reject post' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/a/reject')?.body).toEqual({}),
    );
  });

  it('skips to the next post without deciding, and Previous goes back', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b'), item('c')]),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(postHeading()).toHaveTextContent('Post b');
    expect(progress()).toBe('Post 2 of 3');
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    // After the last, it starts again from the first.
    expect(postHeading()).toHaveTextContent('Post a');
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(postHeading()).toHaveTextContent('Post a');
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('undoes an approval: the post is returned to approval on the server and shown again', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b')]),
      ...approved('a'),
      'POST /posts/a/unapprove': { status: 200, body: { post: postDto({ id: 'a' }) } },
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(postHeading()).toHaveTextContent('Post b');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(postHeading()).toHaveTextContent('Post a'));
    expect(progress()).toBe('Post 1 of 2');
    expect(screen.getByRole('status')).toHaveTextContent('Approval undone: Post a.');
    expect(calls.map((call) => `${call.method} ${call.path}`)).toContain('POST /posts/a/unapprove');
  });

  it('says so when an approval cannot be undone any more', async () => {
    const user = userEvent.setup();
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b')]),
      ...approved('a'),
      'POST /posts/a/unapprove': errorReply(
        409,
        'conflict',
        'Part of this post has already gone out, so the approval cannot be undone.',
      ),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not undo: Part of this post has already gone out, so the approval cannot be undone.',
    );
    expect(postHeading()).toHaveTextContent('Post b');
  });

  it('undoes a rejection by reopening the post', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b')]),
      'POST /posts/a/reject': { status: 200, body: { post: postDto({ id: 'a' }) } },
      'POST /posts/a/reopen': { status: 200, body: { post: postDto({ id: 'a' }) } },
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.click(screen.getByRole('button', { name: 'Reject post' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(postHeading()).toHaveTextContent('Post a'));
    expect(calls.some((call) => call.path === '/posts/a/reopen')).toBe(true);
  });

  it('offers Undo for a few seconds only', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    mockApi({ ...SESSION, ...summary, ...approvals([item('a'), item('b')]), ...approved('a') });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(UNDO_MS + 100);
    });
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Approved. 1 left.');
  });
});

describe('keys', () => {
  it('A approves, S and the right arrow skip, the left arrow goes back, R opens the reason', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b'), item('c'), item('d')]),
      ...approved('a'),
      'POST /posts/c/reject': { status: 200, body: { post: postDto({ id: 'c' }) } },
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.keyboard('a');
    expect(postHeading()).toHaveTextContent('Post b');
    await user.keyboard('s');
    expect(postHeading()).toHaveTextContent('Post c');
    await user.keyboard('{ArrowRight}');
    expect(postHeading()).toHaveTextContent('Post d');
    await user.keyboard('{ArrowLeft}');
    expect(postHeading()).toHaveTextContent('Post c');
    await user.keyboard('r');
    const field = screen.getByLabelText('Reason (optional)');
    await waitFor(() => expect(field).toHaveFocus());
    // Letters typed in the field are text, not keys.
    await user.keyboard('Not a fit{Enter}');
    expect(postHeading()).toHaveTextContent('Post d');
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/c/reject')?.body).toEqual({
        reason: 'Not a fit',
      }),
    );
    expect(calls.filter((call) => call.path === '/posts/a/approve')).toHaveLength(1);
  });

  it('E opens the composer, which comes back to this post after saving', async () => {
    const user = userEvent.setup();
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a'), item('b')]),
      'GET /posts/b': { status: 200, body: { post: postDto({ id: 'b' }) } },
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.keyboard('s');
    // The link that does the same.
    expect(screen.getAllByRole('link', { name: 'Edit post' })[0]).toHaveAttribute(
      'href',
      '/posts/b',
    );
    await user.keyboard('e');
    await waitFor(() => expect(currentAddress()).toBe('/posts/b'));
  });

  it('are listed once, in a closed "Keys" disclosure', async () => {
    mockApi({ ...SESSION, ...summary, ...approvals([item('a')]) });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    const keys = screen.getByText('Keys').closest('details');
    expect(keys).not.toHaveAttribute('open');
    expect(keys).toHaveTextContent('AApproveRRejectS or →Skip←PreviousEEdit post');
  });
});

describe('what a post shows', () => {
  it('approves a post with no time planned: it goes in the next free slot', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a', { variants: [linkedin('a-li', { plannedAt: null })] })]),
      ...approved('a'),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    const field = screen.getByLabelText('When, LinkedIn @alpha-li');
    expect(field).toHaveValue('');
    expect(texts(document, '.queue-problem')).toEqual([]);
    expect(texts(document, '.queue-note')).toEqual(['No time yet. It goes in the next free slot.']);
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
        variantIds: ['a-li'],
        times: {},
        useNextFreeSlot: true,
      }),
    );
    expect(await screen.findByText('Nothing waiting for approval.')).toBeInTheDocument();
  });

  it('sends a time typed for an account', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a', { variants: [linkedin('a-li', { plannedAt: null })] })]),
      ...approved('a'),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.type(screen.getByLabelText('When, LinkedIn @alpha-li'), '2099-07-01T10:15');
    expect(texts(document, '.queue-note')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    // 10:15 in London on 1 July is 09:15 UTC.
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
        variantIds: ['a-li'],
        times: { 'a-li': '2099-07-01T09:15:00.000Z' },
        useNextFreeSlot: true,
      }),
    );
  });

  it('leaves out the accounts posted by hand when the switch is off, and remembers it', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('sp.approve.includeByHand');
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', {
          variants: [
            linkedin('a-li', { plannedAt: '2099-01-06T08:00:00.000Z', publishMode: 'automatic' }),
            variantDto({
              id: 'a-x',
              platform: 'x',
              handle: 'alpha_x',
              status: 'draft',
              publishMode: 'manual',
              plannedAt: '2099-01-06T12:30:00.000Z',
            }),
          ],
        }),
      ]),
      ...approved('a'),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    const toggle = screen.getByRole('checkbox', { name: 'Include accounts I post by hand' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(texts(document, '.queue-note')).toEqual([
      'Left out: you post this by hand. It stays a draft.',
    ]);
    expect(window.localStorage.getItem('sp.approve.includeByHand')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
        variantIds: ['a-li'],
        times: {},
        useNextFreeSlot: true,
      }),
    );
    window.localStorage.removeItem('sp.approve.includeByHand');
  });

  it('approves and marks a by-hand account as already posted, even when by-hand ones are left out', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem('sp.approve.includeByHand', 'false');
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', {
          variants: [
            linkedin('a-li', { publishMode: 'automatic' }),
            variantDto({
              id: 'a-tt',
              platform: 'tiktok',
              handle: 'alpha_tt',
              status: 'draft',
              publishMode: 'manual',
              plannedAt: null,
            }),
          ],
        }),
      ]),
      ...approved('a'),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    // Only the by-hand account can be ticked.
    const ticks = screen.getAllByRole('checkbox', { name: /already posted or scheduled/ });
    expect(ticks).toHaveLength(1);
    await user.click(ticks[0] as HTMLElement);
    expect(texts(document, '.queue-note')).toEqual([]);
    // The time it was scheduled for on TikTok can still be put right.
    fireEvent.change(screen.getByLabelText('When, TikTok @alpha_tt'), {
      target: { value: '2099-01-08T18:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.find((call) => call.path === '/posts/a/approve')?.body).toEqual({
        variantIds: ['a-li'],
        times: { 'a-tt': '2099-01-08T18:30:00.000Z' },
        useNextFreeSlot: true,
        postedVariantIds: ['a-tt'],
      }),
    );
  });

  it('flags a past time and a caption over the limit in one short line each, with the fix', async () => {
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', {
          variants: [
            linkedin('a-li', { plannedAt: '2020-01-01T08:00:00.000Z' }),
            variantDto({
              id: 'a-x',
              platform: 'x',
              handle: 'alpha_x',
              status: 'draft',
              caption: 'y'.repeat(300),
              plannedAt: '2099-01-06T12:30:00.000Z',
            }),
          ],
        }),
      ]),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    expect(texts(document, '.queue-note')).toEqual([
      'This time has passed. It moves to the next free slot.',
    ]);
    expect(texts(document, '.queue-problem')).toEqual([
      'The caption is 300 characters. X allows 280. Edit post',
    ]);
    // Captions differ, so the caption shown can be chosen per account.
    const choice = screen.getByRole('group', { name: 'Caption for' });
    expect(within(choice).getByRole('button', { name: 'LinkedIn' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('collapses accounts handled outside the app into one line, with nothing to do on them', async () => {
    const handled = (id: string, platform: 'facebook' | 'instagram', handle: string) =>
      variantDto({
        id,
        platform,
        handle,
        status: 'published',
        handledOutside: true,
        publishMode: 'manual',
        publishedAt: '2020-02-01T09:00:00.000Z',
      });
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', {
          variants: [
            linkedin('a-li'),
            handled('a-fb', 'facebook', 'Alpha Page'),
            handled('a-ig', 'instagram', 'alpha_ig'),
          ],
        }),
      ]),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    expect(screen.getByText('Already posted: Facebook, Instagram')).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^When, /)).toHaveLength(1);
    expect(screen.queryByLabelText(/When, Facebook/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/When, Instagram/)).not.toBeInTheDocument();
  });

  it('shows every image of a carousel as a thumbnail, with arrows between them', async () => {
    const user = userEvent.setup();
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', {
          effectiveFormat: 'carousel',
          media: [
            mediaDto({ id: 'm1', url: '/media/1.jpg' }),
            mediaDto({ id: 'm2', url: '/media/2.jpg' }),
            mediaDto({ id: 'm3', url: '/media/3.jpg' }),
          ],
        }),
      ]),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    const thumbs = screen.getByRole('list', { name: 'All images' });
    expect(within(thumbs).getAllByRole('button')).toHaveLength(3);
    expect(screen.getByAltText('Image 1 of 3 for Post a')).toHaveAttribute('src', '/media/1.jpg');
    await user.click(screen.getByRole('button', { name: /Next image/ }));
    expect(screen.getByAltText('Image 2 of 3 for Post a')).toHaveAttribute('src', '/media/2.jpg');
    await user.click(within(thumbs).getByRole('button', { name: 'Show image 3' }));
    expect(screen.getByAltText('Image 3 of 3 for Post a')).toBeInTheDocument();
    expect(within(thumbs).getByRole('button', { name: 'Show image 3' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('plays a video with its cover', async () => {
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([
        item('a', {
          effectiveFormat: 'video',
          variants: [linkedin('a-li', { publishMode: 'automatic' })],
          video: videoDto({
            url: '/media/ws/clip.mp4',
            cover: { id: 'cover-1', url: '/media/ws/cover.jpg', width: 1080, height: 1920 },
          }),
        }),
      ]),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    const video = screen.getByLabelText('Video for Post a');
    expect(video.tagName).toBe('VIDEO');
    expect(video).toHaveAttribute('src', '/media/ws/clip.mp4');
    expect(video).toHaveAttribute('poster', '/media/ws/cover.jpg');
    expect(video).toHaveAttribute('controls');
    // The app posts to this account itself, so there is nothing to download.
    expect(screen.queryByRole('link', { name: 'Download video' })).not.toBeInTheDocument();
  });

  it.each(['', '?view=list'])(
    'offers the video and cover to download when an account is posted by hand %s',
    async (view) => {
      mockApi({
        ...SESSION,
        ...summary,
        ...approvals([
          item('a', {
            effectiveFormat: 'video',
            variants: [linkedin('a-tt', { platform: 'tiktok', publishMode: 'manual' })],
            video: videoDto({
              url: '/media/ws/clip.mp4',
              filename: 'clip.mp4',
              cover: { id: 'cover-1', url: '/media/ws/cover.jpg', width: 1080, height: 1920 },
            }),
          }),
        ]),
      });
      renderApp(`${QUEUE}${view}`);
      const download = await screen.findByRole('link', { name: 'Download video' });
      expect(download).toHaveAttribute('href', '/media/ws/clip.mp4');
      expect(download).toHaveAttribute('download', 'clip.mp4');
      expect(screen.getByRole('link', { name: 'Download cover image' })).toHaveAttribute(
        'href',
        '/media/ws/cover.jpg',
      );
    },
  );

  it('does not offer Approve or Reject to someone who cannot manage the venture', async () => {
    mockApi({
      ...SESSION,
      ...summary,
      ...approvals([item('a', {}, { canManage: false })]),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    expect(screen.getByText('You cannot approve this post.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  });
});

describe('the queue as a whole', () => {
  it('says when nothing is waiting, with a link to the Calendar', async () => {
    mockApi({ ...SESSION, ...summary, ...approvals([]) });
    renderApp(QUEUE);
    expect(await screen.findByText('Nothing waiting for approval.')).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('link', { name: 'Calendar' })
        .some((link) => link.closest('.queue-empty')),
    ).toBe(true);
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('follows the venture switcher', async () => {
    const user = userEvent.setup();
    mockApi({
      ...TWO_VENTURES,
      ...approvals([
        approvalItemDto({
          post: postDto({
            id: 'pa',
            workspaceId: ISQ,
            title: 'Mine',
            approvalState: 'awaiting_approval',
            variants: [linkedin('pa-li')],
          }),
          workspaceName: 'ideaSquared',
        }),
        approvalItemDto({
          post: postDto({
            id: 'pb',
            workspaceId: ADS,
            title: 'Theirs',
            approvalState: 'awaiting_approval',
            variants: [linkedin('pb-li')],
          }),
          workspaceName: 'AdoptDontShop',
        }),
      ]),
    });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Mine' });
    expect(progress()).toBe('Post 1 of 2');
    await user.selectOptions(screen.getByLabelText('Venture'), ADS);
    expect(await screen.findByRole('heading', { name: 'Theirs' })).toBeInTheDocument();
    expect(progress()).toBe('Post 1 of 1');
    expect(texts(document, '.queue-progress span')).toEqual(['AdoptDontShop · Alpha']);
  });

  it('sorts by venture, goes through one venture before the next, and remembers it', async () => {
    const user = userEvent.setup();
    const of = (id: string, workspaceId: string, workspaceName: string) =>
      approvalItemDto({
        post: postDto({ id, workspaceId, title: `Post ${id}`, variants: [linkedin(`${id}-li`)] }),
        workspaceName,
      });
    mockApi({
      ...TWO_VENTURES,
      ...approvals([
        of('1', ISQ, 'ideaSquared'),
        of('2', ADS, 'AdoptDontShop'),
        of('3', ISQ, 'ideaSquared'),
        of('4', ADS, 'AdoptDontShop'),
      ]),
    });
    const view = renderApp(QUEUE);
    await screen.findByRole('heading', { level: 2, name: 'Post 1' });
    const sort = screen.getByLabelText('Sort by');
    expect(sort).toHaveValue('date');
    await user.selectOptions(sort, 'venture');
    expect(sort).toHaveFocus();
    const seen = [postHeading().textContent];
    for (let step = 0; step < 3; step += 1) {
      await user.click(screen.getByRole('button', { name: 'Skip' }));
      seen.push(postHeading().textContent);
    }
    expect(seen).toEqual(['Post 2', 'Post 4', 'Post 1', 'Post 3']);
    view.unmount();
    renderApp('/needs-approval?post=4');
    await screen.findByRole('heading', { level: 2, name: 'Post 4' });
    expect(screen.getByLabelText('Sort by')).toHaveValue('venture');
    expect(progress()).toBe('Post 2 of 4');
  });

  it('opens at the post named in the address, as after "Edit post"', async () => {
    mockApi({ ...SESSION, ...summary, ...approvals([item('a'), item('b'), item('c')]) });
    renderApp('/needs-approval?post=b');
    expect(await screen.findByRole('heading', { name: 'Post b' })).toBeInTheDocument();
    expect(progress()).toBe('Post 2 of 3');
  });

  it('keeps the list for bulk actions, one click away', async () => {
    const user = userEvent.setup();
    mockApi({ ...SESSION, ...summary, ...approvals([item('a')]) });
    renderApp(QUEUE);
    await screen.findByRole('heading', { name: 'Post a' });
    await user.click(screen.getByRole('link', { name: 'See all as a list' }));
    expect(await screen.findByRole('article', { name: 'Post a' })).toBeInTheDocument();
    expect(currentAddress()).toBe('/needs-approval?view=list');
    expect(screen.getByRole('button', { name: 'Approve all in this week' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'One at a time' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Post a' })).toBeInTheDocument();
  });
});

describe('editing from the queue', () => {
  it('saves in the composer, then comes back to the same post in the queue', async () => {
    const user = userEvent.setup();
    const held = postDto({
      id: 'b',
      title: 'Post b',
      approvalState: 'awaiting_approval',
      variants: [
        variantDto({
          id: 'b-x',
          socialAccountId: '9a1d2c3e-1111-4222-8333-444455556602',
          platform: 'x',
          handle: 'alpha_x',
          status: 'draft',
          caption: 'Hello',
          plannedAt: '2099-07-01T08:30:00.000Z',
        }),
      ],
    });
    const { calls } = mockApi({
      ...SESSION,
      ...summary,
      'GET /workspaces/w1': { status: 200, body: { workspace: workspaceDto() } },
      'GET /workspaces/w1/brands': { status: 200, body: { brands: [brandDto()] } },
      'GET /workspaces/w1/accounts': {
        status: 200,
        body: {
          accounts: [
            accountDto({
              id: '9a1d2c3e-1111-4222-8333-444455556602',
              platform: 'x',
              handle: 'alpha_x',
            }),
          ],
        },
      },
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
      'GET /posts/b': { status: 200, body: { post: held } },
      'PUT /posts/b': { status: 200, body: { post: held } },
      ...approvals([item('a'), item('b'), item('c')]),
    });
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/posts/b', state: { returnTo: '/needs-approval?post=b' } }]}
      >
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Back to approval' })).toHaveAttribute(
      'href',
      '/needs-approval?post=b',
    );
    await user.click(screen.getAllByRole('button', { name: /^Save/ })[0] as HTMLElement);
    expect(await screen.findByRole('heading', { level: 2, name: 'Post b' })).toBeInTheDocument();
    expect(progress()).toBe('Post 2 of 3');
    expect(calls.some((call) => call.method === 'PUT' && call.path === '/posts/b')).toBe(true);
  });
});

describe('queue helpers', () => {
  it('moves to the next post, wrapping round, and back', () => {
    expect(nextInQueue(['a', 'b', 'c'], 'a')).toBe('b');
    expect(nextInQueue(['a', 'b', 'c'], 'c')).toBe('a');
    expect(nextInQueue(['a'], 'a')).toBeUndefined();
    expect(previousInQueue(['a', 'b'], 'b')).toBe('a');
    expect(previousInQueue(['a', 'b'], 'a')).toBeUndefined();
  });

  it('only returns from the composer to the approval page', () => {
    expect(approvalReturnFromState({ returnTo: '/needs-approval?post=p1' })).toBe(
      '/needs-approval?post=p1',
    );
    expect(approvalReturnFromState({ returnTo: 'https://example.com' })).toBeUndefined();
    expect(approvalReturnFromState({ returnTo: '/accounts' })).toBeUndefined();
    expect(approvalReturnFromState(null)).toBeUndefined();
  });
});
