import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  DEFAULT_TIME_ZONE,
  addDays,
  addMonths,
  fallbackVentureColour,
  isCalendarDate,
  isoWeekday,
  monthGridDates,
  utcToZonedDate,
  ventureColourOf,
  weekDates,
  zonedDateRange,
} from '@sp/contracts';
import type { BrandDto, CalendarEntryDto, CalendarQuery, WorkspaceDto } from '@sp/contracts';
import { listCalendar, toApiError } from '../api/client.js';
import type { ApiError } from '../api/client.js';
import { useMediaQuery } from '../hooks.js';
import { groupEntriesByPost } from '../thisWeek.js';
import type { PostRow } from '../thisWeek.js';
import { useVenture } from '../venture.js';
import { PostBox } from './PostBox.js';

export type CalendarView = 'month' | 'week';

/** Below this width the calendar is a list of days, not a grid. */
const NARROW_QUERY = '(max-width: 40rem)';
/**
 * The most posts one day shows in the month view before linking to the week, when the grid's
 * height is not known. When it is, as many as fit (see `fitMonthCells`).
 */
const MONTH_CELL_LIMIT = 4;
/** Never fewer than this, however short the window. */
const MONTH_CELL_MINIMUM = 1;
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
      /** Every venture the user can see, shown in the default time zone. */
      readonly kind: 'organisation';
      /** Only these ventures. Empty or left out: all of them. */
      readonly ventureIds?: readonly string[];
    }
  | {
      /** One venture, shown in its own time zone, with a filter for its brands. */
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

  // The venture is chosen in the top bar. Within one venture the calendar can narrow to a brand.
  const filterParam = 'brand';
  const filterOptions: readonly { readonly id: string; readonly name: string }[] = isWorkspace
    ? props.brands
    : [];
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
  const workspaceId = isWorkspace ? props.workspace.id : '';
  const brandId = filterValue;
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

  const ventureIds = props.kind === 'organisation' ? (props.ventureIds ?? []) : [];
  const shownVentures = new Set(ventureIds);
  const entriesByDate = new Map<string, CalendarEntryDto[]>();
  if (current?.status === 'ready') {
    for (const entry of current.entries) {
      // Several ventures are chosen with the chips: the rest are left out here.
      if (shownVentures.size > 0 && !shownVentures.has(entry.workspaceId)) continue;
      const day = utcToZonedDate(entry.at, timeZone);
      const list = entriesByDate.get(day);
      if (list === undefined) entriesByDate.set(day, [entry]);
      else list.push(entry);
    }
  }

  // One row for each post on each day: a post whose accounts fall on two days is on both.
  const rowsByDate = new Map<string, PostRow[]>(
    [...entriesByDate].map(([day, list]) => [day, groupEntriesByPost(list)]),
  );
  const { ventures } = useVenture();
  const colourOf = (id: string): string => {
    const venture = ventures.find((candidate) => candidate.id === id);
    return venture === undefined ? fallbackVentureColour(id) : ventureColourOf(venture);
  };
  const narrow = useMediaQuery(NARROW_QUERY, false);
  const month = date.slice(0, 7);
  // On a phone the month is a list of the days that have posts, and today.
  const agendaDates =
    view === 'week'
      ? dates
      : dates.filter(
          (day) =>
            day.startsWith(month) && (day === today || (rowsByDate.get(day)?.length ?? 0) > 0),
        );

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

  return (
    <div className={view === 'month' && !narrow ? 'calendar calendar-fill' : 'calendar'}>
      {/* The page draws its own heading, so that it stays the same element while the calendar
          loads. Replacing a heading loses a screen reader's place. */}
      <div className="calendar-bar">
        <h2 className="calendar-period" aria-live="polite">
          {heading}
        </h2>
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
          {isWorkspace && (
            <div className="calendar-filter">
              <label htmlFor={selectId}>Brand</label>
              <select
                id={selectId}
                value={filterValue}
                onChange={(event) =>
                  change({
                    [filterParam]: event.target.value === '' ? undefined : event.target.value,
                  })
                }
              >
                <option value="">All brands</option>
                {filterOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </div>
          )}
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
        (narrow ? (
          <Agenda
            dates={agendaDates}
            today={today}
            rowsByDate={rowsByDate}
            showVenture={!isWorkspace}
            timeZone={timeZone}
            colourOf={colourOf}
            emptyMonth={view === 'month' && current !== undefined && agendaDates.length === 0}
          />
        ) : view === 'month' ? (
          <MonthGrid
            caption={heading}
            weeks={chunkWeeks(dates)}
            month={month}
            today={today}
            rowsByDate={rowsByDate}
            showVenture={!isWorkspace}
            timeZone={timeZone}
            colourOf={colourOf}
            moreHref={(day) => ({ search: searchWith({ view: 'week', date: day }) })}
          />
        ) : (
          <Agenda
            dates={dates}
            today={today}
            rowsByDate={rowsByDate}
            showVenture={!isWorkspace}
            timeZone={timeZone}
            colourOf={colourOf}
            emptyMonth={false}
          />
        ))}
    </div>
  );
}

