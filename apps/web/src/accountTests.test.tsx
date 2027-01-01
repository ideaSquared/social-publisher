import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TEST_CAPTION,
  DEFAULT_TIKTOK_TEST_CAPTION,
  INSTAGRAM_DELETE_PERMISSION_MESSAGE,
  TIKTOK_TEST_NO_PRIVATE_MESSAGE,
  tiktokLeftForYouMessage,
} from '@sp/contracts';
import type { AccountTestDto, AccountTestStepDto, AccountTestStepStatus } from '@sp/contracts';
import {
  accountListItemDto,
  attentionDto,
  errorReply,
  mockApi,
  sessionDto,
} from './test/mockApi.js';
import { ADS, ISQ, TWO_VENTURES, renderApp } from './test/helpers.js';

// A date from another year is shown with its year, so the day is fixed.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const instagram = accountListItemDto({
  id: 'a1',
  workspaceId: ISQ,
  workspaceName: 'ideaSquared',
  brandName: 'Founder notes',
  platform: 'instagram',
  handle: 'ideasquared',
  publishMode: 'automatic',
  connectionStatus: 'connected',
  appDeletion: 'unknown',
});
const facebook = accountListItemDto({
  id: 'a2',
  workspaceId: ADS,
  workspaceName: 'AdoptDontShop',
  brandName: 'AdoptDontShop',
  platform: 'facebook',
  handle: 'Adopt Dont Shop',
  publishMode: 'automatic',
  connectionStatus: 'connected',
  appDeletion: 'app',
});
const refusedInstagram = accountListItemDto({
  id: 'a3',
  workspaceId: ADS,
  workspaceName: 'AdoptDontShop',
  brandName: 'AdoptDontShop',
  platform: 'instagram',
  handle: 'adoptdontshop',
  publishMode: 'automatic',
  connectionStatus: 'connected',
  appDeletion: 'by_hand',
});
const linkedin = accountListItemDto({
  id: 'a4',
  workspaceId: ADS,
  workspaceName: 'AdoptDontShop',
  brandName: 'AdoptDontShop',
  platform: 'linkedin',
  handle: 'Adopt Dont Shop',
  publishMode: 'manual',
  connectionStatus: 'not_connected',
});

const STEPS = ['posting', 'on_platform', 'deleting', 'gone'] as const;

function steps(states: readonly AccountTestStepStatus[]): AccountTestStepDto[] {
  return STEPS.map((step, index) => {
    const status = states[index] ?? 'pending';
    return {
      step,
      status,
      startedAt: status === 'pending' ? null : '2026-12-14T12:00:00.000Z',
      finishedAt: status === 'done' || status === 'failed' ? '2026-12-14T12:00:02.000Z' : null,
      durationMs: status === 'pending' || status === 'skipped' ? null : 2000,
      message: null,
    };
  });
}

function testDto(overrides: Partial<AccountTestDto> = {}): AccountTestDto {
  return {
    id: 't1',
    socialAccountId: 'a1',
    workspaceId: ISQ,
    platform: 'instagram',
    handle: 'ideasquared',
    batchId: null,
    status: 'running',
    caption: DEFAULT_TEST_CAPTION,
    steps: steps(['running']),
    postState: 'not_posted',
    address: null,
    failure: null,
    message: null,
    createdAt: '2026-12-14T12:00:00.000Z',
    startedAt: '2026-12-14T12:00:00.000Z',
    finishedAt: null,
    durationMs: 2000,
    unresolved: false,
    leftForYou: false,
    canRetryDelete: false,
    ...overrides,
  };
}

function routes(accounts = [instagram, facebook, refusedInstagram, linkedin]) {
  return {
    ...TWO_VENTURES,
    'GET /accounts': { status: 200, body: { accounts } },
    'GET /account-tests': { status: 200, body: { tests: [] } },
  };
}

const sequence = <T,>(replies: readonly T[]) => {
  let next = 0;
  return () => {
    const reply = replies[Math.min(next, replies.length - 1)];
    next += 1;
    return reply as T;
  };
};

