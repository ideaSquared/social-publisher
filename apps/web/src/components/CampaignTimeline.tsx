import { Link } from 'react-router';
import {
  WEEKDAY_NAMES,
  addDays,
  formatAccountWithPlatform,
  periodPosition,
  startOfWeek,
  utcToZonedDate,
  utcToZonedInput,
} from '@sp/contracts';
import type { CampaignDetailDto, PostDto, VariantDto } from '@sp/contracts';
import { countPostsOutsidePeriod } from '../campaignPeriodNotice.js';
import { formatInZone } from '../format.js';
import { UNTITLED_POST } from '../pages/PostsPage.js';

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
const MONTHS_SHORT = MONTHS.map((month) => month.slice(0, 3));

const monthIndex = (date: string): number => Number(date.split('-')[1] ?? '1') - 1;
const dayOfMonth = (date: string): number => Number(date.split('-')[2] ?? '1');

/** The time a variant has: when it was published, else scheduled, else planned. Cancelled and deleted have none. */
function variantInstant(variant: VariantDto): string | null {
  if (variant.status === 'cancelled' || variant.status === 'deleted') return null;
  return variant.publishedAt ?? variant.scheduledAt ?? variant.plannedAt;
}

interface TimedPost {
  readonly post: PostDto;
  /** The earliest of the post's times. */
  readonly at: string;
}

/** Every time of a post that falls outside the period, one entry per account. */
interface OutsideTime {
  readonly post: PostDto;
  readonly variant: VariantDto;
  readonly at: string;
}

function timedPosts(posts: readonly PostDto[]): {
  readonly timed: readonly TimedPost[];
  readonly untimed: readonly PostDto[];
} {
  const timed: TimedPost[] = [];
  const untimed: PostDto[] = [];
  for (const post of posts) {
    const times = post.variants
      .map(variantInstant)
      .filter((at): at is string => at !== null)
      .sort();
    const first = times[0];
    if (first === undefined) untimed.push(post);
    else timed.push({ post, at: first });
  }
  return { timed, untimed };
}

interface Props {
  readonly campaign: CampaignDetailDto;
  readonly workspaceId: string;
  readonly timeZone: string;
  /** Today's calendar date, for tests. Defaults to today in the time zone. */
  readonly today?: string;
}

/** The posts of a campaign across its period, one row for each Monday-to-Sunday week. */
export function CampaignTimeline({ campaign, workspaceId, timeZone, today }: Props) {
  const { startDate, endDate } = campaign;
  if (startDate === null || endDate === null) return null;
  const todayDate = today ?? utcToZonedDate(new Date(), timeZone);
  const { timed, untimed } = timedPosts(campaign.posts);
  const postPath = (post: PostDto) =>
    `/workspaces/${encodeURIComponent(workspaceId)}/posts/${encodeURIComponent(post.id)}`;
  const titleOf = (post: PostDto) => (post.title === '' ? UNTITLED_POST : post.title);

  const outside: OutsideTime[] = [];
  for (const post of campaign.posts) {
    for (const variant of post.variants) {
      const at = variantInstant(variant);
      if (at !== null && periodPosition(at, startDate, endDate, timeZone) !== 'inside') {
        outside.push({ post, variant, at });
      }
    }
  }
  outside.sort((a, b) => a.at.localeCompare(b.at));
  const outsidePosts = countPostsOutsidePeriod(campaign.posts, startDate, endDate, timeZone);

  const byDay = new Map<string, TimedPost[]>();
  for (const item of timed) {
    const day = utcToZonedDate(item.at, timeZone);
    byDay.set(day, [...(byDay.get(day) ?? []), item]);
  }
  for (const items of byDay.values()) items.sort((a, b) => a.at.localeCompare(b.at));

  const weeks: string[] = [];
  for (let monday = startOfWeek(startDate); monday <= endDate; monday = addDays(monday, 7)) {
    weeks.push(monday);
  }

  return (
    <section className="campaign-timeline" aria-labelledby="campaign-timeline-heading">
      <h3 id="campaign-timeline-heading">Timeline</h3>
      {outside.length > 0 && (
        <div className="plan-warning" role="note" aria-label="Times outside the campaign period">
          <p>
            <strong>
              {outsidePosts === 1
                ? '1 post has a time outside the campaign period.'
                : `${outsidePosts} posts have a time outside the campaign period.`}
            </strong>
          </p>
          <ul>
            {outside.map((item) => (
              <li key={item.variant.id}>
                <Link to={postPath(item.post)}>{titleOf(item.post)}</Link>,{' '}
                {formatAccountWithPlatform(item.variant.platform, item.variant.handle)},{' '}
                {formatInZone(item.at, timeZone)}
              </li>
            ))}
          </ul>
          <p>
            Their times were not moved. Use Recommend times to see a proposal, or change the time on
            the post.
          </p>
        </div>
      )}
      <div
        className="table-scroll timeline-scroll"
        role="region"
        aria-label="Timeline of posts by week"
        tabIndex={0}
      >
        <table className="timeline-table">
          <caption>Posts by day, in {timeZone} time</caption>
          <thead>
            <tr>
              <th scope="col">Week</th>
              {WEEKDAY_NAMES.map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((monday) => (
              <tr key={monday}>
                <th scope="row">
                  Week of {dayOfMonth(monday)} {MONTHS[monthIndex(monday)]}
                </th>
                {WEEKDAY_NAMES.map((name, index) => {
                  const date = addDays(monday, index);
                  const inside = date >= startDate && date <= endDate;
                  const items = byDay.get(date) ?? [];
                  const classes = [
                    'timeline-day',
                    inside ? '' : 'timeline-outside',
                    date === todayDate ? 'timeline-today' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <td key={name} className={classes}>
                      <span className="timeline-date">
                        {dayOfMonth(date)} {MONTHS_SHORT[monthIndex(date)]}
                      </span>
                      {date === todayDate && <span className="timeline-flag">Today</span>}
                      {!inside && <span className="timeline-flag">Outside the period</span>}
                      {items.length > 0 && (
                        <ul className="plain-list timeline-posts">
                          {items.map((item) => (
                            <li key={item.post.id}>
                              <Link to={postPath(item.post)}>
                                {utcToZonedInput(item.at, timeZone).split('T')[1]}{' '}
                                {titleOf(item.post)}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {untimed.length > 0 && (
        <p className="timeline-untimed">
          No time yet:{' '}
          {untimed.map((post, index) => (
            <span key={post.id}>
              {index > 0 && ', '}
              <Link to={postPath(post)}>{titleOf(post)}</Link>
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
