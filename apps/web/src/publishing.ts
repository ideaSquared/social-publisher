import {
  PLATFORM_RULES,
  formatAccountName,
  formatAccountWithPlatform,
  schedulingProblems,
} from '@sp/contracts';
import type {
  AccountPublishMode,
  DeleteFromAccountsAccountDto,
  FailureKind,
  Platform,
  PostFormat,
  PublishPostNowAccountDto,
  VariantDto,
  VideoFacts,
} from '@sp/contracts';

export interface FailureExplanation {
  /** What happened, and whether the post went out. */
  readonly summary: string;
  /** What is safe to do next. */
  readonly nextStep: string;
}

const EXPLANATIONS: Readonly<Record<FailureKind, FailureExplanation>> = {
  rejected: {
    summary: 'It was not published. The platform refused it.',
    nextStep: 'Fix the problem, then try again.',
  },
  not_connected: {
    summary:
      'It was not published. This account is not connected, or its connection no longer works.',
    nextStep: 'Connect Meta again on the Meta accounts page, then try again.',
  },
  gave_up: {
    summary: 'It was not published. The platform kept returning temporary errors.',
    nextStep: 'Try again later.',
  },
  missed: {
    summary: 'It was not published. The app was not running at the scheduled time.',
    nextStep: 'Choose a new time, or publish now.',
  },
  uncertain: {
    summary: 'It may have been published. Contact with the platform was lost partway through.',
    nextStep:
      'Check the account. Only try again if the post is not there, or it could appear twice.',
  },
};

/** Plain sentences saying what a failure means and what is safe to do next. */
export function failureExplanation(kind: FailureKind): FailureExplanation {
  return EXPLANATIONS[kind];
}

/**
 * True when the worker should be acting on the variant: it is publishing, or it is scheduled for
 * a time that has arrived. The page checks for the result while this is true.
 */
export function isAwaitingResult(
  variant: Pick<VariantDto, 'status' | 'scheduledAt'>,
  now: Date,
): boolean {
  if (variant.status === 'publishing') return true;
  if (variant.status !== 'scheduled' || variant.scheduledAt === null) return false;
  return new Date(variant.scheduledAt).getTime() <= now.getTime();
}

/** The parts of the composer form that the user can change and the server stores. */
export interface FormSnapshot {
  readonly brandId: string;
  readonly title: string;
  /** The images' IDs, in order. Reordering them is a change. */
  readonly mediaIds: readonly string[];
  /** The video's ID and its cover's, when the post has a video. A change of either is a change. */
  readonly video?: string;
  /** The details of the post as one string, so any change to them counts as an edit. */
  readonly details?: string;
  readonly variants: ReadonlyArray<{
    readonly accountId: string;
    readonly caption: string;
    readonly schedule: string;
    /** TikTok accounts: what is chosen for the post, as one string. */
    readonly tiktok?: string;
    /** YouTube accounts: what is chosen for the video, as one string. */
    readonly youtube?: string;
  }>;
}

/** True when the form differs from the last post loaded from, or saved to, the server. */
export function isDirty(current: FormSnapshot, saved: FormSnapshot): boolean {
  if (
    current.brandId !== saved.brandId ||
    current.title !== saved.title ||
    current.mediaIds.length !== saved.mediaIds.length ||
    current.mediaIds.some((id, index) => id !== saved.mediaIds[index]) ||
    (current.video ?? '') !== (saved.video ?? '') ||
    (current.details ?? '') !== (saved.details ?? '') ||
    current.variants.length !== saved.variants.length
  ) {
    return true;
  }
  const byAccount = (a: { accountId: string }, b: { accountId: string }) =>
    a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0;
  const left = [...current.variants].sort(byAccount);
  const right = [...saved.variants].sort(byAccount);
  return left.some((variant, index) => {
    const other = right[index];
    return (
      other === undefined ||
      variant.accountId !== other.accountId ||
      variant.caption !== other.caption ||
      variant.schedule !== other.schedule ||
      (variant.tiktok ?? '') !== (other.tiktok ?? '') ||
      (variant.youtube ?? '') !== (other.youtube ?? '')
    );
  });
}

