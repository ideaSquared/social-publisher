import type { PostingTimes, PostingTimesByGroup } from '@sp/contracts';

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

/** One window on every day at the strongest preference, with limits that never get in the way. */
function onlyWindow(start: string, end: string, minGapMinutes: number): PostingTimes {
  return {
    windows: [{ days: EVERY_DAY, start, end, weight: 3 }],
    maxPerDay: 8,
    maxPerWeek: 40,
    minGapMinutes,
  };
}

/**
 * Posting times for tests, so no test depends on `DEFAULT_POSTING_TIMES`. Each group has one
 * window on every day. A post's first slot on a day is the window's start.
 *
 *   LinkedIn 08:00 to 09:00, gap 3 hours     X 12:30 to 13:30, gap 3 hours
 *   Facebook and Instagram 12:00 to 13:00, gap 3 hours
 *   TikTok 17:00 to 18:00, gap 2 hours       YouTube 16:00 to 17:00, gap 3 hours
 *   Discord 19:00 to 20:00, gap 1 hour
 */
export const testTimes: PostingTimesByGroup = {
  linkedin: onlyWindow('08:00', '09:00', 180),
  x: onlyWindow('12:30', '13:30', 180),
  meta: onlyWindow('12:00', '13:00', 180),
  tiktok: onlyWindow('17:00', '18:00', 120),
  youtube: onlyWindow('16:00', '17:00', 180),
  discord: onlyWindow('19:00', '20:00', 60),
};
