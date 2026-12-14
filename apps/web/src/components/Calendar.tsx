import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  DEFAULT_TIME_ZONE,
  POST_FORMAT_LABELS,
  addDays,
  addMonths,
  formatAccountWithPlatform,
  formatPlatformAccount,
  isCalendarDate,
  isoWeekday,
  monthGridDates,
  utcToZonedDate,
  utcToZonedInput,
  weekDates,
  zonedDateRange,
} from '@sp/contracts';
import type { BrandDto, CalendarEntryDto, CalendarQuery, WorkspaceDto } from '@sp/contracts';
import { listCalendar, toApiError } from '../api/client.js';
import type { ApiError } from '../api/client.js';
import { VARIANT_STATUS_LABELS } from '../format.js';
import { UNTITLED_POST } from '../pages/PostsPage.js';
import { ApprovalChip } from './ApprovalChip.js';
import { StatusChip } from './StatusChip.js';

export type CalendarView = 'month' | 'week';

/** The most entries one day shows in the month view before linking to the week. */
const MONTH_CELL_LIMIT = 4;
/** Dates outside these years are ignored, so the date arithmetic stays well inside its range. */
const FIRST_YEAR = 1900;
const LAST_YEAR = 2200;

const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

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
] as const;

export type CalendarProps =
  | {
      /** Every workspace the user can see, shown in the default time zone. */
      readonly kind: 'organisation';
      readonly workspaces: readonly WorkspaceDto[];
    }
  | {
      /** One workspace, shown in its own time zone. */
      readonly kind: 'workspace';
      readonly workspace: WorkspaceDto;
      readonly brands: readonly BrandDto[];
    };

interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function parts(date: string): DateParts {
  const [year = '', month = '', day = ''] = date.split('-');
  return { year: Number(year), month: Number(month), day: Number(day) };
}

function monthName(month: number): string {
  return MONTHS[month - 1] ?? '';
}

/** "Monday 14 December 2026". */
function fullDate(date: string): string {
  const { year, month, day } = parts(date);
  return `${WEEKDAYS[isoWeekday(date) - 1] ?? ''} ${day} ${monthName(month)} ${year}`;
}

function usableDate(value: string | null): value is string {
  if (value === null || !isCalendarDate(value)) return false;
  const year = parts(value).year;
  return year >= FIRST_YEAR && year <= LAST_YEAR;
}

/** The period in words, as the heading and the month table caption give it. */
function describePeriod(view: CalendarView, date: string, dates: readonly string[]): string {
  if (view === 'month') {
    const { year, month } = parts(date);
    return `${monthName(month)} ${year}`;
  }
  const first = parts(dates[0] ?? date);
  const last = parts(dates[dates.length - 1] ?? date);
  const end = `${last.day} ${monthName(last.month)} ${last.year}`;
  if (first.year !== last.year) {
    return `${first.day} ${monthName(first.month)} ${first.year} to ${end}`;
  }
  if (first.month !== last.month) return `${first.day} ${monthName(first.month)} to ${end}`;
  return `${first.day} to ${end}`;
}

function chunkWeeks(dates: readonly string[]): string[][] {
  const weeks: string[][] = [];
  for (let index = 0; index < dates.length; index += 7) weeks.push(dates.slice(index, index + 7));
  return weeks;
}

type Loaded =
  | {
      readonly key: string;
      readonly status: 'ready';
      readonly entries: readonly CalendarEntryDto[];
    }
  | { readonly key: string; readonly status: 'error'; readonly error: ApiError };