/** One account of the form, as "Save and post now" needs to see it. */
export interface PostNowCandidate {
  readonly accountId: string;
  readonly platform: Platform;
  readonly handle: string;
  /** Decided per account: a Facebook account is by hand until it is linked to a Page. */
  readonly publishMode: AccountPublishMode;
  readonly caption: string;
  /** The "Schedule for" input value. Empty means no time was entered. */
  readonly schedule: string;
  /** Publishing or published: it cannot be changed or posted again. */
  readonly locked: boolean;
}

/** A candidate with the name to show for it. */
export interface PostNowEntry extends PostNowCandidate {
  readonly name: string;
}

export interface PostNowPlan {
  /** Accounts that will be posted to by the app. */
  readonly automatic: readonly PostNowEntry[];
  /** Accounts that will become ready to post by hand. */
  readonly byHand: readonly PostNowEntry[];
  readonly skipped: ReadonlyArray<{ readonly name: string; readonly reasons: readonly string[] }>;
  /** Accounts that will be posted to and had a time entered, which "now" replaces. */
  readonly replacedTimes: readonly string[];
  /** Accounts whose last attempt was uncertain when the page loaded. Sent so they stay skipped. */
  readonly uncertainAccountIds: readonly string[];
}

/**
 * Works out, from the form and the last saved copy of the post, which accounts "Save and post
 * now" will post to. The server decides again, in the same way, and its answer is what is shown
 * afterwards.
 */
export function planPostNow(
  candidates: readonly PostNowCandidate[],
  saved: readonly VariantDto[],
  media: readonly { readonly width: number; readonly height: number }[],
  now: Date,
  /** The post's format, when one was chosen. A video, or a carousel with no images, needs no image for Instagram. */
  format: PostFormat | null = null,
  /** The post's stored video, if it has one. Then `media` is empty. */
  video: VideoFacts | null = null,
): PostNowPlan {
  const automatic: PostNowEntry[] = [];
  const byHand: PostNowEntry[] = [];
  const skipped: Array<{ name: string; reasons: string[] }> = [];
  const uncertainAccountIds: string[] = [];
  const names = distinctAccountNames(candidates);

  for (const candidate of candidates) {
    const name = names.get(candidate.accountId) ?? candidate.handle;
    const before = saved.find((variant) => variant.socialAccountId === candidate.accountId);
    const skip = (...reasons: string[]) => skipped.push({ name, reasons });
    if (before?.failureKind === 'uncertain') uncertainAccountIds.push(candidate.accountId);

    if (before?.status === 'deleted') {
      skip(
        'Deleted from the platform. Remove the account from this post and add it again to post anew.',
      );
    } else if (
      candidate.locked ||
      before?.status === 'published' ||
      before?.status === 'publishing'
    ) {
      skip('Already published, or being published.');
    } else if (before?.status === 'ready_to_post') {
      skip('Already ready to be posted by hand.');
    } else if (before?.failureKind === 'uncertain') {
      skip(
        'The last attempt may have been published. Check the account, then use Publish now on this account.',
      );
    } else if (
      before?.status === 'scheduled' &&
      before.scheduledAt !== null &&
      new Date(before.scheduledAt).getTime() <= now.getTime()
    ) {
      skip('Already due and being handled.');
    } else {
      const problems = schedulingProblems(
        candidate.platform,
        { caption: candidate.caption },
        media,
        format,
        { video, publishMode: candidate.publishMode },
      );
      if (problems.length > 0) skip(...problems);
      else if (candidate.publishMode === 'manual') byHand.push({ ...candidate, name });
      else automatic.push({ ...candidate, name });
    }
  }
  return {
    automatic,
    byHand,
    skipped,
    replacedTimes: [...automatic, ...byHand]
      .filter((candidate) => candidate.schedule.trim() !== '')

      .map((candidate) => candidate.name),
    uncertainAccountIds,
  };
}

