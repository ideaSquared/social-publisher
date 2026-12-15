import { campaignPeriodInfo, describeCampaignPeriod, utcToZonedDate } from '@sp/contracts';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const parts = (date: string) => {
  const [year = '', month = '', day = ''] = date.split('-');
  return { year, month: MONTHS[Number(month) - 1] ?? month, day: Number(day) };
};

/** "1 December 2026": a calendar date written out in full. */
export function formatLongDate(date: string): string {
  const { year, month, day } = parts(date);
  return `${day} ${month} ${year}`;
}

/** "1 to 21 December 2026", "1 November to 21 December 2026" or, across years, both dates in full. */
export function formatDateRange(startDate: string, endDate: string): string {
  if (startDate === endDate) return formatLongDate(startDate);
  const start = parts(startDate);
  const end = parts(endDate);
  if (start.year !== end.year) return `${formatLongDate(startDate)} to ${formatLongDate(endDate)}`;
  if (start.month !== end.month) return `${start.day} ${start.month} to ${formatLongDate(endDate)}`;
  return `${start.day} to ${formatLongDate(endDate)}`;
}

interface Props {
  /** The period in effect: the campaign's own dates, or the dates from its posts. */
  readonly startDate: string | null;
  readonly endDate: string | null;
  /** True when the campaign has no dates of its own and the period comes from its posts. */
  readonly fromPosts?: boolean;
  /** Posts still to go out although the period has ended. */
  readonly stillToGo?: number;
  /** The workspace time zone, which decides what today's date is. */
  readonly timeZone: string;
  /** Today's calendar date, for tests. Defaults to today in the time zone. */
  readonly today?: string;
}

/** The period of a campaign and where today is in it, in one literal sentence group. */
export function CampaignPeriod({
  startDate,
  endDate,
  fromPosts = false,
  stillToGo = 0,
  timeZone,
  today,
}: Props) {
  if (startDate === null || endDate === null) {
    return (
      <p className="campaign-period">
        No dates set. Add a start and end date under Change campaign.
      </p>
    );
  }
  const date = today ?? utcToZonedDate(new Date(), timeZone);
  const info = campaignPeriodInfo(startDate, endDate, date);
  const length = `${info.totalDays} ${info.totalDays === 1 ? 'day' : 'days'}`;
  return (
    <>
      <p className="campaign-period">
        {`${fromPosts ? 'From its posts: ' : ''}${formatDateRange(startDate, endDate)} (${length}). ${describeCampaignPeriod(info, endDate, date)}`}
      </p>
      {stillToGo > 0 && info.state === 'after' && (
        <p className="meta">
          {stillToGo === 1
            ? '1 post is still to go out after the end date, so the campaign is active.'
            : `${stillToGo} posts are still to go out after the end date, so the campaign is active.`}
        </p>
      )}
    </>
  );
}