export function Calendar(props: CalendarProps) {
  const isWorkspace = props.kind === 'workspace';
  const timeZone = isWorkspace ? props.workspace.timezone : DEFAULT_TIME_ZONE;
  const [searchParams, setSearchParams] = useSearchParams();
  const selectId = useId();

  const filterParam = isWorkspace ? 'brand' : 'workspace';
  const filterOptions: readonly { readonly id: string; readonly name: string }[] = isWorkspace
    ? props.brands
    : props.workspaces;
  const filterLabel = isWorkspace ? 'Brand' : 'Workspace';
  const filterAll = isWorkspace ? 'All brands' : 'All workspaces';
  const rawFilter = searchParams.get(filterParam) ?? '';
  const filterValue = filterOptions.some((option) => option.id === rawFilter) ? rawFilter : '';

  const today = utcToZonedDate(new Date(), timeZone);
  const rawDate = searchParams.get('date');
  const date = usableDate(rawDate) ? rawDate : today;
  const view: CalendarView = searchParams.get('view') === 'week' ? 'week' : 'month';

  const dates = view === 'month' ? monthGridDates(date) : weekDates(date);
  const firstDate = dates[0] ?? date;
  const lastDate = dates[dates.length - 1] ?? date;
  const range = zonedDateRange(firstDate, lastDate, timeZone);
  const from = range.from.toISOString();
  const to = range.to.toISOString();
  const workspaceId = isWorkspace ? props.workspace.id : filterValue;
  const brandId = isWorkspace ? filterValue : '';
  const requestKey = [from, to, workspaceId, brandId].join('|');

  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const key = [from, to, workspaceId, brandId].join('|');
    const query: CalendarQuery = {
      from,
      to,
      ...(workspaceId !== '' ? { workspaceId } : {}),
      ...(brandId !== '' ? { brandId } : {}),
    };
    listCalendar(query, controller.signal).then(
      (entries) => {
        if (!controller.signal.aborted) setLoaded({ key, status: 'ready', entries });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, status: 'error', error: toApiError(error) });
        }
      },
    );
    return () => controller.abort();
  }, [from, to, workspaceId, brandId]);
  // Results for an earlier period or filter count as still loading.
  const current = loaded?.key === requestKey ? loaded : undefined;

  const entriesByDate = new Map<string, CalendarEntryDto[]>();
  if (current?.status === 'ready') {
    for (const entry of current.entries) {
      const day = utcToZonedDate(entry.at, timeZone);
      const list = entriesByDate.get(day);
      if (list === undefined) entriesByDate.set(day, [entry]);
      else list.push(entry);
    }
  }

  /** The query string with some parameters changed and every other one kept. */
  const searchWith = (changes: Readonly<Record<string, string | undefined>>): string => {
    const next = new URLSearchParams(searchParams);
    for (const [name, value] of Object.entries(changes)) {
      if (value === undefined) next.delete(name);
      else next.set(name, value);
    }
    return `?${next.toString()}`;
  };
  const change = (changes: Readonly<Record<string, string | undefined>>): void => {
    setSearchParams(new URLSearchParams(searchWith(changes)));
  };

  const step = (direction: 1 | -1): string =>
    view === 'month' ? addMonths(`${date.slice(0, 8)}01`, direction) : addDays(date, 7 * direction);

  const period = describePeriod(view, date, dates);
  const heading = `${period} (${timeZone})`;
  const newPostHref = isWorkspace
    ? `/workspaces/${encodeURIComponent(props.workspace.id)}/posts/new`
    : undefined;
  const canCreate = isWorkspace && props.workspace.canManage;

  const Period = isWorkspace ? 'h3' : 'h2';

  return (
    <div className="calendar">
      {/* The organisation page draws its own heading, so that it stays the same element
          while the calendar loads. Replacing a heading loses a screen reader's place. */}
      {isWorkspace && (
        <div className="section-head">
          <h2>Calendar</h2>
          {canCreate && newPostHref !== undefined && (
            <Link className="button primary" to={newPostHref}>
              New post
            </Link>
          )}
        </div>
      )}
      <div className="calendar-bar">
        <Period className="calendar-period" aria-live="polite">
          {heading}
        </Period>
        <div className="calendar-toolbar">
          <div className="calendar-buttons">
            <button type="button" onClick={() => change({ date: step(-1) })}>
              Previous
            </button>
            <button type="button" onClick={() => change({ date: today })}>
              Today
            </button>
            <button type="button" onClick={() => change({ date: step(1) })}>
              Next
            </button>
          </div>
          <div className="calendar-views" role="group" aria-label="View">
            <Link
              to={{ search: searchWith({ view: 'month' }) }}
              aria-current={view === 'month' ? 'true' : undefined}
            >
              Month
            </Link>
            <Link
              to={{ search: searchWith({ view: 'week' }) }}
              aria-current={view === 'week' ? 'true' : undefined}
            >
              Week
            </Link>
          </div>
          <div className="calendar-filter">
            <label htmlFor={selectId}>{filterLabel}</label>
            <select
              id={selectId}
              value={filterValue}
              onChange={(event) =>
                change({
                  [filterParam]: event.target.value === '' ? undefined : event.target.value,
                })
              }
            >
              <option value="">{filterAll}</option>
              {filterOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      {current === undefined && <p role="status">Loading calendar.</p>}
      {current?.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {current.error.message}
        </p>
      )}
      {current?.status !== 'error' &&
        (view === 'month' ? (
          <MonthGrid
            caption={heading}
            weeks={chunkWeeks(dates)}
            month={date.slice(0, 7)}
            today={today}
            entriesByDate={entriesByDate}
            showWorkspace={!isWorkspace}
            timeZone={timeZone}
            moreHref={(day) => ({ search: searchWith({ view: 'week', date: day }) })}
          />
        ) : (
          <WeekDays
            dates={dates}
            today={today}
            entriesByDate={entriesByDate}
            showWorkspace={!isWorkspace}
            timeZone={timeZone}
            level={isWorkspace ? 4 : 3}
          />
        ))}
    </div>
  );
}

