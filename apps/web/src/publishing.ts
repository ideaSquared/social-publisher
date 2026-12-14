import type { FailureKind, VariantDto } from '@sp/contracts';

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
    nextStep: 'Connect Instagram again on the Instagram accounts page, then try again.',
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
  readonly mediaId: string | null;
  readonly variants: ReadonlyArray<{
    readonly accountId: string;
    readonly caption: string;
    readonly schedule: string;
  }>;
}

/** True when the form differs from the last post loaded from, or saved to, the server. */
export function isDirty(current: FormSnapshot, saved: FormSnapshot): boolean {
  if (
    current.brandId !== saved.brandId ||
    current.title !== saved.title ||
    current.mediaId !== saved.mediaId ||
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
      variant.schedule !== other.schedule
    );
  });
}
