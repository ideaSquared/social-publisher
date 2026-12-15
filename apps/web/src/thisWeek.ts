import { utcToZonedInput } from '@sp/contracts';
import type { CalendarEntryDto, Platform, VariantStatus } from '@sp/contracts';
import { UNTITLED_POST, VARIANT_STATUS_LABELS } from './format.js';

/** Which status leads when a post's accounts differ, most urgent first. */
export const STATUS_URGENCY: readonly VariantStatus[] = [
  'failed',
  'ready_to_post',
  'publishing',
  'scheduled',
  'draft',
  'published',
  'cancelled',
  'deleted',
];

export interface StatusSummary {
  /** The most urgent status among the accounts. */
  readonly status: VariantStatus;
  /** How many accounts the post goes to. */
  readonly total: number;
  /** How many of them have that status. */
  readonly matching: number;
  /** True when the accounts do not all have the same status. */
  readonly mixed: boolean;
}

/** One status for a post out of its accounts' statuses. Needs at least one status. */
export function summariseStatuses(statuses: readonly VariantStatus[]): StatusSummary {
  const present = STATUS_URGENCY.filter((status) => statuses.includes(status));
  const status = present[0] ?? 'draft';
  const matching = statuses.filter((candidate) => candidate === status).length;
  return { status, total: statuses.length, matching, mixed: matching !== statuses.length };
}

/** "Scheduled", or for a mixed post "Failed, 1 of 4 accounts". */
export function describeSummary(summary: StatusSummary): string {
  const word = VARIANT_STATUS_LABELS[summary.status];
  return summary.mixed ? `${word}, ${summary.matching} of ${summary.total} accounts` : word;
}

/** One post as a single row, with its accounts' entries folded together. */
export interface PostRow {
  readonly postId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  /** The title, or the start of the caption, or "Untitled post". */
  readonly label: string;
  /** The earliest time of any of its accounts, as a UTC instant. */
  readonly at: string;
  /** The other distinct times of its accounts, as UTC instants, earliest first. */
  readonly otherTimes: readonly string[];
  /** Each platform once, in the order they first appear. */
  readonly platforms: readonly Platform[];
  readonly accounts: number;
  readonly summary: StatusSummary;
  /** The post is a plan waiting for approval, not a schedule. */
  readonly awaitingApproval: boolean;
  /**
   * The row is for the accounts recorded as handled outside the app. They sit in a row of their
   * own, so a post with some accounts handled outside still shows where the app posts the rest.
   */
  readonly outside: boolean;
  /** How many images the post has. The marker "n images" shows from two. */
  readonly imageCount: number;
  /** The post holds a video. The marker "Video" shows. */
  readonly hasVideo: boolean;
}

/** Groups the calendar's one-entry-per-account list into one row per post, earliest first. */
export function groupEntriesByPost(entries: readonly CalendarEntryDto[]): PostRow[] {
  const byPost = new Map<string, CalendarEntryDto[]>();
  for (const entry of entries) {
    const groupKey = entry.handledOutside ? `${entry.postId}|outside` : entry.postId;
    const list = byPost.get(groupKey);
    if (list === undefined) byPost.set(groupKey, [entry]);
    else list.push(entry);
  }
  const rows: PostRow[] = [];
  for (const list of byPost.values()) {
    const sorted = [...list].sort((a, b) => a.at.localeCompare(b.at));
    const first = sorted[0];
    if (first === undefined) continue;
    const instants = [...new Set(sorted.map((entry) => entry.at))];
    const platforms: Platform[] = [];
    for (const entry of sorted)
      if (!platforms.includes(entry.platform)) platforms.push(entry.platform);
    rows.push({
      postId: first.postId,
      workspaceId: first.workspaceId,
      workspaceName: first.workspaceName,
      label: first.title !== '' ? first.title : first.captionPreview || UNTITLED_POST,
      at: first.at,
      otherTimes: instants.slice(1),
      platforms,
      accounts: sorted.length,
      summary: summariseStatuses(sorted.map((entry) => entry.status)),
      outside: first.handledOutside,
      awaitingApproval:
        !first.handledOutside &&
        sorted.some((entry) => entry.approvalState === 'awaiting_approval'),
      imageCount: first.imageCount,
      hasVideo: first.hasVideo,
    });
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at) || a.label.localeCompare(b.label));
}

/** Rows grouped by the calendar day of their earliest time in the zone. Every date has a list. */
export function groupRowsByDay(
  rows: readonly PostRow[],
  dates: readonly string[],
  timeZone: string,
): Map<string, PostRow[]> {
  const byDay = new Map<string, PostRow[]>(dates.map((date) => [date, []]));
  for (const row of rows) {
    const day = utcToZonedInput(row.at, timeZone).slice(0, 10);
    byDay.get(day)?.push(row);
  }
  return byDay;
}

const DAY_MS = 86_400_000;

/** How many days `later` is after `earlier`. Both are YYYY-MM-DD. Negative when it is before. */
export function daysBetween(earlier: string, later: string): number {
  return Math.round(
    (Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) / DAY_MS,
  );
}

/** "1 day" or "5 days". */
export function countDays(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}