describe('the confirmation before a test', () => {
  it('says plainly that a real post will appear, shows the image and caption, and posts nothing yet', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(routes());
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test Instagram @ideasquared' }));
    const section = screen.getByRole('region', { name: 'Test Instagram @ideasquared' });
    expect(section).toHaveFocus();
    expect(within(section).getByText(/A real post will appear publicly/)).toBeVisible();
    expect(within(section).getByText(/Followers may see it, or be notified/)).toBeVisible();
    expect(within(section).getByText(/counts toward Instagram's posting limits/)).toBeVisible();
    expect(within(section).getByRole('img', { name: /the words Connection test/ })).toHaveAttribute(
      'src',
      '/api/v1/account-tests/image',
    );
    expect(within(section).getByRole('textbox', { name: 'Caption of the test post' })).toHaveValue(
      DEFAULT_TEST_CAPTION,
    );
    expect(
      within(section).getByText(/The app has not tried deleting on Instagram yet\. It will try\./),
    ).toBeVisible();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    await user.click(within(section).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Test Instagram @ideasquared' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Test Instagram @ideasquared' })).toHaveFocus();
  });

  it('skips an Instagram account that refused deleting unless it is ticked', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes(),
      'POST /account-tests': {
        status: 201,
        body: { tests: [testDto({ status: 'queued', steps: steps([]) })], refused: [] },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test all connected accounts' }));
    const section = screen.getByRole('region', { name: 'Test all connected accounts' });
    const boxes = within(section).getAllByRole('checkbox');
    expect(boxes).toHaveLength(3);
    const refused = within(section).getByRole('checkbox', { name: /adoptdontshop/ });
    expect(refused).not.toBeChecked();
    expect(
      within(section).getByText(
        'Instagram has refused to let this app delete posts, so you would have to delete the test post on Instagram yourself. This account is not ticked.',
      ),
    ).toBeVisible();
    expect(within(section).getByRole('checkbox', { name: /Adopt Dont Shop/ })).toBeChecked();
    expect(within(section).getByText('The app deletes the test post itself.')).toBeVisible();
    // The account by hand is not offered at all.
    expect(within(section).queryByText(/LinkedIn/)).toBeNull();

    await user.click(within(section).getByRole('button', { name: 'Post a test and delete it' }));
    const body = calls.find((call) => call.method === 'POST')?.body;
    expect(body).toEqual({
      accountIds: ['a1', 'a2'],
      caption: DEFAULT_TEST_CAPTION,
      confirmManualDeletion: [],
      tiktokConsent: [],
    });
  });

  it('sends the account the person ticked, with their agreement to delete by hand, and the edited caption', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes([refusedInstagram]),
      'POST /account-tests': {
        status: 201,
        body: { tests: [testDto({ socialAccountId: 'a3' })], refused: [] },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test Instagram @adoptdontshop' }));
    const section = screen.getByRole('region', { name: 'Test Instagram @adoptdontshop' });
    const box = within(section).getByRole('checkbox');
    expect(box).not.toBeChecked();
    expect(
      within(section).getByRole('button', { name: 'Post a test and delete it' }),
    ).toBeDisabled();
    await user.click(box);
    const caption = within(section).getByRole('textbox', { name: 'Caption of the test post' });
    await user.clear(caption);
    await user.type(caption, 'Hello from a test');
    await user.click(within(section).getByRole('button', { name: 'Post a test and delete it' }));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      accountIds: ['a3'],
      caption: 'Hello from a test',
      confirmManualDeletion: ['a3'],
      tiktokConsent: [],
    });
  });

  it('offers no test for an account the app does not post to, and says so', async () => {
    mockApi(routes());
    renderApp('/accounts');
    await screen.findAllByRole('table');
    expect(screen.queryByRole('button', { name: /Test LinkedIn/ })).toBeNull();
    // The row says it briefly. The panel has no Test part, and says it is posted by hand.
    const row = screen.getByRole('button', { name: /Manage LinkedIn/ }).closest('tr');
    expect(within(row as HTMLElement).getByText('Nothing to test')).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: /Manage LinkedIn/ }));
    const panel = screen.getByRole('dialog', { name: /LinkedIn/ });
    expect(within(panel).getByText('Posted by hand')).toBeVisible();
    expect(within(panel).queryByRole('heading', { name: 'Test' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Test this account' })).toBeNull();
  });

  it('offers no test to someone who cannot manage the venture', async () => {
    mockApi({
      ...routes([instagram]),
      'GET /auth/session': { status: 200, body: sessionDto('member') },
      'GET /workspaces': {
        status: 200,
        body: {
          workspaces: [{ ...TWO_VENTURES['GET /workspaces'].body.workspaces[0], canManage: false }],
        },
      },
    });
    renderApp('/accounts');
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /^Test / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Test all connected accounts' })).toBeNull();
  });

  it('shows the literal reason when the server declines an account', async () => {
    const user = userEvent.setup();
    mockApi({
      ...routes([instagram]),
      'POST /account-tests': {
        status: 201,
        body: {
          tests: [],
          refused: [
            {
              accountId: 'a1',
              message:
                "@ideasquared has been tested 3 times in the last hour. A test is a real post and counts toward Instagram's limits. Try again in 12 minutes.",
            },
          ],
        },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test Instagram @ideasquared' }));
    await user.click(screen.getByRole('button', { name: 'Post a test and delete it' }));
    expect(await screen.findByText(/has been tested 3 times in the last hour/)).toBeVisible();
  });
});

describe('testing a YouTube account', () => {
  const youtube = accountListItemDto({
    id: 'a9',
    workspaceId: ISQ,
    workspaceName: 'ideaSquared',
    brandName: 'Wellyboot Games',
    platform: 'youtube',
    handle: 'wellybootgames',
    publishMode: 'automatic',
    connectionStatus: 'connected',
    appDeletion: 'app',
  });

  it('is ticked by default in Test all, says the video is private and that the app deletes it', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes([facebook, youtube]),
      'POST /account-tests': {
        status: 201,
        body: { tests: [testDto({ socialAccountId: 'a9' })], refused: [] },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test all connected accounts' }));
    const section = screen.getByRole('region', { name: 'Test all connected accounts' });
    expect(within(section).getByRole('checkbox', { name: /wellybootgames/ })).toBeChecked();
    expect(
      within(section).getByText(/A test video will be uploaded to YouTube as private/),
    ).toBeVisible();
    expect(
      within(section).getByText(
        'The test video is uploaded as private, so nobody else can see it. The app deletes it itself and checks that it is gone.',
      ),
    ).toBeVisible();
    await user.click(within(section).getByRole('button', { name: 'Post a test and delete it' }));
    const body = calls.find((call) => call.method === 'POST')?.body as { accountIds: string[] };
    expect(body.accountIds).toEqual(['a2', 'a9']);
  });

  it('offers a private test video when YouTube is the only account', async () => {
    const user = userEvent.setup();
    mockApi(routes([youtube]));
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test YouTube @wellybootgames' }));
    const section = screen.getByRole('region', { name: 'Test YouTube @wellybootgames' });
    expect(within(section).queryByText(/A real post will appear publicly/)).toBeNull();
    expect(
      within(section).getByRole('button', { name: 'Post a private test video' }),
    ).toBeVisible();
  });
});

describe('a test in progress', () => {
  it('shows the four steps with literal statuses and times, and ends with a result', async () => {
    const user = userEvent.setup();
    const poll = sequence<AccountTestDto[]>([
      [],
      [testDto({ steps: steps(['done', 'running']) })],
      [
        testDto({
          status: 'passed',
          steps: steps(['done', 'done', 'done', 'done']),
          postState: 'deleted',
          finishedAt: '2026-12-14T12:00:09.000Z',
          durationMs: 9000,
        }),
      ],
    ]);
    mockApi({
      ...routes([instagram]),
      'POST /account-tests': {
        status: 201,
        body: { tests: [testDto({ status: 'queued', steps: steps([]) })], refused: [] },
      },
      'GET /account-tests': () => ({ status: 200, body: { tests: poll() } }),
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test Instagram @ideasquared' }));
    await user.click(screen.getByRole('button', { name: 'Post a test and delete it' }));

    const run = await screen.findByRole('region', { name: 'Instagram @ideasquared' });
    const list = within(run).getByRole('list', {
      name: 'Steps of the test of Instagram @ideasquared',
    });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.firstChild?.textContent),
    ).toEqual(['Posting', 'On Instagram', 'Deleting', 'Gone']);
    // Then the first poll: posting done, on Instagram in progress.
    expect(await within(run).findByText('In progress', {}, { timeout: 4000 })).toBeVisible();
    expect(within(run).getByText('Testing now.')).toBeVisible();
    // And the last: everything done, with the time taken.
    expect(
      await within(run).findByText(
        'Passed. The test post was posted, found, deleted and confirmed gone. Took 9 seconds.',
        {},
        { timeout: 4000 },
      ),
    ).toBeVisible();
    expect(within(run).getAllByText('Done')).toHaveLength(4);
  });

  it('keeps showing a test that is running after the page is loaded again', async () => {
    mockApi({
      ...routes([instagram]),
      'GET /account-tests': {
        status: 200,
        body: { tests: [testDto({ steps: steps(['done', 'done', 'running']) })] },
      },
    });
    renderApp('/accounts');
    const run = await screen.findByRole('region', { name: 'Instagram @ideasquared' });
    expect(within(run).getByText('In progress')).toBeVisible();
    expect(within(run).getAllByText('Done')).toHaveLength(2);
    // No confirmation is asked for again.
    expect(screen.queryByRole('button', { name: 'Post a test and delete it' })).toBeNull();
  });

  it('keeps a test that was running when the page was loaded on show after it ends', async () => {
    const poll = sequence<AccountTestDto[]>([
      [testDto({ steps: steps(['done', 'running']) })],
      [
        testDto({
          status: 'passed',
          steps: steps(['done', 'done', 'done', 'done']),
          postState: 'deleted',
          finishedAt: '2026-12-14T12:00:09.000Z',
          durationMs: 9000,
        }),
      ],
    ]);
    mockApi({
      ...routes([instagram]),
      'GET /account-tests': () => ({ status: 200, body: { tests: poll() } }),
    });
    renderApp('/accounts');
    const run = await screen.findByRole('region', { name: 'Instagram @ideasquared' });
    expect(
      await within(run).findByText(/^Passed\. The test post was posted/, {}, { timeout: 4000 }),
    ).toBeVisible();
  });

  it('shows a queued test as waiting for the one before it', async () => {
    mockApi({
      ...routes([instagram, facebook]),
      'GET /account-tests': {
        status: 200,
        body: {
          tests: [
            testDto({ id: 't1', steps: steps(['running']), batchId: 'b' }),
            testDto({
              id: 't2',
              socialAccountId: 'a2',
              platform: 'facebook',
              handle: 'Adopt Dont Shop',
              status: 'queued',
              steps: steps([]),
              startedAt: null,
              durationMs: null,
              batchId: 'b',
              createdAt: '2026-12-14T12:00:01.000Z',
            }),
          ],
        },
      },
    });
    renderApp('/accounts');
    const queued = await screen.findByRole('region', { name: 'Facebook Adopt Dont Shop' });
    expect(within(queued).getByText('Waiting for the test before it to finish.')).toBeVisible();
    expect(within(queued).getAllByText('Waiting')).toHaveLength(4);
  });
});

describe('a test that did not finish cleanly', () => {
  const stuck = testDto({
    status: 'failed',
    steps: steps(['done', 'done', 'failed', 'skipped']),
    postState: 'live',
    address: 'https://www.instagram.com/p/abc/',
    failure: 'permission_refused',
    message: `The test post was published but could not be deleted. It is still on Instagram at https://www.instagram.com/p/abc/. Delete it there. ${INSTAGRAM_DELETE_PERMISSION_MESSAGE}`,
    finishedAt: '2026-12-14T12:00:09.000Z',
    durationMs: 9000,
    unresolved: true,
    canRetryDelete: true,
  });

  it('says what state the platform is in, links the post, and stays until it is dealt with', async () => {
    mockApi({
      ...routes([instagram]),
      'GET /account-tests': { status: 200, body: { tests: [stuck] } },
    });
    renderApp('/accounts');
    const run = await screen.findByRole('region', { name: 'Instagram @ideasquared' });
    expect(
      within(run).getByText(/It is still on Instagram at https:\/\/www\.instagram\.com\/p\/abc\//),
    ).toBeVisible();
    expect(within(run).getByText(/Add `instagram_manage_contents`/)).toBeVisible();
    expect(
      within(run).getByRole('link', { name: 'Open the test post on Instagram' }),
    ).toHaveAttribute('href', 'https://www.instagram.com/p/abc/');
    expect(within(run).getByRole('button', { name: 'Try deleting again' })).toBeVisible();
    expect(within(run).getByRole('button', { name: 'Mark as deleted' })).toBeVisible();
    expect(within(run).getAllByText('Skipped')).toHaveLength(1);
  });

  it('tries deleting again, and then shows the new result', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes([instagram]),
      'GET /account-tests': { status: 200, body: { tests: [stuck] } },
      'POST /account-tests/t1/retry-delete': {
        status: 200,
        body: { test: testDto({ steps: steps(['done', 'done', 'running']) }) },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Try deleting again' }));
    expect(calls.some((call) => call.path === '/account-tests/t1/retry-delete')).toBe(true);
    const run = await screen.findByRole('region', { name: 'Instagram @ideasquared' });
    expect(await within(run).findByText('Testing now.')).toBeVisible();
  });

  it('asks before marking it as deleted, and shows the refusal while it is still there', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...routes([instagram]),
      'GET /account-tests': { status: 200, body: { tests: [stuck] } },
      'POST /account-tests/t1/resolve': errorReply(
        409,
        'conflict',
        'This test post is still on Instagram. Delete it there first.',
      ),
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Mark as deleted' }));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm mark as deleted' }));
    expect(
      await screen.findByText('This test post is still on Instagram. Delete it there first.'),
    ).toBeVisible();
  });

  it('is shown on the account row as the last test, failed', async () => {
    mockApi(
      routes([
        {
          ...instagram,
          lastTest: {
            id: 't1',
            status: 'failed',
            finishedAt: '2026-12-14T12:00:09.000Z',
            durationMs: 9000,
            unresolved: true,
            leftForYou: false,
            message: stuck.message,
          },
        },
      ]),
    );
    renderApp('/accounts');
    const row = (await screen.findByRole('button', { name: /^Manage Instagram/ })).closest('tr');
    expect(within(row as HTMLElement).getByText('Failed, 14 Dec')).toBeVisible();
    expect(within(row as HTMLElement).getByText('Last test failed')).toBeVisible();
    expect(
      within(row as HTMLElement).getByText('The test post may still be on Instagram'),
    ).toBeVisible();
    // The full detail is in the row's panel: the test in one line, what to do under Status.
    await userEvent
      .setup()
      .click(within(row as HTMLElement).getByRole('button', { name: /^Manage/ }));
    const panel = await screen.findByRole('dialog', { name: /^Instagram/ });
    expect(
      within(panel).getByText('Last tested: failed, 14 Dec 2026, 12:00 UTC (9 seconds).'),
    ).toBeVisible();
    expect(within(panel).getByText('The test post may still be on Instagram.')).toBeVisible();
    expect(within(panel).getByRole('button', { name: /^Delete test post for/ })).toHaveClass(
      'secondary',
    );
  });

  it('is on This week under "Needs you" until it is dealt with', async () => {
    mockApi({
      ...TWO_VENTURES,
      'GET /calendar': { status: 200, body: { entries: [] } },
      'GET /attention': {
        status: 200,
        body: attentionDto({
          counts: {
            failed: 0,
            unknownResult: 0,
            accountsNeedingReconnection: 0,
            readyToPost: 0,
            awaitingApproval: 0,
            testPostsLeftLive: 1,
          },
          testPostsLeftLive: [
            {
              testId: 't1',
              accountId: 'a1',
              workspaceId: ISQ,
              workspaceName: 'ideaSquared',
              platform: 'instagram',
              handle: 'ideasquared',
              address: 'https://www.instagram.com/p/abc/',
              message: stuck.message ?? '',
            },
          ],
        }),
      },
    });
    renderApp('/');
    expect(
      await screen.findByText(
        (_content, element) =>
          element?.tagName === 'STRONG' && element.textContent === '1 test post may still be live',
      ),
    ).toBeVisible();
    expect(screen.getByText(/It is still on Instagram at/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the account' })).toHaveAttribute(
      'href',
      '/accounts?account=a1',
    );
  });
});

