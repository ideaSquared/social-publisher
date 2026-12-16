import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { DraftDto } from '@sp/contracts';
import { App } from './App.js';
import {
  brandDto,
  campaignDto,
  draftDto,
  errorReply,
  mockApi,
  sessionDto,
  workspaceDto,
} from './test/mockApi.js';

function renderApp(path = '/drafts') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const session = { 'GET /auth/session': { status: 200, body: sessionDto() } };
const ventures = { 'GET /workspaces': { status: 200, body: { workspaces: [workspaceDto()] } } };
const BRAND = '7c1d2c3e-1111-4222-8333-444455556601';
const OTHER_BRAND = '7c1d2c3e-1111-4222-8333-444455556602';
const lists = (drafts: readonly DraftDto[]) => ({
  'GET /drafts': { status: 200, body: { drafts } },
});
const editRoutes = {
  'GET /workspaces/w1/brands': {
    status: 200,
    body: {
      brands: [
        brandDto({ id: BRAND, name: 'Alpha' }),
        brandDto({ id: OTHER_BRAND, name: 'Beta', slug: 'beta' }),
      ],
    },
  },
  'GET /workspaces/w1/campaigns': {
    status: 200,
    body: {
      campaigns: [
        campaignDto({ id: 'c1', brandId: BRAND, name: 'Spring launch' }),
        campaignDto({ id: 'c2', brandId: OTHER_BRAND, name: 'Beta only' }),
      ],
    },
  },
};

const card = (title: string) => screen.findByRole('article', { name: title });

const failed = draftDto({
  id: 'f1',
  key: 'AL-010',
  state: 'failed',
  title: 'Failed one',
  resultMessages: [
    { level: 'error', rule: 'image_missing', detail: 'No image could be made for slide 2.' },
    { level: 'warning', rule: 'caption_long', detail: 'The caption is close to the limit.' },
  ],
});
const queued = draftDto({
  id: 'q1',
  key: 'AL-011',
  title: 'Queued one',
  format: 'carousel',
  platform: 'instagram',
  alsoPostTo: ['linkedin', 'x'],
  campaignId: 'c1',
  campaignName: 'Spring launch',
  plannedWeek: null,
  plannedWeekday: null,
  plannedDate: '2027-01-06',
  checkNotes: 'Confirm the notice period.',
  content: 'Slides:\n1. Meter\n2. Photos\nCaption: Sorted.',
  sources: [{ claim: '24 hours notice', source: 'Example guidance, 2026' }],
});
const building = draftDto({
  id: 'b1',
  key: 'AL-012',
  state: 'building',
  title: 'Building one',
  claimedBy: 'Home machine',
});
const built = draftDto({
  id: 'u1',
  key: 'AL-013',
  state: 'built',
  title: 'Built one',
  postId: 'p9',
  postApprovalState: 'awaiting_approval',
  resultMessages: [{ level: 'warning', rule: 'no_account', detail: 'No X account.' }],
});
const rejected = draftDto({
  id: 'r1',
  key: 'AL-014',
  state: 'rejected',
  title: 'Rejected one',
  rejectedNote: 'Wrong tone.',
});

