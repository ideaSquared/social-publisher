/**
 * YouTube's daily quota resets at midnight Pacific time
 * (https://developers.google.com/youtube/v3/determine_quota_cost). A call refused for quota is
 * retried after that moment.
 */
const PACIFIC = 'America/Los_Angeles';
const MARGIN_MS = 2 * 60 * 1000;

/** Milliseconds from `now` to the next midnight in Pacific time, plus a small margin. */
export function msUntilQuotaReset(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PACIFIC,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now);
  const part = (type: string): number =>
    Number(parts.find((entry) => entry.type === type)?.value ?? '0');
  const sinceMidnight = (part('hour') * 3600 + part('minute') * 60 + part('second')) * 1000;
  return 24 * 3600 * 1000 - sinceMidnight + MARGIN_MS;
}