// ---------- TikTok: a post-only test ----------

const tiktok = accountListItemDto({
  id: 'a5',
  workspaceId: ISQ,
  workspaceName: 'ideaSquared',
  brandName: 'Founder notes',
  platform: 'tiktok',
  handle: 'ideasquared_tt',
  publishMode: 'automatic',
  connectionStatus: 'connected',
  appDeletion: 'by_hand',
});

const creator = {
  nickname: 'Idea Squared',
  username: 'ideasquared_tt',
  privacyOptions: ['SELF_ONLY'],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: true,
  maxVideoDurationSec: 600,
  privateOnly: true,
};

const TIKTOK_STEPS = ['posting', 'processing', 'published', 'deleting', 'gone'] as const;

function tiktokSteps(states: readonly AccountTestStepStatus[]): AccountTestStepDto[] {
  return TIKTOK_STEPS.map((step, index) => {
    const status = states[index] ?? 'pending';
    return {
      step,
      status,
      startedAt: status === 'pending' ? null : '2026-12-14T12:00:00.000Z',
      finishedAt: status === 'pending' || status === 'running' ? null : '2026-12-14T12:00:02.000Z',
      durationMs: status === 'pending' || status === 'skipped' ? null : 2000,
      message:
        step === 'deleting' && status === 'not_possible'
          ? 'TikTok does not let apps delete posts.'
          : step === 'gone' && status === 'not_possible'
            ? 'TikTok does not let apps look up a post.'
            : null,
    };
  });
}