describe('the page', () => {
  it('shows each section in order, hides empty ones and explains the screen', async () => {
    mockApi({ ...session, ...ventures, ...lists([rejected, built, building, queued, failed]) });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Drafts' })).toBeInTheDocument();
    expect(screen.getByText(/Drafts are built into posts by themselves/)).toHaveTextContent(
      'You only need this page when a draft could not be built. Approve finished posts in Needs approval. Trends are not here: they are on Trends, from the moment they are written.',
    );
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map(
      (heading) => heading.textContent,
    );
    expect(headings).toEqual([
      'Could not be built',
      'Waiting to be built',
      'Built (1)',
      'Rejected (1)',
    ]);
  });

  it('folds Built and Rejected, and keeps the script and sources under Details', async () => {
    const user = userEvent.setup();
    mockApi({ ...session, ...ventures, ...lists([built, failed]) });
    renderApp();
    const item = await card('Failed one');
    expect(within(item).getByText('Details: script, sources and settings')).toBeVisible();
    expect(within(item).getByText('Content script')).not.toBeVisible();
    await user.click(within(item).getByText('Details: script, sources and settings'));
    expect(within(item).getByText('Content script')).toBeVisible();
    const builtHeading = screen.getByRole('heading', { level: 2, name: 'Built (1)' });
    expect(within(await card('Built one')).getByRole('heading', { level: 3 })).not.toBeVisible();
    await user.click(builtHeading);
    expect(within(await card('Built one')).getByRole('heading', { level: 3 })).toBeVisible();
  });

  it('hides a section with no drafts', async () => {
    mockApi({ ...session, ...ventures, ...lists([queued]) });
    renderApp();
    await card('Queued one');
    expect(screen.getByRole('heading', { level: 2, name: 'Waiting to be built' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Could not be built' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Built' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Rejected' })).not.toBeInTheDocument();
  });

  it('says what the screen is for when there are no drafts', async () => {
    mockApi({ ...session, ...ventures, ...lists([]) });
    renderApp();
    expect(
      await screen.findByText(
        'There are no drafts. A draft appears here when the weekly task writes one.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the error when the list cannot be read', async () => {
    mockApi({
      ...session,
      ...ventures,
      'GET /drafts': errorReply(500, 'internal_error', 'The server broke.'),
    });
    renderApp();
    expect(await screen.findByRole('alert')).toHaveTextContent('Error: The server broke.');
  });

  it('says it is loading first', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockApi({
      ...session,
      ...ventures,
      'GET /drafts': async () => {
        await gate;
        return { status: 200, body: { drafts: [] } };
      },
    });
    renderApp();
    expect(await screen.findByText('Loading drafts.')).toBeInTheDocument();
    release();
    await screen.findByText(/There are no drafts/);
  });

  it('shows everything about a draft', async () => {
    mockApi({ ...session, ...ventures, ...lists([queued]) });
    renderApp();
    const item = await card('Queued one');
    const facts = within(item);
    expect(facts.getByText('Alpha (Main workspace)')).toBeInTheDocument();
    expect(facts.getByText('Carousel')).toBeInTheDocument();
    expect(facts.getByText('Instagram')).toBeInTheDocument();
    expect(facts.getByText('LinkedIn, X')).toBeInTheDocument();
    expect(facts.getByText('Spring launch')).toBeInTheDocument();
    expect(facts.getByText('Wed 6 Jan 2027')).toBeInTheDocument();
    expect(facts.getByLabelText('Content script of Queued one')).toHaveTextContent(
      /Slides:\s+1\. Meter\s+2\. Photos\s+Caption: Sorted\./,
    );
    expect(facts.getByRole('note', { name: 'Check before approving' })).toHaveTextContent(
      'Confirm the notice period.',
    );
    const table = facts.getByRole('table', { name: 'Sources for Queued one' });
    expect(within(table).getByRole('columnheader', { name: 'Claim' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Source' })).toBeInTheDocument();
    expect(within(table).getByText('24 hours notice')).toBeInTheDocument();
    expect(within(table).getByText('Example guidance, 2026')).toBeInTheDocument();
    expect(facts.getByText('Waiting to be built', { selector: '.status-chip' })).toBeVisible();
  });

  it('shows the week and weekday, and no campaign, when that is all it has', async () => {
    mockApi({ ...session, ...ventures, ...lists([failed]) });
    renderApp();
    const item = await card('Failed one');
    expect(within(item).getByText('Week 3 · Tue')).toBeInTheDocument();
    expect(within(item).getByText('No campaign')).toBeInTheDocument();
    expect(within(item).getByText('No other platform')).toBeInTheDocument();
  });

  it('says plainly, and prominently, when a draft has no sources', async () => {
    mockApi({ ...session, ...ventures, ...lists([failed]) });
    renderApp();
    const item = await card('Failed one');
    const note = within(item).getByRole('note', { name: '' });
    expect(note).toHaveTextContent('No sources given.');
    expect(note).toHaveClass('draft-no-sources');
    expect(within(item).queryByRole('table')).not.toBeInTheDocument();
  });

  it('lists each result message of a draft that could not be built', async () => {
    mockApi({ ...session, ...ventures, ...lists([failed]) });
    renderApp();
    const item = await card('Failed one');
    const group = within(item).getByRole('group', { name: 'Why it could not be built' });
    const rows = within(group).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(
      'Error · Rule: image_missing · No image could be made for slide 2.',
    );
    expect(rows[1]).toHaveTextContent(
      'Warning · Rule: caption_long · The caption is close to the limit.',
    );
  });

  it('says a draft that is building is being built now', async () => {
    mockApi({ ...session, ...ventures, ...lists([building]) });
    renderApp();
    const item = await card('Building one');
    expect(within(item).getByText(/This draft is being built now/)).toHaveTextContent(
      'Builder: Home machine.',
    );
    expect(within(item).getByText('Being built now', { selector: '.status-chip' })).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Waiting to be built' }),
    ).toBeInTheDocument();
  });

  it('links a built draft to its post, with the post approval state', async () => {
    mockApi({ ...session, ...ventures, ...lists([built]) });
    renderApp();
    const item = await card('Built one');
    expect(
      within(item).getByRole('link', { name: 'Open the post (Needs approval)' }),
    ).toHaveAttribute('href', '/posts/p9');
    expect(within(item).getByRole('group', { name: 'Messages from the build' })).toHaveTextContent(
      'No X account.',
    );
    // A post cannot be deleted from here once it exists.
    expect(within(item).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('shows the note of a rejected draft, or says none was given', async () => {
    mockApi({
      ...session,
      ...ventures,
      ...lists([rejected, { ...rejected, id: 'r2', title: 'Rejected two', rejectedNote: null }]),
    });
    renderApp();
    await userEvent
      .setup()
      .click(await screen.findByRole('heading', { level: 2, name: 'Rejected (2)' }));
    expect(within(await card('Rejected one')).getByText('Reason given: Wrong tone.')).toBeVisible();
    expect(within(await card('Rejected two')).getByText('No reason was given.')).toBeVisible();
  });

  it('offers the actions each state allows', async () => {
    mockApi({ ...session, ...ventures, ...lists([failed, queued, built, rejected]) });
    renderApp();
    const names = async (title: string) =>
      within(await card(title))
        .getAllByRole('button')
        .map((button) => button.textContent);
    expect(await names('Failed one')).toEqual(['Edit', 'Build again', 'Reject', 'Delete']);
    expect(await names('Queued one')).toEqual(['Edit', 'Reject', 'Delete']);
    expect(await names('Built one')).toEqual(['Edit', 'Build again', 'Reject']);
    expect(await names('Rejected one')).toEqual(['Edit', 'Reopen', 'Delete']);
  });

  it('offers no action to someone who cannot manage the draft', async () => {
    mockApi({ ...session, ...ventures, ...lists([{ ...queued, canManage: false }]) });
    renderApp();
    const item = await card('Queued one');
    expect(within(item).queryByRole('button')).not.toBeInTheDocument();
    expect(
      within(item).getByText('You can see this draft, but you cannot change it.'),
    ).toBeVisible();
  });

  it('shows only the chosen venture', async () => {
    mockApi({
      ...session,
      ...ventures,
      ...lists([queued, { ...failed, workspaceId: 'w2', workspaceName: 'Other' }]),
    });
    renderApp('/drafts?venture=w1');
    await card('Queued one');
    expect(screen.queryByRole('article', { name: 'Failed one' })).not.toBeInTheDocument();
  });
});

describe('the actions', () => {
  it('rejects with a note, then the lists refresh', async () => {
    const user = userEvent.setup();
    let current: DraftDto[] = [queued];
    const { calls } = mockApi({
      ...session,
      ...ventures,
      'GET /drafts': () => ({ status: 200, body: { drafts: current } }),
      'POST /drafts/q1/reject': () => {
        current = [{ ...queued, state: 'rejected', rejectedNote: 'Not now.' }];
        return { status: 200, body: { draft: current[0] } };
      },
    });
    renderApp();
    const item = await card('Queued one');
    await user.click(within(item).getByRole('button', { name: 'Reject' }));
    const group = within(item).getByRole('group', { name: 'Confirm rejecting Queued one' });
    await user.type(within(group).getByLabelText('Reason (optional)'), 'Not now.');
    await user.click(within(group).getByRole('button', { name: 'Reject draft' }));
    await user.click(await screen.findByRole('heading', { level: 2, name: 'Rejected (1)' }));
    expect(calls.find((call) => call.path === '/drafts/q1/reject')?.body).toEqual({
      note: 'Not now.',
    });
    expect(within(await card('Queued one')).getByText('Reason given: Not now.')).toBeVisible();
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Queued one: Rejected.',
    );
  });

  it('rejects without a note', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...ventures,
      ...lists([queued]),
      'POST /drafts/q1/reject': { status: 200, body: { draft: queued } },
    });
    renderApp();
    const item = await card('Queued one');
    await user.click(within(item).getByRole('button', { name: 'Reject' }));
    await user.click(within(item).getByRole('button', { name: 'Reject draft' }));
    await waitFor(() => expect(calls.some((call) => call.path === '/drafts/q1/reject')).toBe(true));
    expect(calls.find((call) => call.path === '/drafts/q1/reject')?.body).toEqual({});
  });

  it('can cancel a rejection', async () => {
    const user = userEvent.setup();
    mockApi({ ...session, ...ventures, ...lists([queued]) });
    renderApp();
    const item = await card('Queued one');
    await user.click(within(item).getByRole('button', { name: 'Reject' }));
    await user.click(within(item).getByRole('button', { name: 'Cancel' }));
    expect(within(item).getByRole('button', { name: 'Reject' })).toBeVisible();
  });

  it('shows a refusal of a rejection as a plain message', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...ventures,
      ...lists([built]),
      'POST /drafts/u1/reject': errorReply(409, 'conflict', 'The post is already approved.'),
    });
    renderApp();
    const item = await card('Built one');
    await user.click(within(item).getByRole('button', { name: 'Reject' }));
    await user.click(within(item).getByRole('button', { name: 'Reject draft' }));
    expect(await within(item).findByRole('alert')).toHaveTextContent(
      'Error: The post is already approved.',
    );
  });

  it('reopens a rejected draft', async () => {
    const user = userEvent.setup();
    let current: DraftDto[] = [rejected];
    const { calls } = mockApi({
      ...session,
      ...ventures,
      'GET /drafts': () => ({ status: 200, body: { drafts: current } }),
      'POST /drafts/r1/reopen': () => {
        current = [{ ...rejected, state: 'queued', rejectedNote: null }];
        return { status: 200, body: { draft: current[0] } };
      },
    });
    renderApp();
    await user.click(within(await card('Rejected one')).getByRole('button', { name: 'Reopen' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Waiting to be built' }),
    ).toBeVisible();
    expect(calls.some((call) => call.path === '/drafts/r1/reopen')).toBe(true);
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Rejected one: Reopened. It is waiting to be built.',
    );
  });

  it('builds a failed draft again', async () => {
    const user = userEvent.setup();
    let current: DraftDto[] = [failed];
    const { calls } = mockApi({
      ...session,
      ...ventures,
      'GET /drafts': () => ({ status: 200, body: { drafts: current } }),
      'POST /drafts/f1/requeue': () => {
        current = [{ ...failed, state: 'queued', resultMessages: [], revision: 2 }];
        return { status: 200, body: { draft: current[0] } };
      },
    });
    renderApp();
    await user.click(within(await card('Failed one')).getByRole('button', { name: 'Build again' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Waiting to be built' }),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Could not be built' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/drafts/f1/requeue')).toBe(true);
  });

  it('shows a 409 from Build again as a plain message and keeps the draft', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...ventures,
      ...lists([built]),
      'POST /drafts/u1/requeue': errorReply(
        409,
        'post_locked',
        'The post has already gone out, so this draft cannot be built again.',
      ),
    });
    renderApp();
    const item = await card('Built one');
    await user.click(within(item).getByRole('button', { name: 'Build again' }));
    expect(await within(item).findByRole('alert')).toHaveTextContent(
      'Error: The post has already gone out, so this draft cannot be built again.',
    );
    expect(within(item).getByRole('button', { name: 'Build again' })).toBeEnabled();
  });

  it('asks before deleting, then deletes', async () => {
    const user = userEvent.setup();
    let current: DraftDto[] = [queued];
    const { calls } = mockApi({
      ...session,
      ...ventures,
      'GET /drafts': () => ({ status: 200, body: { drafts: current } }),
      'DELETE /drafts/q1': () => {
        current = [];
        return { status: 200, body: { deleted: true, id: 'q1' } };
      },
    });
    renderApp();
    const item = await card('Queued one');
    await user.click(within(item).getByRole('button', { name: 'Delete' }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    const group = within(item).getByRole('group', { name: 'Confirm deleting Queued one' });
    expect(group).toHaveTextContent('Delete this draft? This cannot be undone.');
    await user.click(within(group).getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByText(/There are no drafts/)).toBeVisible();
    expect(calls.some((call) => call.method === 'DELETE' && call.path === '/drafts/q1')).toBe(true);
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Queued one: Deleted.',
    );
  });

  it('keeps the draft and says why when a delete is refused', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...ventures,
      ...lists([queued]),
      'DELETE /drafts/q1': errorReply(409, 'conflict', 'A post was already made from this draft.'),
    });
    renderApp();
    const item = await card('Queued one');
    await user.click(within(item).getByRole('button', { name: 'Delete' }));
    await user.click(within(item).getByRole('button', { name: 'Confirm delete' }));
    expect(await within(item).findByRole('alert')).toHaveTextContent(
      'Error: A post was already made from this draft.',
    );
  });
});

describe('editing', () => {
  async function openEdit(draft: DraftDto, extra: Parameters<typeof mockApi>[0] = {}) {
    const user = userEvent.setup();
    const api = mockApi({ ...session, ...ventures, ...lists([draft]), ...editRoutes, ...extra });
    renderApp();
    const item = await card(draft.title);
    await user.click(within(item).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('form', { name: `Edit ${draft.title}` });
    return { user, form, item, ...api };
  }

  it('has a label on every field and only the brand campaigns to choose from', async () => {
    const { form } = await openEdit(queued);
    for (const label of [
      'Brand',
      'Title',
      'Format',
      'Main platform',
      'Campaign',
      'Pillar',
      'Planned week',
      'Planned weekday',
      'Planned date',
      'Content script',
      'Check notes',
      'Link',
      'Music',
      'Claim 1',
      'Source 1',
    ]) {
      expect(within(form).getByLabelText(label)).toBeInTheDocument();
    }
    const options = within(within(form).getByLabelText('Campaign')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['No campaign', 'Spring launch']);
    expect(within(form).getByLabelText('Campaign')).toHaveValue('Spring launch');
    expect(within(form).getByRole('checkbox', { name: 'LinkedIn' })).toBeChecked();
    expect(within(form).getByRole('checkbox', { name: 'X' })).toBeChecked();
    expect(within(form).queryByRole('checkbox', { name: 'Instagram' })).not.toBeInTheDocument();
  });

  it('changes the campaign choices with the brand', async () => {
    const { form, user } = await openEdit(queued);
    await user.selectOptions(within(form).getByLabelText('Brand'), 'Beta');
    const options = within(within(form).getByLabelText('Campaign')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['No campaign', 'Beta only']);
    expect(within(form).getByLabelText('Campaign')).toHaveValue('');
  });

  it('saves a change, sends the fields and refreshes', async () => {
    let current: DraftDto[] = [queued];
    const { form, user, calls } = await openEdit(queued, {
      'GET /drafts': () => ({ status: 200, body: { drafts: current } }),
      'PATCH /drafts/q1': () => {
        current = [{ ...queued, title: 'A new title', revision: 2 }];
        return {
          status: 200,
          body: { outcome: 'updated', draft: current[0], warnings: ['Alpha has no X account.'] },
        };
      },
    });
    const title = within(form).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'A new title');
    await user.selectOptions(within(form).getByLabelText('Campaign'), 'No campaign');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('article', { name: 'A new title' })).toBeVisible();
    const body = calls.find((call) => call.method === 'PATCH')?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      brandId: BRAND,
      title: 'A new title',
      format: 'carousel',
      platform: 'instagram',
      alsoPostTo: ['linkedin', 'x'],
      campaign: null,
      plannedWeek: null,
      plannedWeekday: null,
      plannedDate: '2027-01-06',
      sources: [{ claim: '24 hours notice', source: 'Example guidance, 2026' }],
    });
    expect(screen.getByRole('status', { name: 'What was done' })).toHaveTextContent(
      'Queued one: Saved. It is waiting to be built. Warning: Alpha has no X account.',
    );
  });

  it('shows the content problems from the shared check and sends nothing', async () => {
    const { form, user, calls } = await openEdit(queued);
    const content = within(form).getByLabelText('Content script');
    await user.clear(content);
    await user.type(content, 'Just some words');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(within(form).getByText('The content script has 2 problems.')).toBeVisible();
    const problems = within(form)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(problems.some((text) => text?.includes('Slides'))).toBe(true);
    expect(problems.some((text) => text?.includes('Caption'))).toBe(true);
    expect(content).toHaveAttribute('aria-invalid', 'true');
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('shows field problems: a missing title, a bad link and half a planned slot', async () => {
    const { form, user, calls } = await openEdit(queued);
    await user.clear(within(form).getByLabelText('Title'));
    await user.type(within(form).getByLabelText('Link'), 'http://example.com');
    await user.type(within(form).getByLabelText('Planned week'), '2');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(within(form).getByText('Title is required.')).toBeVisible();
    expect(within(form).getByText('Link is not valid.')).toBeVisible();
    expect(within(form).getByText('Give both the week and the weekday, or neither.')).toBeVisible();
    expect(within(form).getByText('Use a week and weekday, or a date, not both.')).toBeVisible();
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('shows a refusal from the server in the form and keeps what was typed', async () => {
    const { form, user } = await openEdit(queued, {
      'PATCH /drafts/q1': errorReply(
        422,
        'unknown_campaign',
        'Alpha has no campaign called "Spring launch".',
        [{ path: 'campaign', message: 'No campaign called "Spring launch" for Alpha.' }],
      ),
    });
    const title = within(form).getByLabelText('Title');
    await user.type(title, ' two');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(
      await within(form).findByText('No campaign called "Spring launch" for Alpha.'),
    ).toBeVisible();
    expect(title).toHaveValue('Queued one two');
  });

  it('shows a 409 from the server as a plain message', async () => {
    const { form, user } = await openEdit(queued, {
      'PATCH /drafts/q1': errorReply(409, 'post_locked', 'The post has already gone out.'),
    });
    await user.type(within(form).getByLabelText('Title'), ' two');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Error: The post has already gone out.',
    );
  });

  it('adds and removes a source, and says a build will be redone for a failed draft', async () => {
    const { form, user, calls } = await openEdit(failed, {
      'PATCH /drafts/f1': {
        status: 200,
        body: { outcome: 'updated', draft: { ...failed, state: 'queued' }, warnings: [] },
      },
    });
    expect(
      within(form).getByText(/Saving a change puts this draft back in the queue/),
    ).toBeVisible();
    await user.click(within(form).getByRole('button', { name: 'Add a source' }));
    await user.type(within(form).getByLabelText('Claim 1'), 'A claim');
    await user.type(within(form).getByLabelText('Source 1'), 'A source');
    await user.click(within(form).getByRole('button', { name: 'Add a source' }));
    await user.click(within(form).getByRole('button', { name: 'Remove source 2' }));
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    // The second, removed row is not sent.
    expect(
      (calls.find((call) => call.method === 'PATCH')?.body as { sources: unknown }).sources,
    ).toEqual([{ claim: 'A claim', source: 'A source' }]);
  });

  it('cancels without sending', async () => {
    const { form, user, calls } = await openEdit(queued);
    await user.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('says when the brands and campaigns cannot be loaded', async () => {
    const user = userEvent.setup();
    mockApi({
      ...session,
      ...ventures,
      ...lists([queued]),
      'GET /workspaces/w1/brands': errorReply(500, 'internal_error', 'No brands today.'),
      'GET /workspaces/w1/campaigns': { status: 200, body: { campaigns: [] } },
    });
    renderApp();
    await user.click(within(await card('Queued one')).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Error: No brands today.');
  });
});

describe('the menu entry and the This week line', () => {
  const link = (name: string) => screen.findByRole('link', { name });

  it('puts Drafts before Needs approval, with failed plus waiting as its count', async () => {
    mockApi({ ...session, ...ventures, ...lists([failed, queued, building, built, rejected]) });
    renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const drafts = await within(nav).findByRole('link', { name: 'Drafts 3 waiting or failed' });
    expect(drafts).toHaveAttribute('href', '/drafts');
    const labels = within(nav)
      .getAllByRole('link')
      .map((entry) => entry.textContent);
    expect(labels.findIndex((text) => text?.startsWith('Drafts'))).toBe(
      labels.findIndex((text) => text?.startsWith('Needs approval')) - 1,
    );
  });

  it('has no count when there is nothing to build or fix', async () => {
    mockApi({ ...session, ...ventures, ...lists([built, rejected]) });
    renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByRole('link', { name: 'Drafts' })).toBeInTheDocument();
  });

  it('keeps the other counts when the drafts cannot be read', async () => {
    mockApi({
      ...session,
      ...ventures,
      'GET /drafts': errorReply(500, 'internal_error', 'No drafts today.'),
    });
    renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByRole('link', { name: 'Drafts' })).toBeInTheDocument();
  });

  it('shows a line on This week for waiting and failed drafts, linking to Drafts', async () => {
    mockApi({
      ...session,
      ...ventures,
      ...lists([failed, queued, building]),
      'GET /calendar': { status: 200, body: { entries: [] } },
    });
    renderApp('/');
    const section = await screen.findByRole('region', { name: 'Drafts' });
    expect(section).toHaveTextContent('1 draft could not be built');
    expect(section).toHaveTextContent('2 drafts waiting to be built');
    for (const anchor of within(section).getAllByRole('link')) {
      expect(anchor).toHaveAttribute('href', '/drafts');
    }
    expect(await link('Drafts 3 waiting or failed')).toBeInTheDocument();
  });

  it('shows nothing on This week when no draft waits or failed', async () => {
    mockApi({
      ...session,
      ...ventures,
      ...lists([built, rejected]),
      'GET /calendar': { status: 200, body: { entries: [] } },
    });
    renderApp('/');
    await screen.findByRole('heading', { level: 2, name: 'Needs you' });
    await screen.findByText('Nothing needs you.');
    expect(screen.queryByRole('region', { name: 'Drafts' })).not.toBeInTheDocument();
  });
});

describe('trend drafts', () => {
  const trend = draftDto({
    id: 't1',
    key: 'WB-020',
    title: 'Only staying for one drink',
    format: 'video',
    platform: 'instagram',
    content: 'Hook: One drink.\nBeats:\n- The pub\nCaption: Only one.',
    plannedWeek: null,
    plannedWeekday: null,
    kind: 'trend',
    trendSound: 'https://www.tiktok.com/music/original-sound-123',
    trendUseBy: '2027-01-31',
  });

  const noTrendPosts = { 'GET /trends': { status: 200, body: { items: [], openCount: 0 } } };
  const making = () => screen.findByRole('list', { name: 'Trends being made' });

  it('keeps trend drafts off the Drafts page', async () => {
    mockApi({ ...session, ...ventures, ...lists([trend, queued]) });
    renderApp();
    await card('Queued one');
    expect(screen.queryByRole('article', { name: 'Only staying for one drink' })).toBeNull();
  });

  it('shows a trend being made on Trends, with its sound link and use-by date', async () => {
    mockApi({
      ...session,
      ...ventures,
      ...noTrendPosts,
      ...lists([
        { ...trend, trendSound: 'One drink — https://www.tiktok.com/music/original-sound-123' },
        queued,
      ]),
    });
    renderApp('/trends');
    const item = within(await making()).getByRole('article', {
      name: 'Only staying for one drink',
    });
    expect(within(item).getByRole('link', { name: 'One drink' })).toHaveAttribute(
      'href',
      'https://www.tiktok.com/music/original-sound-123',
    );
    expect(within(item).getByText(/Use by Sun 31 Jan 2027/)).toBeInTheDocument();
    expect(within(item).getByText('Waiting to be made')).toBeInTheDocument();
    expect(within(item).getByText(/The server makes the video by itself/)).toBeInTheDocument();
    // A standard draft is not a trend.
    expect(screen.queryByRole('article', { name: 'Queued one' })).toBeNull();
  });

  it('says why a trend could not be made, and tries again', async () => {
    const user = userEvent.setup();
    let current: DraftDto[] = [
      {
        ...trend,
        state: 'failed',
        resultMessages: [{ level: 'error', rule: 'video-no-hook', detail: 'One drink' }],
      },
    ];
    const { calls } = mockApi({
      ...session,
      ...ventures,
      ...noTrendPosts,
      'GET /drafts': () => ({ status: 200, body: { drafts: current } }),
      'POST /drafts/t1/requeue': () => {
        current = [{ ...trend, state: 'queued', revision: 2 }];
        return { status: 200, body: { draft: current[0] } };
      },
    });
    renderApp('/trends');
    const item = within(await making()).getByRole('article', {
      name: 'Only staying for one drink',
    });
    expect(within(item).getByRole('group', { name: 'Why it could not be made' })).toHaveTextContent(
      'video-no-hook',
    );
    await user.click(within(item).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Waiting to be made')).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/drafts/t1/requeue')).toBe(true);
  });

  it('leaves out built and rejected trend drafts', async () => {
    mockApi({
      ...session,
      ...ventures,
      ...noTrendPosts,
      ...lists([
        { ...trend, state: 'built', postId: 'p7', postApprovalState: 'not_needed' },
        { ...trend, id: 't2', title: 'Rejected trend', state: 'rejected' },
      ]),
    });
    renderApp('/trends');
    expect(await screen.findByText(/There are no trend posts/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Trends being made' })).toBeNull();
  });

  it('makes a draft a trend in the edit form, with a sound and a date', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...session,
      ...ventures,
      ...lists([queued]),
      ...editRoutes,
      'PATCH /drafts/q1': {
        status: 200,
        body: { outcome: 'updated', draft: { ...queued, kind: 'trend' }, warnings: [] },
      },
    });
    renderApp();
    const item = await card('Queued one');
    await user.click(within(item).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('form', { name: 'Edit Queued one' });
    expect(within(form).queryByLabelText('Sound to use (optional)')).not.toBeInTheDocument();
    await user.click(within(form).getByRole('switch', { name: 'Trend' }));
    await user.type(within(form).getByLabelText('Sound to use (optional)'), 'Only one drink');
    await user.type(within(form).getByLabelText('Use by (optional)'), '2027-01-31');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    const body = calls.find((call) => call.method === 'PATCH')?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: 'trend',
      trendSound: 'Only one drink',
      trendUseBy: '2027-01-31',
    });
  });
});

