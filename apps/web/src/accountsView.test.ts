import { describe, expect, it } from 'vitest';
import type { AccountLastTestDto } from '@sp/contracts';
import { accountListItemDto } from './test/mockApi.js';
import {
  countsText,
  describeAccount,
  lastTestedShort,
  shortDate,
  summaryText,
} from './accountsView.js';
import type { ViewContext } from './accountsView.js';

const NOW = new Date('2026-12-15T12:00:00.000Z');
const manager: ViewContext = { canManage: true, managesOrganisation: true, now: NOW };
const member: ViewContext = { canManage: false, managesOrganisation: false, now: NOW };

function test(overrides: Partial<AccountLastTestDto> = {}): AccountLastTestDto {
  return {
    id: 't1',
    status: 'passed',
    finishedAt: '2026-12-15T09:00:20.000Z',
    durationMs: 20000,
    unresolved: false,
    leftForYou: false,
    message: null,
    ...overrides,
  };
}

describe('the state and next step of each kind of account', () => {
  it('is connected and offers Test when the app posts and the login works', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'instagram',
        publishMode: 'automatic',
        connectionStatus: 'connected',
      }),
      manager,
    );
    expect(view).toMatchObject({ tone: 'ok', label: 'Connected', needsYou: false });
    expect(view.action).toEqual({ kind: 'test', label: 'Test' });
  });

  it('offers no step to a person who cannot manage the venture', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'instagram',
        publishMode: 'automatic',
        connectionStatus: 'connected',
      }),
      member,
    );
    expect(view.action).toBeUndefined();
  });

  it('says a Meta login has expired once its date has passed, and offers Reconnect Meta', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'instagram',
        publishMode: 'automatic',
        connectionStatus: 'needs_attention',
        connectionExpiresAt: '2026-12-01T00:00:00.000Z',
      }),
      manager,
    );
    expect(view).toMatchObject({
      tone: 'needs_you',
      label: 'Needs reconnection',
      detail: 'Meta login expired',
      needsYou: true,
    });
    expect(view.action).toEqual({ kind: 'meta', label: 'Reconnect Meta' });
  });

  it('does not say expired for a Meta login that has not reached its date', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'facebook',
        publishMode: 'automatic',
        connectionStatus: 'needs_attention',
        connectionExpiresAt: '2027-01-01T00:00:00.000Z',
      }),
      manager,
    );
    expect(view.detail).toBe('Meta no longer accepts the login');
  });

  it('offers Connect Meta for an Instagram account that is not connected', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'instagram',
        publishMode: 'automatic',
        connectionStatus: 'not_connected',
      }),
      manager,
    );
    expect(view).toMatchObject({
      label: 'Not connected',
      detail: 'Not connected to Meta',
      needsYou: true,
    });
    expect(view.action).toEqual({ kind: 'meta', label: 'Connect Meta' });
  });

  it('offers Connect TikTok, and says why, for a TikTok account that is posted by hand', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'tiktok',
        publishMode: 'manual',
        connectionStatus: 'not_connected',
      }),
      manager,
    );
    expect(view).toMatchObject({
      tone: 'hand',
      label: 'Posted by hand',
      detail: 'Not connected to TikTok',
      needsYou: false,
    });
    expect(view.action).toEqual({ kind: 'tiktok', label: 'Connect TikTok' });
  });

  it('gives the reason TikTok gave when a TikTok login has to be redone', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'tiktok',
        publishMode: 'automatic',
        connectionStatus: 'needs_attention',
        tiktok: {
          state: 'needs_attention',
          username: 'a',
          nickname: null,
          message: 'TikTok refused the login.',
          privateOnly: null,
        },
      }),
      manager,
    );
    expect(view).toMatchObject({
      label: 'Needs reconnection',
      detail: 'TikTok refused the login.',
      needsYou: true,
    });
    expect(view.action).toEqual({ kind: 'tiktok', label: 'Reconnect TikTok' });
  });

  it('offers Connect YouTube, and says why, for a YouTube account that is posted by hand', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'youtube',
        publishMode: 'manual',
        connectionStatus: 'not_connected',
      }),
      manager,
    );
    expect(view).toMatchObject({
      tone: 'hand',
      label: 'Posted by hand',
      detail: 'Not connected to YouTube',
      needsYou: false,
    });
    expect(view.action).toEqual({ kind: 'youtube', label: 'Connect YouTube' });
    expect(
      describeAccount(accountListItemDto({ platform: 'youtube', publishMode: 'manual' }), member)
        .action,
    ).toBeUndefined();
  });

  it('gives Google’s reason, and offers Reconnect YouTube, when a YouTube login has to be redone', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'youtube',
        publishMode: 'automatic',
        connectionStatus: 'needs_attention',
        youtube: {
          state: 'needs_attention',
          channelTitle: 'Wellyboot Games',
          channelHandle: 'WellybootGames',
          channelId: 'UCabc',
          message: 'Google refused the login.',
        },
      }),
      manager,
    );
    expect(view).toMatchObject({
      label: 'Needs reconnection',
      detail: 'Google refused the login.',
      needsYou: true,
    });
    expect(view.action).toEqual({ kind: 'youtube', label: 'Reconnect YouTube' });
  });

  it('offers Connect LinkedIn, then Link a page, for a LinkedIn account that is not linked', () => {
    const unlinked = accountListItemDto({
      platform: 'linkedin',
      publishMode: 'manual',
      connectionStatus: 'not_connected',
    });
    const view = describeAccount(unlinked, manager);
    expect(view).toMatchObject({
      tone: 'hand',
      label: 'Posted by hand',
      detail: 'Not linked to a LinkedIn page',
      needsYou: false,
    });
    expect(view.action).toEqual({ kind: 'linkedin', label: 'Connect LinkedIn' });
    expect(describeAccount(unlinked, { ...manager, linkedinConnected: true }).action).toEqual({
      kind: 'linkedin',
      label: 'Link a page',
    });
    // Only an organisation owner or admin links pages.
    expect(describeAccount(unlinked, member).action).toBeUndefined();
  });

  it('gives LinkedIn’s reason, and offers Reconnect LinkedIn, when the login has ended', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'linkedin',
        publishMode: 'automatic',
        connectionStatus: 'needs_attention',
        linkedin: {
          state: 'needs_attention',
          pageName: 'CreatrGrid',
          vanityName: 'creatrgrid',
          kind: 'showcase',
          loginEndsAt: '2026-12-01T00:00:00.000Z',
          message: 'LinkedIn no longer accepts the login.',
        },
      }),
      manager,
    );
    expect(view).toMatchObject({
      label: 'Needs reconnection',
      detail: 'LinkedIn no longer accepts the login.',
      needsYou: true,
    });
    expect(view.action).toEqual({ kind: 'linkedin', label: 'Reconnect LinkedIn' });
  });

  it('offers Test for a LinkedIn account linked to a page', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'linkedin',
        publishMode: 'automatic',
        connectionStatus: 'connected',
      }),
      manager,
    );
    expect(view).toMatchObject({ tone: 'ok', label: 'Connected' });
    expect(view.action).toEqual({ kind: 'test', label: 'Test' });
  });

  it('offers Test for a connected YouTube account', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'youtube',
        publishMode: 'automatic',
        connectionStatus: 'connected',
      }),
      manager,
    );
    expect(view).toMatchObject({ tone: 'ok', label: 'Connected' });
    expect(view.action).toEqual({ kind: 'test', label: 'Test' });
  });

  it('offers Add webhook for a Discord account without one, and Replace webhook when it is refused', () => {
    const none = describeAccount(
      accountListItemDto({
        platform: 'discord',
        publishMode: 'manual',
        connectionStatus: 'not_connected',
      }),
      manager,
    );
    expect(none).toMatchObject({ detail: 'No Discord webhook', needsYou: false });
    expect(none.action).toEqual({ kind: 'panel', label: 'Add webhook' });
    const refused = describeAccount(
      accountListItemDto({
        platform: 'discord',
        publishMode: 'automatic',
        connectionStatus: 'needs_attention',
      }),
      manager,
    );
    expect(refused).toMatchObject({
      detail: 'Discord no longer accepts the webhook',
      needsYou: true,
    });
    expect(refused.action).toEqual({ kind: 'panel', label: 'Replace webhook' });
  });

  it('offers Link a Page for a Facebook account not linked to a Page', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'facebook',
        publishMode: 'manual',
        connectionStatus: 'not_connected',
      }),
      manager,
    );
    expect(view).toMatchObject({ detail: 'Not linked to a Facebook Page', needsYou: false });
    expect(view.action).toEqual({ kind: 'meta', label: 'Link a Page' });
  });

  it('has no step and no reason for a platform that is always posted by hand', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'x',
        publishMode: 'manual',
        connectionStatus: 'not_connected',
      }),
      manager,
    );
    expect(view).toMatchObject({
      tone: 'hand',
      label: 'Posted by hand',
      detail: undefined,
      needsYou: false,
    });
    expect(view.action).toBeUndefined();
  });

  it('asks for the test video to be deleted when the last test left it', () => {
    const view = describeAccount(
      accountListItemDto({
        platform: 'tiktok',
        publishMode: 'automatic',
        connectionStatus: 'connected',
        lastTest: test({ leftForYou: true }),
      }),
      manager,
    );
    expect(view).toMatchObject({
      label: 'Test post to delete',
      detail: 'The test video is still on TikTok',
      needsYou: true,
    });
    expect(view.action).toEqual({ kind: 'results', label: 'Delete test post' });
  });

  it('offers Test again after a failed test, or the results when the test post may be left', () => {
    const failed = describeAccount(
      accountListItemDto({
        platform: 'instagram',
        publishMode: 'automatic',
        connectionStatus: 'connected',
        lastTest: test({ status: 'failed' }),
      }),
      manager,
    );
    expect(failed).toMatchObject({ label: 'Last test failed', needsYou: true });
    expect(failed.action).toEqual({ kind: 'test', label: 'Test again' });
    const unresolved = describeAccount(
      accountListItemDto({
        platform: 'instagram',
        publishMode: 'automatic',
        connectionStatus: 'connected',
        lastTest: test({ status: 'failed', unresolved: true }),
      }),
      manager,
    );
    expect(unresolved.detail).toBe('The test post may still be on Instagram');
    expect(unresolved.action).toEqual({ kind: 'results', label: 'Delete test post' });
  });
});

