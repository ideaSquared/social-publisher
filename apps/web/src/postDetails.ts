import { isHeldForApproval, plannedSlotOf } from '@sp/contracts';
import type { PostDto, PostFormat, SavePostRequest } from '@sp/contracts';

/** What the composer's Details section holds, as the form fields hold it: all text. */
export interface PostDetailsState {
  /** The campaign's ID, or an empty string for none. */
  readonly campaignId: string;
  readonly postCode: string;
  readonly pillar: string;
  /** Empty means the default: text without an image, card with one. */
  readonly format: '' | PostFormat;
  readonly checkNotes: string;
  readonly link: string;
  /** Which way of planning is filled in. */
  readonly plan: 'none' | 'week' | 'date';
  readonly week: string;
  readonly weekday: string;
  readonly date: string;
  /** The post needs approval before anything is scheduled. */
  readonly hold: boolean;
  /** A trend post: posted by hand from Trends, never approved or scheduled. */
  readonly trend: boolean;
  /** The sound or trend to use. */
  readonly trendSound: string;
  /** "YYYY-MM-DD", or empty. */
  readonly trendUseBy: string;
}

export const EMPTY_DETAILS: PostDetailsState = {
  campaignId: '',
  postCode: '',
  pillar: '',
  format: '',
  checkNotes: '',
  link: '',
  plan: 'none',
  week: '',
  weekday: '',
  date: '',
  hold: false,
  trend: false,
  trendSound: '',
  trendUseBy: '',
};

export function detailsFromPost(post: PostDto | undefined): PostDetailsState {
  if (post === undefined) return EMPTY_DETAILS;
  const slot = plannedSlotOf(post);
  return {
    campaignId: post.campaignId ?? '',
    postCode: post.postCode ?? '',
    pillar: post.pillar,
    format: post.format ?? '',
    checkNotes: post.checkNotes,
    link: post.link ?? '',
    plan: slot === null ? 'none' : slot.kind,
    week: slot?.kind === 'week' ? String(slot.week) : '',
    weekday: slot?.kind === 'week' ? String(slot.weekday) : '',
    date: slot?.kind === 'date' ? slot.date : '',
    hold: isHeldForApproval(post.approvalState),
    trend: post.kind === 'trend',
    trendSound: post.trendSound ?? '',
    trendUseBy: post.trendUseBy ?? '',
  };
}

/** The fields of a save request that come from the Details section. */
export type DetailsRequest = Pick<
  SavePostRequest,
  | 'campaignId'
  | 'postCode'
  | 'pillar'
  | 'format'
  | 'checkNotes'
  | 'link'
  | 'plannedWeek'
  | 'plannedWeekday'
  | 'plannedDate'
  | 'holdForApproval'
  | 'kind'
  | 'trendSound'
  | 'trendUseBy'
>;

/**
 * The request fields for the details that changed since the post was loaded or last saved. A
 * field left out keeps what the post has, so an unchanged field is never sent: a rejected post
 * stays rejected and an approved one approved unless the person changed the approval box.
 */
export function detailsToRequest(
  details: PostDetailsState,
  initial: PostDetailsState,
): DetailsRequest {
  const changed = <K extends keyof PostDetailsState>(...keys: K[]): boolean =>
    keys.some((key) => details[key] !== initial[key]);
  const week = Number(details.week);
  const weekday = Number(details.weekday);
  return {
    ...(changed('campaignId')
      ? { campaignId: details.campaignId === '' ? null : details.campaignId }
      : {}),
    ...(changed('postCode')
      ? { postCode: details.postCode.trim() === '' ? null : details.postCode.trim() }
      : {}),
    ...(changed('pillar') ? { pillar: details.pillar.trim() } : {}),
    ...(changed('format') ? { format: details.format === '' ? null : details.format } : {}),
    ...(changed('checkNotes') ? { checkNotes: details.checkNotes.trim() } : {}),
    ...(changed('link') ? { link: details.link.trim() === '' ? null : details.link.trim() } : {}),
    // The three parts of the plan go together, so a change to any sends all of them.
    ...(changed('plan', 'week', 'weekday', 'date')
      ? {
          plannedWeek: details.plan === 'week' && details.week.trim() !== '' ? week : null,
          plannedWeekday: details.plan === 'week' && details.weekday !== '' ? weekday : null,
          plannedDate: details.plan === 'date' && details.date !== '' ? details.date : null,
        }
      : {}),
    // A trend needs no approval, so the approval box is not sent for one.
    ...(changed('hold') && !details.trend ? { holdForApproval: details.hold } : {}),
    ...(changed('trend')
      ? { kind: details.trend ? ('trend' as const) : ('standard' as const) }
      : {}),
    ...(changed('trendSound')
      ? { trendSound: details.trendSound.trim() === '' ? null : details.trendSound.trim() }
      : {}),
    ...(changed('trendUseBy')
      ? { trendUseBy: details.trendUseBy === '' ? null : details.trendUseBy }
      : {}),
  };
}

/** A string that changes when anything in the details changes, for finding unsaved edits. */
export function detailsKey(details: PostDetailsState): string {
  return JSON.stringify(details);
}