const leftForYou = testDto({
  id: 't9',
  socialAccountId: 'a5',
  platform: 'tiktok',
  handle: 'ideasquared_tt',
  caption: DEFAULT_TIKTOK_TEST_CAPTION,
  status: 'passed',
  steps: tiktokSteps(['done', 'done', 'done', 'not_possible', 'not_possible']),
  postState: 'left_for_you',
  message: tiktokLeftForYouMessage(null),
  finishedAt: '2026-12-14T12:00:09.000Z',
  durationMs: 9000,
  leftForYou: true,
});

function tiktokRoutes(accounts = [instagram, tiktok], creatorReply: unknown = { creator }) {
  return {
    ...routes(accounts),
    'GET /accounts/a5/tiktok/creator-info':
      creatorReply === 'error'
        ? errorReply(409, 'conflict', 'TikTok no longer accepts this connection.')
        : { status: 200, body: creatorReply },
  };
}

describe('the confirmation before a TikTok test', () => {
  it('shows the creator name, the video, "Only me" and the consent line, and needs the consent ticked', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...tiktokRoutes([tiktok]),
      'POST /account-tests': {
        status: 201,
        body: { tests: [testDto({ socialAccountId: 'a5', platform: 'tiktok' })], refused: [] },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test TikTok @ideasquared_tt' }));
    const section = screen.getByRole('region', { name: 'Test TikTok @ideasquared_tt' });
    expect(await within(section).findByText('Idea Squared')).toBeVisible();
    expect(within(section).getByText(/Who can view it:/)).toHaveTextContent('Only me');
    expect(within(section).getByText(/Comments, Duet and Stitch are off/)).toBeVisible();
    expect(within(section).getByText(/Posting as/)).toHaveTextContent('Idea Squared');
    // Nothing about TikTok is promised until the account is ticked.
    const account = within(section).getByRole('checkbox', { name: /@ideasquared_tt/ });
    await user.click(account);
    expect(within(section).getByText(/The app cannot delete TikTok posts/)).toBeVisible();
    expect(within(section).queryByText(/A real post will appear publicly/)).toBeNull();
    await user.click(account);
    expect(within(section).getByLabelText(/The test video:/)).toHaveAttribute(
      'src',
      '/api/v1/account-tests/video',
    );
    expect(within(section).getByRole('textbox', { name: 'Caption of the test post' })).toHaveValue(
      DEFAULT_TIKTOK_TEST_CAPTION,
    );
    expect(within(section).getByRole('link', { name: 'Music Usage Confirmation' })).toBeVisible();

    // The account is not ticked by default, so nothing can be sent.
    const consent = within(section).getByRole('checkbox', {
      name: /By posting, you agree to TikTok.s Music Usage Confirmation/,
    });
    const submit = within(section).getByRole('button', { name: 'Post a private test video' });
    expect(account).not.toBeChecked();
    expect(consent).toBeDisabled();
    expect(submit).toBeDisabled();
    await user.click(account);
    expect(consent).toBeEnabled();
    expect(consent).not.toBeChecked();
    expect(submit).toBeDisabled();
    await user.click(consent);
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      accountIds: ['a5'],
      caption: DEFAULT_TIKTOK_TEST_CAPTION,
      confirmManualDeletion: ['a5'],
      tiktokConsent: ['a5'],
    });
  });

  it('cannot be tested when TikTok does not offer "Only me"', async () => {
    const user = userEvent.setup();
    mockApi(
      tiktokRoutes([tiktok], {
        creator: { ...creator, privacyOptions: ['PUBLIC_TO_EVERYONE'], privateOnly: false },
      }),
    );
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test TikTok @ideasquared_tt' }));
    const section = screen.getByRole('region', { name: 'Test TikTok @ideasquared_tt' });
    expect(await within(section).findByText(TIKTOK_TEST_NO_PRIVATE_MESSAGE)).toBeVisible();
    await user.click(within(section).getByRole('checkbox', { name: /@ideasquared_tt/ }));
    expect(within(section).queryByRole('checkbox', { name: /Music Usage/ })).toBeNull();
    expect(
      within(section).getByRole('button', { name: 'Post a private test video' }),
    ).toBeDisabled();
  });

  it('says when TikTok cannot be asked, and does not allow the test', async () => {
    const user = userEvent.setup();
    mockApi(tiktokRoutes([tiktok], 'error'));
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test TikTok @ideasquared_tt' }));
    const section = screen.getByRole('region', { name: 'Test TikTok @ideasquared_tt' });
    expect(
      await within(section).findByText(/TikTok no longer accepts this connection/),
    ).toBeVisible();
    await user.click(within(section).getByRole('checkbox', { name: /@ideasquared_tt/ }));
    expect(
      within(section).getByRole('button', { name: 'Post a private test video' }),
    ).toBeDisabled();
  });

  it('skips TikTok by default in "Test all connected accounts" unless it is ticked', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi({
      ...tiktokRoutes(),
      'POST /account-tests': {
        status: 201,
        body: { tests: [testDto({ status: 'queued', steps: steps([]) })], refused: [] },
      },
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test all connected accounts' }));
    const section = screen.getByRole('region', { name: 'Test all connected accounts' });
    expect(within(section).getByRole('checkbox', { name: /@ideasquared_tt/ })).not.toBeChecked();
    expect(within(section).getByRole('checkbox', { name: /@ideasquared \(/ })).toBeChecked();
    expect(
      within(section).getByText(/This account is not ticked\./, { selector: 'p' }),
    ).toBeVisible();
    // The public-post warning stays, for Instagram. No TikTok warning while it is not ticked.
    expect(within(section).getByText(/A real post will appear publicly/)).toBeVisible();
    expect(within(section).queryByText(/posted to TikTok as/)).toBeNull();
    await user.click(within(section).getByRole('button', { name: 'Post a test and delete it' }));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      accountIds: ['a1'],
      caption: DEFAULT_TEST_CAPTION,
      confirmManualDeletion: [],
      tiktokConsent: [],
    });
  });
});