describe('drafts that need game footage', () => {
  const footage = draftDto({
    id: 'g1',
    key: 'WB-T01',
    title: 'Copy the pig',
    format: 'video',
    kind: 'trend',
    buildOn: 'local',
    content:
      'Hook: Copy the pig.\nBeats:\n- Run\nShots:\n- 0–3 s: paddocks — the pig runs from the farmer\n- 3-4.5 s: yard\n\nCaption: Oink.',
  });

  it('shows the shots to record on Trends, and how to make the video', async () => {
    mockApi({
      ...session,
      ...ventures,
      'GET /trends': { status: 200, body: { items: [], openCount: 0 } },
      ...lists([footage]),
    });
    renderApp('/trends');
    const list = await screen.findByRole('list', { name: 'Trends being made' });
    const item = within(list).getByRole('article', { name: 'Copy the pig' });
    const shots = within(item).getByRole('group', { name: 'Shots to record for Copy the pig' });
    expect(shots).toHaveTextContent('python trend_build.py --game');
    const rows = within(shots).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      '0–3 s (3 s): paddocks — the pig runs from the farmer',
      '3–4.5 s (1.5 s): yard',
    ]);
  });

  it('shows a Needs game footage tag and the shots on a standard draft', async () => {
    mockApi({
      ...session,
      ...ventures,
      ...lists([{ ...footage, kind: 'standard' }, draftDto({ title: 'Queued one' })]),
    });
    renderApp();
    const item = await card('Copy the pig');
    expect(within(item).getByText('Needs game footage')).toBeInTheDocument();
    expect(
      within(item).getByRole('group', { name: 'Shots to record for Copy the pig' }),
    ).toBeInTheDocument();
    const other = await card('Queued one');
    expect(within(other).queryByText('Needs game footage')).not.toBeInTheDocument();
  });
});
