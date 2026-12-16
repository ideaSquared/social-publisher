import { PLATFORM_RULES } from '@sp/contracts';
import type { AccountListItemDto, Platform } from '@sp/contracts';

/**
 * What the Accounts page shows for each account, worked out from what the list already returns.
 * Nothing here calls the API.
 */

/** The order of platforms inside a venture. Fixed, so an account is always in the same place. */
export const PLATFORM_ORDER: readonly Platform[] = [
  'instagram',
  'facebook',
  'tiktok',
  'youtube',
  'x',
  'linkedin',
  'discord',
];

/** The state filter. `all` is the absence of a filter. */
export type StateFilter = 'all' | 'needs_you' | 'app' | 'hand';

export const STATE_FILTERS: readonly StateFilter[] = ['all', 'needs_you', 'app', 'hand'];

export const STATE_FILTER_LABELS: Readonly<Record<StateFilter, string>> = {
  all: 'All',
  needs_you: 'Needs you',
  app: 'The app posts',
  hand: 'By hand',
};

export function isStateFilter(value: string | null): value is StateFilter {
  return value !== null && (STATE_FILTERS as readonly string[]).includes(value);
}

/**
 * The one next step shown on a row.
 * - `meta`: a link to the Instagram and Facebook connection page.
 * - `tiktok`: a link that starts the TikTok login for this account.
 * - `youtube`: a link that starts the Google login for this account.
 * - `linkedin`: a link to the LinkedIn connection page, where pages are linked.
 * - `panel`: opens the account's panel, where the step is done.
 * - `results`: goes to the connection test results at the top of the page.
 * - `test`: opens the confirmation to test this account.
 */
export type NextActionKind =
  'meta' | 'tiktok' | 'youtube' | 'linkedin' | 'panel' | 'results' | 'test';

export interface NextAction {
  readonly kind: NextActionKind;
  readonly label: string;
}

export type StatusTone = 'ok' | 'hand' | 'needs_you';

export interface AccountView {
  readonly tone: StatusTone;
  /** The state in words: "Connected", "Needs reconnection", "Posted by hand". */
  readonly label: string;
  /** The literal reason, when there is one. */
  readonly detail: string | undefined;
  readonly needsYou: boolean;
  readonly action: NextAction | undefined;
}

export interface ViewContext {
  /** The person manages this account's venture. */
  readonly canManage: boolean;
  /** The person manages the organisation, so can open the Meta and LinkedIn connection pages. */
  readonly managesOrganisation: boolean;
  /**
   * True when the organisation's LinkedIn login exists, so an unlinked LinkedIn account's next
   * step is to link a page rather than to connect LinkedIn. Unknown counts as not connected.
   */
  readonly linkedinConnected?: boolean;
  readonly now: Date;
}

function platformLabel(platform: Platform): string {
  return PLATFORM_RULES[platform].label;
}

function reconnectionReason(account: AccountListItemDto, now: Date): string {
  switch (account.platform) {
    case 'tiktok':
      return account.tiktok?.message ?? 'TikTok login no longer works';
    case 'youtube':
      return account.youtube?.message ?? 'Google login no longer works';
    case 'discord':
      return 'Discord no longer accepts the webhook';
    case 'linkedin':
      return account.linkedin?.message ?? 'LinkedIn login ended';
    default: {
      const expires = account.connectionExpiresAt;
      return expires !== null && new Date(expires).getTime() <= now.getTime()
        ? 'Meta login expired'
        : 'Meta no longer accepts the login';
    }
  }
}

function reconnectionAction(account: AccountListItemDto, ctx: ViewContext): NextAction | undefined {
  if (account.platform === 'tiktok') {
    return ctx.canManage ? { kind: 'tiktok', label: 'Reconnect TikTok' } : undefined;
  }
  if (account.platform === 'youtube') {
    return ctx.canManage ? { kind: 'youtube', label: 'Reconnect YouTube' } : undefined;
  }
  if (account.platform === 'discord') {
    return ctx.canManage ? { kind: 'panel', label: 'Replace webhook' } : undefined;
  }
  if (account.platform === 'linkedin') {
    return ctx.managesOrganisation ? { kind: 'linkedin', label: 'Reconnect LinkedIn' } : undefined;
  }
  return ctx.managesOrganisation ? { kind: 'meta', label: 'Reconnect Meta' } : undefined;
}