/**
 * The name to show for each account: "@alpha" or "Adopt Dont Shop". When two accounts would
 * read the same, such as the same handle on two platforms, the platform is added to those.
 */
export function distinctAccountNames(
  accounts: ReadonlyArray<{
    readonly accountId: string;
    readonly platform: Platform;
    readonly handle: string;
  }>,
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const account of accounts) {
    const name = formatAccountName(account.platform, account.handle);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return new Map(
    accounts.map((account) => {
      const name = formatAccountName(account.platform, account.handle);
      return [
        account.accountId,
        (counts.get(name) ?? 0) > 1
          ? formatAccountWithPlatform(account.platform, account.handle)
          : name,
      ];
    }),
  );
}

/** "@a", "@a and @b", "@a, @b and @c". Pass names that are already formatted. */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The question asked before "Save and post now" posts anything. */
export function postNowQuestion(plan: PostNowPlan): string {
  const parts: string[] = [];
  if (plan.automatic.length > 0) {
    parts.push(`post now to ${joinNames(plan.automatic.map((item) => item.name))}`);
  }
  if (plan.byHand.length > 0) {
    parts.push(`make ${joinNames(plan.byHand.map((item) => item.name))} ready to post by hand`);
  }
  const action = parts.join(' and ');
  let text = `Save this post, then ${action}? This cannot be undone from this app.`;
  if (plan.replacedTimes.length > 0) {
    text += ` The time entered for ${joinNames(plan.replacedTimes)} will be replaced by now.`;
  }
  return text;
}

/** Narrows the results carried in router state. */
export function isPostNowResults(value: unknown): value is readonly PublishPostNowAccountDto[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        'handle' in item &&
        typeof item.handle === 'string' &&
        'outcome' in item &&
        (item.outcome === 'publishing' ||
          item.outcome === 'ready_to_post' ||
          item.outcome === 'skipped') &&
        'reasons' in item &&
        Array.isArray(item.reasons),
    )
  );
}

/**
 * Instagram only lets the app delete when its login was given a permission. The app tries, and
 * says what happens if Instagram refuses.
 */
export function refusalClause(platform: Platform, label: string): string {
  return platform === 'instagram'
    ? ` If ${label} refuses, you delete it on ${label} yourself, then use Mark as deleted.`
    : '';
}

/** What deleting a whole post will do for each account it was published to. */
export interface DeletePostPlan {
  /** One sentence for each account that was published, in the order given. */
  readonly lines: readonly string[];
  /** A variant is being published, so the server refuses until it has finished. */
  readonly publishing: boolean;
}

/** Says, before the owner confirms, what happens to each published account. Nothing is hidden. */
export function planDeletePost(variants: readonly VariantDto[]): DeletePostPlan {
  const names = distinctAccountNames(
    variants.map((variant) => ({
      accountId: variant.socialAccountId,
      platform: variant.platform,
      handle: variant.handle,
    })),
  );
  const lines: string[] = [];
  for (const variant of variants) {
    const label = PLATFORM_RULES[variant.platform].label;
    const name = `${names.get(variant.socialAccountId) ?? variant.handle} (${label})`;
    if (variant.status === 'deleted') {
      lines.push(`${name} was already deleted on ${label}. Nothing more will be done there.`);
    } else if (variant.status === 'publishing') {
      lines.push(`${name} is being published now. Wait for that to finish.`);
    } else if (variant.status === 'published') {
      if (variant.removal === 'api') {
        lines.push(
          `${name} will be deleted from ${label}.${refusalClause(variant.platform, label)}`,
        );
      } else if (variant.removal === 'check_only') {
        lines.push(
          `${name} must be deleted on ${label} by you first. The app will check that it is gone.`,
        );
      } else {
        lines.push(
          `${name}: this app cannot delete it on ${label}. It will only be removed from this app. Delete it on ${label} yourself.`,
        );
      }
    }
  }
  return { lines, publishing: variants.some((variant) => variant.status === 'publishing') };
}

