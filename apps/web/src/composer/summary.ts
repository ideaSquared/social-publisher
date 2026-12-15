import { isHeldForApproval } from '@sp/contracts';
import type { PostDto, VariantDto, VariantStatus } from '@sp/contracts';
import { formatWhen } from '../format.js';

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/** What the whole post is doing, in sentences, from its saved accounts. */
export function summarisePost(
  post: Pick<PostDto, 'approvalState' | 'variants'>,
  timeZone: string,
): string {
  const variants = post.variants;
  if (isHeldForApproval(post.approvalState)) {
    return `${post.approvalState === 'rejected' ? 'Rejected' : 'Waiting for approval'}. Nothing is scheduled.`;
  }
  if (variants.length === 0) return 'No accounts yet. This post is a draft.';
  const by = (status: VariantStatus): VariantDto[] =>
    variants.filter((variant) => variant.status === status);
  const total = variants.length;
  const published = by('published');
  const publishing = by('publishing');
  const scheduled = by('scheduled');
  const failed = by('failed');
  const ready = by('ready_to_post');
  const drafts = by('draft');
  const cancelled = by('cancelled');
  const deleted = by('deleted');

  if (drafts.length === total) return 'Draft. No account has a time.';

  const parts: string[] = [];
  if (published.length > 0) {
    parts.push(
      published.length === total
        ? `Published on ${total === 1 ? '1 account' : `all ${total} accounts`}.`
        : `Published on ${published.length} of ${total} accounts.`,
    );
  }
  if (publishing.length > 0)
    parts.push(`${plural(publishing.length, 'account', 'accounts')} publishing now.`);
  if (scheduled.length > 0) {
    const times = scheduled
      .map((variant) => variant.scheduledAt)
      .filter((at): at is string => at !== null)
      .sort();
    const first = times[0];
    const last = times[times.length - 1];
    const accountsText = plural(scheduled.length, 'account', 'accounts');
    if (first === undefined || last === undefined) {
      parts.push(`Scheduled on ${accountsText}.`);
    } else if (first === last) {
      parts.push(`Scheduled for ${formatWhen(first, timeZone)} on ${accountsText}.`);
    } else {
      parts.push(
        `Scheduled on ${accountsText}, from ${formatWhen(first, timeZone)} to ${formatWhen(last, timeZone)}.`,
      );
    }
  }
  if (failed.length > 0) parts.push(`${failed.length} failed.`);
  if (ready.length > 0) parts.push(`${ready.length} ready to post by hand.`);
  if (drafts.length > 0) {
    parts.push(`${plural(drafts.length, 'account has', 'accounts have')} no time (draft).`);
  }
  if (cancelled.length > 0) parts.push(`${cancelled.length} cancelled.`);
  if (deleted.length > 0) parts.push(`${deleted.length} deleted from the platform.`);
  return parts.join(' ');
}