/** Whether the app can test this account now. The same rule as the "Test" button always used. */
function canTest(account: AccountListItemDto, ctx: ViewContext): boolean {
  return (
    ctx.canManage &&
    account.publishMode === 'automatic' &&
    account.connectionStatus === 'connected' &&
    // A TikTok account that posts through Postiz is not tested: a test video would be public.
    account.postiz === null
  );
}

/** The state of one account, the reason when something is needed, and the one next step. */
export function describeAccount(account: AccountListItemDto, ctx: ViewContext): AccountView {
  const label = platformLabel(account.platform);
  const test = account.lastTest;

  if (account.publishMode === 'manual') {
    const reasons: Partial<Record<Platform, { detail: string; action: NextAction | undefined }>> = {
      tiktok: {
        detail: 'Not connected to TikTok',
        action: ctx.canManage ? { kind: 'tiktok', label: 'Connect TikTok' } : undefined,
      },
      youtube: {
        detail: 'Not connected to YouTube',
        action: ctx.canManage ? { kind: 'youtube', label: 'Connect YouTube' } : undefined,
      },
      discord: {
        detail: 'No Discord webhook',
        action: ctx.canManage ? { kind: 'panel', label: 'Add webhook' } : undefined,
      },
      facebook: {
        detail: 'Not linked to a Facebook Page',
        action: ctx.managesOrganisation ? { kind: 'meta', label: 'Link a Page' } : undefined,
      },
      linkedin: {
        detail: 'Not linked to a LinkedIn page',
        action: ctx.managesOrganisation
          ? ctx.linkedinConnected === true
            ? { kind: 'linkedin', label: 'Link a page' }
            : { kind: 'linkedin', label: 'Connect LinkedIn' }
          : undefined,
      },
    };
    const reason = reasons[account.platform];
    return {
      tone: 'hand',
      label: 'Posted by hand',
      detail: reason?.detail,
      needsYou: false,
      action: reason?.action,
    };
  }

  // A TikTok account linked to Postiz posts through Postiz, whatever its own TikTok login says.
  if (account.postiz !== null) {
    return {
      tone: 'ok',
      label: 'Connected',
      detail: 'Posts through Postiz',
      needsYou: false,
      action: undefined,
    };
  }
  if (account.connectionStatus === 'needs_attention') {
    return {
      tone: 'needs_you',
      label: 'Needs reconnection',
      detail: reconnectionReason(account, ctx.now),
      needsYou: true,
      action: reconnectionAction(account, ctx),
    };
  }
  if (account.connectionStatus === 'not_connected') {
    return {
      tone: 'needs_you',
      label: 'Not connected',
      detail:
        account.platform === 'instagram' ? 'Not connected to Meta' : `Not connected to ${label}`,
      needsYou: true,
      action: ctx.managesOrganisation ? { kind: 'meta', label: 'Connect Meta' } : undefined,
    };
  }
  if (test !== null && test.leftForYou) {
    return {
      tone: 'needs_you',
      label: 'Test post to delete',
      detail: `The test ${account.platform === 'tiktok' ? 'video' : 'post'} is still on ${label}`,
      needsYou: true,
      action: ctx.canManage ? { kind: 'results', label: 'Delete test post' } : undefined,
    };
  }
  if (test !== null && test.status === 'failed') {
    return {
      tone: 'needs_you',
      label: 'Last test failed',
      detail: test.unresolved ? `The test post may still be on ${label}` : undefined,
      needsYou: true,
      action: test.unresolved
        ? ctx.canManage
          ? { kind: 'results', label: 'Delete test post' }
          : undefined
        : canTest(account, ctx)
          ? { kind: 'test', label: 'Test again' }
          : undefined,
    };
  }
  return {
    tone: 'ok',
    label: 'Connected',
    detail: undefined,
    needsYou: false,
    action: canTest(account, ctx) ? { kind: 'test', label: 'Test' } : undefined,
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 Dec", or "15 Dec 2025" when the year is not this year. */
export function shortDate(instant: string, now: Date): string {
  const date = new Date(instant);
  const year = date.getUTCFullYear();
  const text = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ''}`;
  return year === now.getUTCFullYear() ? text : `${text} ${year}`;
}

/** The "Last tested" cell. The full detail is in the account's panel. */
export function lastTestedShort(account: AccountListItemDto, now: Date): string {
  if (account.publishMode === 'manual') return 'Nothing to test';
  const test = account.lastTest;
  if (test === null)
    return account.postiz !== null ? 'Not tested (posts through Postiz)' : 'Not tested';
  if (test.status === 'queued') return 'Waiting to be tested';
  if (test.status === 'running') return 'Being tested now';
  if (test.leftForYou) {
    return `Passed, test ${account.platform === 'tiktok' ? 'video' : 'post'} still on ${platformLabel(account.platform)}`;
  }
  const when = test.finishedAt === null ? '' : `, ${shortDate(test.finishedAt, now)}`;
  return `${test.status === 'passed' ? 'Passed' : 'Failed'}${when}`;
}

export interface AccountCounts {
  readonly total: number;
  readonly app: number;
  readonly hand: number;
  readonly needsYou: number;
}

export function countAccounts(
  accounts: readonly AccountListItemDto[],
  viewOf: (account: AccountListItemDto) => AccountView,
): AccountCounts {
  let app = 0;
  let hand = 0;
  let needsYou = 0;
  for (const account of accounts) {
    if (account.publishMode === 'automatic') app += 1;
    else hand += 1;
    if (viewOf(account).needsYou) needsYou += 1;
  }
  return { total: accounts.length, app, hand, needsYou };
}

export function matchesState(
  filter: StateFilter,
  account: AccountListItemDto,
  view: AccountView,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'needs_you':
      return view.needsYou;
    case 'app':
      return account.publishMode === 'automatic';
    case 'hand':
      return account.publishMode === 'manual';
  }
}

/** Accounts that need the person first, then the fixed platform order, then brand and name. */
export function compareAccounts(
  a: AccountListItemDto,
  b: AccountListItemDto,
  needsYou: (account: AccountListItemDto) => boolean,
): number {
  const attention = Number(needsYou(b)) - Number(needsYou(a));
  if (attention !== 0) return attention;
  return (
    PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform) ||
    a.brandName.localeCompare(b.brandName) ||
    a.handle.localeCompare(b.handle)
  );
}

export interface VentureGroup {
  readonly workspaceId: string;
  readonly workspaceName: string;
  /** Every account of the venture in the list, whatever the filters. */
  readonly all: readonly AccountListItemDto[];
  /** The accounts the filters keep, in display order. */
  readonly shown: readonly AccountListItemDto[];
  /** More than one brand in the venture, so the brand is shown on each row. */
  readonly showBrand: boolean;
}

/** Groups by venture in the order the list gives them. */
export function groupByVenture(
  accounts: readonly AccountListItemDto[],
  keep: (account: AccountListItemDto) => boolean,
  needsYou: (account: AccountListItemDto) => boolean,
): readonly VentureGroup[] {
  const order: string[] = [];
  const byId = new Map<string, AccountListItemDto[]>();
  for (const account of accounts) {
    const list = byId.get(account.workspaceId);
    if (list === undefined) {
      order.push(account.workspaceId);
      byId.set(account.workspaceId, [account]);
    } else list.push(account);
  }
  const groups: VentureGroup[] = [];
  for (const id of order) {
    const all = byId.get(id) ?? [];
    const first = all[0];
    if (first === undefined) continue;
    groups.push({
      workspaceId: id,
      workspaceName: first.workspaceName,
      all,
      shown: all.filter(keep).sort((a, b) => compareAccounts(a, b, needsYou)),
      showBrand: new Set(all.map((account) => account.brandId)).size > 1,
    });
  }
  return groups;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "5 accounts, 1 needs you". */
export function countsText(counts: AccountCounts): string {
  const base = plural(counts.total, 'account', 'accounts');
  return counts.needsYou === 0
    ? base
    : `${base}, ${counts.needsYou} ${counts.needsYou === 1 ? 'needs' : 'need'} you`;
}

/** "22 accounts: 9 the app posts to, 13 posted by hand. 2 need you." */
export function summaryText(counts: AccountCounts): string {
  const head = `${plural(counts.total, 'account', 'accounts')}: ${counts.app} the app posts to, ${counts.hand} posted by hand.`;
  const tail =
    counts.needsYou === 0
      ? 'None need you.'
      : `${counts.needsYou} ${counts.needsYou === 1 ? 'needs' : 'need'} you.`;
  return `${head} ${tail}`;
}