/** A published account, and what "Delete from accounts" will do for it. */
export interface DeleteFromAccountsRow {
  readonly variantId: string;
  /** For example "@alpha_ig (Instagram)". */
  readonly name: string;
  /** What will happen to this account, in one or two sentences. */
  readonly text: string;
  /** The post's address on the platform, when the app has it. */
  readonly url: string | null;
}

/** The accounts "Delete from accounts" can act on: those whose post is published. */
export const isPublishedVariant = (variant: VariantDto): boolean => variant.status === 'published';

/**
 * "Delete from accounts" is only offered when there is a choice to make: two or more accounts
 * are published. With one, the account's own button and "Delete post" cover it.
 */
export function offersDeleteFromAccounts(variants: readonly VariantDto[]): boolean {
  return variants.filter(isPublishedVariant).length >= 2;
}

/**
 * Whether deleting the whole post needs the word DELETE typed. It does when anything has been
 * published, is being published, was published and deleted from its platform, or has an attempt
 * whose result is unknown. A post that only has drafts, scheduled, ready, otherwise failed or
 * cancelled accounts gets the lighter question.
 */
export function needsTypedDeleteConfirmation(variants: readonly VariantDto[]): boolean {
  return variants.some(
    (variant) =>
      variant.status === 'published' ||
      variant.status === 'publishing' ||
      variant.status === 'deleted' ||
      // An attempt with an unknown result may be live on the platform.
      (variant.status === 'failed' && variant.failureKind === 'uncertain'),
  );
}

/** The word to type before the whole post can be deleted. Exact, case-sensitive. */
export const DELETE_CONFIRMATION_WORD = 'DELETE';

/** What "Delete from accounts" will do for each published account. The post itself stays. */
export function planDeleteFromAccounts(
  variants: readonly VariantDto[],
): readonly DeleteFromAccountsRow[] {
  const names = distinctAccountNames(
    variants.map((variant) => ({
      accountId: variant.socialAccountId,
      platform: variant.platform,
      handle: variant.handle,
    })),
  );
  const rows: DeleteFromAccountsRow[] = [];
  for (const variant of variants.filter(isPublishedVariant)) {
    const label = PLATFORM_RULES[variant.platform].label;
    const name = `${names.get(variant.socialAccountId) ?? variant.handle} (${label})`;
    const text =
      variant.removal === 'api'
        ? `Will be deleted on ${label}.${refusalClause(variant.platform, label)}`
        : variant.removal === 'check_only'
          ? `You must delete it on ${label} yourself. The app then checks that it is gone.`
          : `Posted by hand. This app cannot delete it on ${label}: delete it there yourself, then use Mark as deleted.`;
    rows.push({
      variantId: variant.id,
      name,
      text,
      url: variant.removal === 'api' ? null : variant.externalUrl,
    });
  }
  return rows;
}

/** One sentence for each account in the answer to "Delete from accounts". */
export function describeDeleteFromAccounts(
  result: DeleteFromAccountsAccountDto,
  name: string,
): { readonly text: string; readonly url: string | null } {
  const label = PLATFORM_RULES[result.platform].label;
  switch (result.outcome) {
    case 'removed':
      return { text: `${name}: deleted from ${label}.`, url: null };
    case 'already_gone':
      return { text: `${name}: already gone from ${label}. Marked as deleted.`, url: null };
    case 'still_on_platform':
      return {
        text: `${name}: still on ${label}, so it is not marked as deleted. Delete it there first.`,
        url: null,
      };
    case 'must_delete_yourself':
      return {
        text: `${name}: you must delete it on ${label}. ${result.message ?? ''}`.trim(),
        url: result.url,
      };
    case 'failed':
      return { text: `${name}: could not be deleted. ${result.message ?? ''}`.trim(), url: null };
    case 'skipped':
      return { text: `${name}: not changed. ${result.message ?? ''}`.trim(), url: null };
  }
}