describe('the compact "Last tested"', () => {
  const auto = { platform: 'instagram', publishMode: 'automatic' } as const;

  it.each([
    ['never', accountListItemDto({ ...auto, lastTest: null }), 'Not tested'],
    ['passed', accountListItemDto({ ...auto, lastTest: test() }), 'Passed, 15 Dec'],
    [
      'failed',
      accountListItemDto({
        ...auto,
        lastTest: test({ status: 'failed', finishedAt: '2026-12-14T10:00:00.000Z' }),
      }),
      'Failed, 14 Dec',
    ],
    [
      'an earlier year',
      accountListItemDto({ ...auto, lastTest: test({ finishedAt: '2025-12-14T10:00:00.000Z' }) }),
      'Passed, 14 Dec 2025',
    ],
    [
      'queued',
      accountListItemDto({ ...auto, lastTest: test({ status: 'queued', finishedAt: null }) }),
      'Waiting to be tested',
    ],
    [
      'running',
      accountListItemDto({ ...auto, lastTest: test({ status: 'running', finishedAt: null }) }),
      'Being tested now',
    ],
    [
      'left on TikTok',
      accountListItemDto({
        platform: 'tiktok',
        publishMode: 'automatic',
        lastTest: test({ leftForYou: true }),
      }),
      'Passed, test video still on TikTok',
    ],
    ['by hand', accountListItemDto({ platform: 'x', publishMode: 'manual' }), 'Nothing to test'],
  ])('says %s briefly', (_name, account, text) => {
    expect(lastTestedShort(account, NOW)).toBe(text);
  });

  it('writes the date without the year in this year', () => {
    expect(shortDate('2026-01-05T00:00:00.000Z', NOW)).toBe('5 Jan');
  });
});

describe('the counts in words', () => {
  it('says "needs" for one and "need" for several', () => {
    expect(countsText({ total: 5, app: 3, hand: 2, needsYou: 1 })).toBe('5 accounts, 1 needs you');
    expect(countsText({ total: 1, app: 1, hand: 0, needsYou: 0 })).toBe('1 account');
    expect(summaryText({ total: 22, app: 9, hand: 13, needsYou: 2 })).toBe(
      '22 accounts: 9 the app posts to, 13 posted by hand. 2 need you.',
    );
  });
});