function TodayMark({ today }: { readonly today: boolean }): ReactNode {
  return today ? <span className="today-mark">Today</span> : null;
}

/*
 * Heights in the month grid, in rem. They must match calendar.css (".calendar-fill"), which
 * draws each part at exactly this height so the number of posts that fit can be worked out.
 */
const CELL_PADDING_REM = 0.375;
const DAY_LABEL_REM = 1.5;
const ENTRY_REM = 1.5;
const ENTRY_GAP_REM = 0.125;
const MORE_REM = 1.375;

interface MonthFit {
  /** The height of each week's row, in pixels. */
  readonly rowHeight: number;
  /** How many posts fit in a day with nothing else. */
  readonly all: number;
  /** How many fit above the "more" link. */
  readonly withMore: number;
}

/** The posts that fit in a cell of a grid whose rows share `available` pixels. */
export function fitMonthCells(available: number, weeks: number, rem: number): MonthFit | undefined {
  if (available <= 0 || weeks <= 0) return undefined;
  // One pixel a row for the border between rows.
  const rowHeight = Math.floor((available - weeks) / weeks);
  const inner = rowHeight - (CELL_PADDING_REM + DAY_LABEL_REM) * rem;
  const step = (ENTRY_REM + ENTRY_GAP_REM) * rem;
  const gap = ENTRY_GAP_REM * rem;
  return {
    rowHeight,
    all: Math.max(Math.floor((inner + gap) / step), MONTH_CELL_MINIMUM),
    withMore: Math.max(Math.floor((inner - MORE_REM * rem + gap) / step), MONTH_CELL_MINIMUM),
  };
}

/**
 * Measures the grid's box, which the page stretches to the bottom of the window, and shares its
 * height between the weeks. Undefined until measured, or where nothing can be measured.
 */
function useMonthFit(weeks: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<MonthFit | undefined>(undefined);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === 'undefined') return undefined;
    const measure = (): void => {
      const head = element.querySelector('thead')?.getBoundingClientRect().height ?? 0;
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const next = fitMonthCells(element.clientHeight - head, weeks, rem);
      setFit((previous) =>
        previous?.rowHeight === next?.rowHeight &&
        previous?.all === next?.all &&
        previous?.withMore === next?.withMore
          ? previous
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [weeks]);
  return { ref, fit };
}

function MonthGrid({
  caption,
  weeks,
  month,
  today,
  rowsByDate,
  showVenture,
  timeZone,
  colourOf,
  moreHref,
}: {
  readonly caption: string;
  readonly weeks: readonly (readonly string[])[];
  readonly month: string;
  readonly today: string;
  readonly rowsByDate: ReadonlyMap<string, readonly PostRow[]>;
  readonly showVenture: boolean;
  readonly timeZone: string;
  readonly colourOf: (workspaceId: string) => string;
  readonly moreHref: (date: string) => { readonly search: string };
}) {
  const { ref, fit } = useMonthFit(weeks.length);
  return (
    <div className="calendar-scroll" role="region" aria-label="Month grid" tabIndex={0} ref={ref}>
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
            <tr key={week[0]} style={fit === undefined ? undefined : { height: fit.rowHeight }}>
              {week.map((day) => {
                const rows = rowsByDate.get(day) ?? [];
                const limit =
                  fit === undefined
                    ? MONTH_CELL_LIMIT
                    : rows.length <= fit.all
                      ? rows.length
                      : fit.withMore;
                const shown = rows.slice(0, limit);
                const hidden = rows.length - shown.length;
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
                        {shown.map((row) => (
                          <li key={row.postId}>
                            <PostBox
                              row={row}
                              timeZone={timeZone}
                              colour={colourOf(row.workspaceId)}
                              showVenture={showVenture}
                              compact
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

/** The days one under another, each with its posts: the week view, and the phone's month. */
function Agenda({
  dates,
  today,
  rowsByDate,
  showVenture,
  timeZone,
  colourOf,
  emptyMonth,
}: {
  readonly dates: readonly string[];
  readonly today: string;
  readonly rowsByDate: ReadonlyMap<string, readonly PostRow[]>;
  readonly showVenture: boolean;
  readonly timeZone: string;
  readonly colourOf: (workspaceId: string) => string;
  readonly emptyMonth: boolean;
}) {
  const prefix = useId();
  if (emptyMonth) return <p>Nothing scheduled this month.</p>;
  return (
    <div className="calendar-week">
      {dates.map((day) => {
        const rows = rowsByDate.get(day) ?? [];
        const headingId = `${prefix}-${day}`;
        return (
          <section
            key={day}
            aria-labelledby={headingId}
            className={day === today ? 'week-day is-today' : 'week-day'}
          >
            <h3 id={headingId}>
              {fullDate(day)}
              <TodayMark today={day === today} />
            </h3>
            {rows.length === 0 ? (
              <p>Nothing scheduled.</p>
            ) : (
              <ul className="entry-list">
                {rows.map((row) => (
                  <li key={row.postId}>
                    <PostBox
                      row={row}
                      timeZone={timeZone}
                      colour={colourOf(row.workspaceId)}
                      showVenture={showVenture}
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