describe('a TikTok test in progress and after it', () => {
  it('shows Posting, Processing at TikTok and Published, then Not possible for the rest, and a reminder', async () => {
    const user = userEvent.setup();
    // Nothing is listed until the test has been started; then it runs and ends.
    let started = false;
    const later = sequence<AccountTestDto[]>([
      [
        testDto({
          ...leftForYou,
          status: 'running',
          steps: tiktokSteps(['done', 'running']),
          postState: 'not_posted',
          message: null,
          leftForYou: false,
        }),
      ],
      [leftForYou],
    ]);
    const poll = (): AccountTestDto[] => (started ? later() : []);
    mockApi({
      ...tiktokRoutes([tiktok]),
      'POST /account-tests': () => {
        started = true;
        return {
          status: 201,
          body: {
            tests: [
              testDto({
                socialAccountId: 'a5',
                platform: 'tiktok',
                handle: 'ideasquared_tt',
                status: 'queued',
                steps: tiktokSteps([]),
              }),
            ],
            refused: [],
          },
        };
      },
      'GET /account-tests': () => ({ status: 200, body: { tests: poll() } }),
    });
    renderApp('/accounts');
    await user.click(await screen.findByRole('button', { name: 'Test TikTok @ideasquared_tt' }));
    const section = screen.getByRole('region', { name: 'Test TikTok @ideasquared_tt' });
    await user.click(await within(section).findByRole('checkbox', { name: /@ideasquared_tt/ }));
    await user.click(within(section).getByRole('checkbox', { name: /Music Usage/ }));
    await user.click(within(section).getByRole('button', { name: 'Post a private test video' }));

    // The run is shown again as it changes, so it is looked up again each time.
    const runNow = () => screen.getByRole('region', { name: 'TikTok @ideasquared_tt' });
    await screen.findByRole('region', { name: 'TikTok @ideasquared_tt' });
    const list = within(runNow()).getByRole('list', {
      name: 'Steps of the test of TikTok @ideasquared_tt',
    });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.firstChild?.textContent),
    ).toEqual(['Posting', 'Processing at TikTok', 'Published', 'Deleting', 'Gone']);
    expect(await screen.findByText('In progress', {}, { timeout: 4000 })).toBeVisible();
    // The end: passed, with one thing left for the person.
    expect(
      await screen.findByText(
        /^Passed\. The test video was posted to TikTok as private/,
        {},
        {
          timeout: 4000,
        },
      ),
    ).toHaveTextContent('The app cannot delete TikTok posts. Delete it in TikTok.');
    expect(within(runNow()).getAllByText('Not possible')).toHaveLength(2);
    expect(within(runNow()).getByText('TikTok does not let apps delete posts.')).toBeVisible();
    expect(within(runNow()).getByRole('button', { name: 'I have deleted it' })).toBeVisible();
    expect(within(runNow()).queryByRole('button', { name: 'Try deleting again' })).toBeNull();
    // It is not an alarm: no "may still be live" wording.
    expect(within(runNow()).queryByText(/may still be/)).toBeNull();
  });

  it('keeps the reminder after a reload and in "Last tested" until the person says it is deleted', async () => {
    const user = userEvent.setup();
    let acknowledged = false;
    const { calls } = mockApi({
      ...tiktokRoutes([
        {
          ...tiktok,
          lastTest: {
            id: 't9',
            status: 'passed',
            finishedAt: '2026-12-14T12:00:09.000Z',
            durationMs: 9000,
            unresolved: false,
            leftForYou: true,
            message: leftForYou.message,
          },
        },
      ]),
      'GET /account-tests': () => ({
        status: 200,
        body: { tests: [acknowledged ? { ...leftForYou, leftForYou: false } : leftForYou] },
      }),
      'POST /account-tests/t9/resolve': () => {
        acknowledged = true;
        return { status: 200, body: { test: { ...leftForYou, leftForYou: false } } };
      },
    });
    renderApp('/accounts');
    const row = (await screen.findByRole('button', { name: /^Manage TikTok/ })).closest('tr');
    expect(
      within(row as HTMLElement).getByText('Passed, test video still on TikTok'),
    ).toBeVisible();
    expect(within(row as HTMLElement).getByText('Test post to delete')).toBeVisible();
    expect(
      within(row as HTMLElement).getByRole('button', { name: /^Delete test post/ }),
    ).toBeVisible();
    const run = await screen.findByRole('region', { name: 'TikTok @ideasquared_tt' });
    await user.click(within(run).getByRole('button', { name: 'I have deleted it' }));
    expect(calls.some((call) => call.path === '/account-tests/t9/resolve')).toBe(true);
    expect(await within(run).findByText(/You said you deleted it\./)).toBeVisible();
    expect(within(run).queryByRole('button', { name: 'I have deleted it' })).toBeNull();
  });

  it("sends the panel's Delete test post to the test results, and closes the panel", async () => {
    const user = userEvent.setup();
    mockApi({
      ...tiktokRoutes([
        {
          ...tiktok,
          lastTest: {
            id: 't9',
            status: 'passed',
            finishedAt: '2026-12-14T12:00:09.000Z',
            durationMs: 9000,
            unresolved: false,
            leftForYou: true,
            message: leftForYou.message,
          },
        },
      ]),
      'GET /account-tests': { status: 200, body: { tests: [leftForYou] } },
    });
    renderApp(`/accounts?account=${tiktok.id}`);
    const panel = await screen.findByRole('dialog', { name: 'TikTok @ideasquared_tt' });
    await screen.findByRole('region', { name: 'TikTok @ideasquared_tt' });
    const main = within(panel).getByRole('button', { name: /^Delete test post/ });
    expect(main).toHaveClass('secondary');
    await user.click(main);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'TikTok @ideasquared_tt' })).toBeNull(),
    );
    expect(screen.getByRole('heading', { name: 'Connection tests' })).toHaveFocus();
  });
});