function TodayMark({ today }: { readonly today: boolean }): ReactNode {
  return today ? <span className="today-mark">Today</span> : null;
}

function MonthGrid({
  caption,
  weeks,
  month,
  today,
  entriesByDate,
  showWorkspace,
  timeZone,
  moreHref,
}: {
  readonly caption: string;
  readonly weeks: readonly (readonly string[])[];
  readonly month: string;
  readonly today: string;
  readonly entriesByDate: ReadonlyMap<string, readonly CalendarEntryDto[]>;
  readonly showWorkspace: boolean;
  readonly timeZone: string;
  readonly moreHref: (date: string) => { readonly search: string };
}) {
  return (
    <div className="calendar-scroll" role="region" aria-label="Month grid" tabIndex={0}>
      <table className="calendar-month">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {WEEKDAYS.map((name) => (
              <th scope="col" key={name}>
                <span aria-hidden="true">{name.slice(0, 3)}</span>
                <span className="visually-hidden">{name}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                const entries = entriesByDate.get(day) ?? [];
                const shown = entries.slice(0, MONTH_CELL_LIMIT);
                const hidden = entries.length - shown.length;
                const isToday = day === today;
                const classes = [
                  isToday ? 'is-today' : '',
                  day.startsWith(month) ? '' : 'outside-month',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <td key={day} className={classes}>
                    <p className="day-label">
                      <span aria-hidden="true" className="day-number">
                        {parts(day).day}
                      </span>
                      <span className="visually-hidden">{fullDate(day)}</span>
                      <TodayMark today={isToday} />
                    </p>
                    {shown.length > 0 && (
                      <ul className="entry-list">
                        {shown.map((entry) => (
                          <li key={entry.variantId}>
                            <EntryLink
                              entry={entry}
                              showWorkspace={showWorkspace}
                              timeZone={timeZone}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                    {hidden > 0 && (
                      <p className="more-entries">
                        <Link to={moreHref(day)}>
                          {hidden} more
                          <span className="visually-hidden"> on {fullDate(day)}</span>
                        </Link>
                      </p>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WeekDays({
  dates,
  today,
  entriesByDate,
  showWorkspace,
  timeZone,
  level,
}: {
  readonly dates: readonly string[];
  readonly today: string;
  readonly entriesByDate: ReadonlyMap<string, readonly CalendarEntryDto[]>;
  readonly showWorkspace: boolean;
  readonly timeZone: string;
  readonly level: 3 | 4;
}) {
  const prefix = useId();
  const DayHeading = level === 3 ? 'h3' : 'h4';
  return (
    <div className="calendar-week">
      {dates.map((day) => {
        const entries = entriesByDate.get(day) ?? [];
        const headingId = `${prefix}-${day}`;
        return (
          <section
            key={day}
            aria-labelledby={headingId}
            className={day === today ? 'week-day is-today' : 'week-day'}
          >
            <DayHeading id={headingId}>
              {fullDate(day)}
              <TodayMark today={day === today} />
            </DayHeading>
            {entries.length === 0 ? (
              <p>Nothing scheduled</p>
            ) : (
              <ul className="entry-list">
                {entries.map((entry) => (
                  <li key={entry.variantId}>
                    <EntryLink
                      entry={entry}
                      showWorkspace={showWorkspace}
                      timeZone={timeZone}
                      detailed
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function EntryLink({
  entry,
  showWorkspace,
  timeZone,
  detailed = false,
}: {
  readonly entry: CalendarEntryDto;
  readonly showWorkspace: boolean;
  readonly timeZone: string;
  readonly detailed?: boolean;
}) {
  const time = utcToZonedInput(entry.at, timeZone).slice(11);
  const label = entry.title !== '' ? entry.title : entry.captionPreview || UNTITLED_POST;
  // The platform is always named, so accounts with the same name on different platforms differ.
  const handle = detailed
    ? formatPlatformAccount(entry.platform, entry.handle)
    : formatAccountWithPlatform(entry.platform, entry.handle);
  // The separators are read out by screen readers but not drawn: the parts are laid out as chips.
  // Two lines under the title: the status and account, then where it belongs.
  // A post waiting for approval is a plan, not a scheduled post, and says so instead.
  const awaitingApproval = entry.approvalState === 'awaiting_approval';
  const statusLabel = awaitingApproval ? 'Needs approval' : VARIANT_STATUS_LABELS[entry.status];
  const lines: ReadonlyArray<ReadonlyArray<readonly [string, ReactNode]>> = [
    [
      [
        'status',
        awaitingApproval ? (
          <ApprovalChip state="awaiting_approval" />
        ) : (
          <StatusChip status={entry.status} />
        ),
      ],
      ['handle', <span className="entry-handle">{handle}</span>],
    ],
    [
      ['brand', <span>{entry.brandName}</span>],
      ...(showWorkspace ? ([['workspace', <span>{entry.workspaceName}</span>]] as const) : []),
    ],
    // Where there is room, which campaign it belongs to and its code and format.
    ...(detailed && (entry.campaignName !== null || entry.postCode !== null)
      ? ([
          [
            ...(entry.campaignName === null
              ? []
              : ([['campaign', <span>{entry.campaignName}</span>]] as const)),
            ...(entry.postCode === null
              ? []
              : ([['code', <span className="entry-code">{entry.postCode}</span>]] as const)),
            ['format', <span>{POST_FORMAT_LABELS[entry.format]}</span>],
          ],
        ] as const)
      : []),
  ];
  const summary = [
    `${time} ${label}`,
    statusLabel,
    handle,
    entry.brandName,
    ...(entry.campaignName === null ? [] : [entry.campaignName]),
    ...(entry.postCode === null ? [] : [entry.postCode]),
    ...(showWorkspace ? [entry.workspaceName] : []),
  ].join(', ');
  return (
    <Link
      className={`entry status-${entry.status}${awaitingApproval ? ' entry-awaiting' : ''}${detailed ? ' entry-detailed' : ''}`}
      title={summary}
      to={`/workspaces/${encodeURIComponent(entry.workspaceId)}/posts/${encodeURIComponent(entry.postId)}`}
    >
      {detailed && entry.imageUrl !== null && (
        <img className="entry-image" src={entry.imageUrl} alt="" />
      )}
      <span className="entry-text">
        <span className="entry-title">
          <span className="entry-time">{time}</span> <span className="entry-label">{label}</span>
        </span>{' '}
        <span className="entry-meta">
          {lines.map((line, lineIndex) => (
            <span key={line[0]?.[0]} className="entry-line">
              {line.map(([key, part], index) => (
                <span key={key} className="entry-part">
                  {(lineIndex > 0 || index > 0) && (
                    <>
                      <span className="visually-hidden">,</span>{' '}
                    </>
                  )}
                  {part}
                </span>
              ))}
            </span>
          ))}
        </span>
        {detailed && entry.title !== '' && entry.captionPreview !== '' && (
          <>
            {' '}
            <span className="entry-caption">{entry.captionPreview}</span>
          </>
        )}
      </span>
    </Link>
  );
}
