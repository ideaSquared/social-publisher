import { periodPosition } from '@sp/contracts';
import type { PostDto } from '@sp/contracts';
import { getCampaign } from './api/client.js';

/** The posts that have a time (published, scheduled or planned) outside the period. */
export function countPostsOutsidePeriod(
  posts: readonly PostDto[],
  startDate: string,
  endDate: string,
  timeZone: string,
): number {
  return posts.filter((post) =>
    post.variants.some((variant) => {
      if (variant.status === 'cancelled' || variant.status === 'deleted') return false;
      const at = variant.publishedAt ?? variant.scheduledAt ?? variant.plannedAt;
      return at !== null && periodPosition(at, startDate, endDate, timeZone) !== 'inside';
    }),
  ).length;
}

/**
 * The status message for after a campaign's dates were saved: how many posts now have a time
 * outside the period, or undefined when none has (or the campaign could not be read again).
 */
export async function outsidePeriodNotice(
  campaignId: string,
  timeZone: string,
): Promise<string | undefined> {
  try {
    const campaign = await getCampaign(campaignId);
    if (campaign.startDate === null || campaign.endDate === null) return undefined;
    const count = countPostsOutsidePeriod(
      campaign.posts,
      campaign.startDate,
      campaign.endDate,
      timeZone,
    );
    if (count === 0) return undefined;
    return `Saved. ${count} ${count === 1 ? 'post now has a time' : 'posts now have a time'} outside the period. No time was changed. Review them under Recommended times.`;
  } catch {
    return undefined;
  }
}
