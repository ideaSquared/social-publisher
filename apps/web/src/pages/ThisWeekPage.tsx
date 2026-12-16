import { useCallback, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  DEFAULT_TIME_ZONE,
  PLATFORM_RULES,
  addDays,
  formatPlatformAccount,
  isCalendarDate,
  startOfWeek,
  utcToZonedDate,
  utcToZonedInput,
  weekDates,
  zonedDateRange,
} from '@sp/contracts';
import type { AttentionDto, AttentionVariantDto } from '@sp/contracts';
import { listCalendar } from '../api/client.js';
import { useAttention } from '../attention.js';
import { RowStatus } from '../components/PostBox.js';
import { ToApprove } from '../components/ToApprove.js';
import { VentureNote } from '../components/VentureNote.js';
import {
  UNTITLED_POST,
  formatDateRange,
  formatDayShort,
  formatShortDate,
  formatUtcDate,
} from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { countDays, daysBetween, groupEntriesByPost, groupRowsByDay } from '../thisWeek.js';
import type { PostRow } from '../thisWeek.js';
import { useVenture } from '../venture.js';

/** Numbers older than this are read again when the page opens. */
const STALE_AFTER_MS = 5000;

/** How many failed posts are named in the "Needs you" list. The link shows the rest. */
const FAILED_LINES = 3;

function ErrorLine({ message }: { readonly message: string }) {
  return (
    <p className="form-error" role="alert">
      <span className="error-prefix">Error: </span>
      {message}
    </p>
  );
}

function usableWeek(value: string | null): value is string {
  return value !== null && isCalendarDate(value) && value >= '1900-01-01' && value <= '2200-12-31';
}

/**
 * The home page, the Inbox: posts to approve, then what else needs the person today, then what
 * goes out this week.
 */
export function ThisWeekPage() {
  useDocumentTitle('Inbox');
  const { venture } = useVenture();
  const timeZone = venture?.timezone ?? DEFAULT_TIME_ZONE;
  const [searchParams, setSearchParams] = useSearchParams();
  const today = utcToZonedDate(new Date(), timeZone);
  const rawWeek = searchParams.get('week');
  const monday = startOfWeek(usableWeek(rawWeek) ? rawWeek : today);
  const thisMonday = startOfWeek(today);
  const dates = weekDates(monday);
  const first = dates[0] ?? monday;
  const last = dates[dates.length - 1] ?? monday;

  const goTo = (target: string | undefined): void => {
    const next = new URLSearchParams(searchParams);
    if (target === undefined || target === thisMonday) next.delete('week');
    else next.set('week', target);
    setSearchParams(next);
  };

  return (
    <>
      <h1>Inbox</h1>
      <VentureNote />
      <ToApprove />
      <NeedsYou today={today} timeZone={timeZone} />
      <DraftsNote />
      <GoingOut
        key={`${monday}|${venture?.id ?? ''}|${timeZone}`}
        dates={dates}
        today={today}
        timeZone={timeZone}
        isCurrentWeek={monday === thisMonday}
        workspaceId={venture?.id}
        showVenture={venture === undefined}
        controls={
          <>
            <p className="week-range">
              {formatDateRange(first, last)}. Times are in {timeZone}.
            </p>
            <div className="actions week-controls">
              <button type="button" className="sm" onClick={() => goTo(addDays(monday, -7))}>
                Previous week
              </button>
              <button type="button" className="sm" onClick={() => goTo(undefined)}>
                This week
              </button>
              <button type="button" className="sm" onClick={() => goTo(addDays(monday, 7))}>
                Next week
              </button>
            </div>
          </>
        }
      />
    </>
  );
}

// ---------- Needs you ----------

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function variantLabel(item: AttentionVariantDto): string {
  if (item.title !== '') return item.title;
  return item.captionPreview !== '' ? item.captionPreview : UNTITLED_POST;
}

function NeedsYou({ today, timeZone }: { readonly today: string; readonly timeZone: string }) {
  const { venture } = useVenture();
  const { attention, error, readAt, refresh } = useAttention();

  // The numbers may be older than the last thing done on another page: read them again once
  // when arriving. The first read of the whole app is fresh, so it is not repeated.
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current || attention === undefined) return;
    checked.current = true;
    if (Date.now() - readAt > STALE_AFTER_MS) refresh();
  }, [attention, readAt, refresh]);

  return (
    <section aria-labelledby="needs-you-heading">
      <h2 id="needs-you-heading">Needs you</h2>
      {attention === undefined && error === undefined && (
        <p role="status">Loading what needs you.</p>
      )}
      {attention === undefined && error !== undefined && <ErrorLine message={error.message} />}
      {attention !== undefined && (
        <NeedsList
          attention={attention}
          today={today}
          timeZone={timeZone}
          showVenture={venture === undefined}
          ventureName={venture?.name}
        />
      )}
    </section>
  );
}

function NeedsList({
  attention,
  today,
  timeZone,
  showVenture,
  ventureName,
}: {
  readonly attention: AttentionDto;
  readonly today: string;
  readonly timeZone: string;
  readonly showVenture: boolean;
  readonly ventureName: string | undefined;
}) {
  const { counts } = attention;
  const rows: ReactNode[] = [];

  if (counts.failed > 0) {
    const shown = attention.failed.slice(0, FAILED_LINES);
    rows.push(
      <NeedsRow
        key="failed"
        tone="danger"
        marker={
          <span className="status-chip status-failed">
            <span className="status-dot" aria-hidden="true" />
            Failed
          </span>
        }
        count={counts.failed}
        label={plural(counts.failed, 'failed post', 'failed posts')}
        linkLabel="Show failed posts"
        to="/posts?filter=failed"
      >
        <ul className="needs-lines">
          {shown.map((item) => (
            <li key={item.variantId}>
              <Link to={`/posts/${encodeURIComponent(item.postId)}`}>{variantLabel(item)}</Link> on{' '}
              {formatPlatformAccount(item.platform, item.handle)}
              {showVenture && <> ({item.workspaceName})</>}.{' '}
              {item.failureReason ?? 'No reason was given.'}
            </li>
          ))}
        </ul>
        {counts.failed > shown.length && (
          <p className="meta">{counts.failed - shown.length} more are in the list.</p>
        )}
      </NeedsRow>,
    );
  }

  if (counts.unknownResult > 0) {
    rows.push(
      <NeedsRow
        key="unknown"
        tone="warning"
        marker={
          <span className="status-chip status-publishing">
            <span className="status-dot" aria-hidden="true" />
            Unknown result
          </span>
        }
        count={counts.unknownResult}
        label={plural(
          counts.unknownResult,
          'post with an unknown result',
          'posts with an unknown result',
        )}
        linkLabel="Show posts with an unknown result"
        to="/posts?filter=unknown_result"
      >
        <p className="needs-detail">
          The platform did not say whether these went out. Check each account before trying again.
        </p>
      </NeedsRow>,
    );
  }

  if (counts.accountsNeedingReconnection > 0) {
    rows.push(
      <NeedsRow
        key="reconnect"
        tone="warning"
        marker={
          <span className="status-chip status-publishing">
            <span className="status-dot" aria-hidden="true" />
            Reconnect
          </span>
        }
        count={counts.accountsNeedingReconnection}
        label={plural(
          counts.accountsNeedingReconnection,
          'account needs reconnection',
          'accounts need reconnection',
        )}
        linkLabel="Show these accounts"
        to="/accounts?status=needs_attention"
      >
        <p className="needs-detail">
          {attention.accountsNeedingReconnection
            .map(
              (account) =>
                `${formatPlatformAccount(account.platform, account.handle)}${
                  showVenture ? ` (${account.workspaceName})` : ''
                }`,
            )
            .join(', ')}
          {counts.accountsNeedingReconnection > attention.accountsNeedingReconnection.length &&
            ', and more'}
          .
        </p>
      </NeedsRow>,
    );
  }

  if (attention.linkedinLoginEndsAt !== null) {
    rows.push(
      <NeedsRow
        key="linkedin-login"
        tone="warning"
        marker={
          <span className="status-chip status-publishing">
            <span className="status-dot" aria-hidden="true" />
            Reconnect soon
          </span>
        }
        count={1}
        label="LinkedIn login ends soon"
        linkLabel="Reconnect LinkedIn"
        to="/accounts/linkedin"
      >
        <p className="needs-detail">
          The LinkedIn login ends on {formatUtcDate(attention.linkedinLoginEndsAt)}. Reconnect
          before then, or posts to the LinkedIn pages will fail.
        </p>
      </NeedsRow>,
    );
  }

  if (counts.testPostsLeftLive > 0) {
    rows.push(
      <NeedsRow
        key="test-posts"
        tone="danger"
        marker={
          <span className="status-chip status-failed">
            <span className="status-dot" aria-hidden="true" />
            Test post
          </span>
        }
        count={counts.testPostsLeftLive}
        label={plural(
          counts.testPostsLeftLive,
          'test post may still be live',
          'test posts may still be live',
        )}
        linkLabel="Open the account"
        to={
          attention.testPostsLeftLive[0] === undefined
            ? '/accounts'
            : `/accounts?account=${encodeURIComponent(attention.testPostsLeftLive[0].accountId)}`
        }
      >
        <ul className="needs-lines">
          {attention.testPostsLeftLive.slice(0, FAILED_LINES).map((item) => (
            <li key={item.testId}>
              {formatPlatformAccount(item.platform, item.handle)}
              {showVenture && <> ({item.workspaceName})</>}. {item.message}
            </li>
          ))}
        </ul>
      </NeedsRow>,
    );
  }

  if (counts.readyToPost > 0) {
    const oldest = attention.oldestReadyToPostAt;
    const oldestDate = oldest === null ? undefined : utcToZonedDate(oldest, timeZone);
    const overdue = oldestDate === undefined ? 0 : daysBetween(oldestDate, today);
    rows.push(
      <NeedsRow
        key="ready"
        tone="plain"
        count={counts.readyToPost}
        label="ready to post"
        linkLabel="Open Ready to post"
        to="/ready-to-post"
      >
        {oldestDate !== undefined && (
          <p className="needs-detail">
            Oldest was due {formatShortDate(oldestDate)}
            {overdue > 0 && <> ({countDays(overdue)} overdue)</>}.
          </p>
        )}
      </NeedsRow>,
    );
  }

  if ((counts.openTrends ?? 0) > 0) {
    rows.push(
      <NeedsRow
        key="trends"
        tone="plain"
        count={counts.openTrends ?? 0}
        label={plural(counts.openTrends ?? 0, 'trend to post', 'trends to post')}
        linkLabel="Open Trends"
        to="/trends"
      >
        <p className="needs-detail">
          Add the trending sound in the TikTok or Instagram app, post, then mark it as posted.
        </p>
      </NeedsRow>,
    );
  }

  if (rows.length === 0) {
    return (
      <p className="empty">
        {ventureName === undefined ? 'Nothing needs you.' : `Nothing needs you in ${ventureName}.`}
      </p>
    );
  }
  return <ul className="needs-list">{rows}</ul>;
}

/** One line about drafts, when some wait to be built or could not be built. Nothing when none. */
function DraftsNote() {
  const { drafts } = useAttention();
  if (drafts.failed === 0 && drafts.waiting === 0) return null;
  return (
    <section aria-labelledby="drafts-note-heading">
      <h2 id="drafts-note-heading">Drafts</h2>
      <ul className="needs-list">
        {drafts.failed > 0 && (
          <NeedsRow
            tone="danger"
            count={drafts.failed}
            label={plural(drafts.failed, 'draft could not be built', 'drafts could not be built')}
            linkLabel="Open Drafts to see why"
            to="/drafts"
          />
        )}
        {drafts.waiting > 0 && (
          <NeedsRow
            tone="plain"
            count={drafts.waiting}
            label={plural(
              drafts.waiting,
              'draft waiting to be built',
              'drafts waiting to be built',
            )}
            linkLabel="Open Drafts"
            to="/drafts"
          />
        )}
      </ul>
    </section>
  );
}

function NeedsRow({
  tone,
  marker,
  count,
  label,
  linkLabel,
  to,
  children,
}: {
  readonly tone: 'danger' | 'warning' | 'plain';
  readonly marker?: ReactNode;
  readonly count: number;
  readonly label: string;
  readonly linkLabel: string;
  readonly to: string;
  readonly children?: ReactNode;
}) {
  return (
    <li className={`needs-row needs-${tone}`}>
      <div className="needs-body">
        <p className="needs-title">
          {marker}
          <strong>
            <span className="needs-count">{count}</span> {label}
          </strong>
        </p>
        {children}
      </div>
      <Link className="button sm needs-link" to={to}>
        {linkLabel}
      </Link>
    </li>
  );
}

// ---------- Going out this week ----------

function GoingOut({
  dates,
  today,
  timeZone,
  isCurrentWeek,
  workspaceId,
  showVenture,
  controls,
}: {
  readonly controls: ReactNode;
  readonly dates: readonly string[];
  readonly today: string;
  readonly timeZone: string;
  readonly isCurrentWeek: boolean;
  readonly workspaceId: string | undefined;
  readonly showVenture: boolean;
}) {
  const first = dates[0] ?? today;
  const last = dates[dates.length - 1] ?? today;
  const { state } = useResource(
    useCallback(
      (signal: AbortSignal) => {
        const range = zonedDateRange(first, last, timeZone);
        return listCalendar(
          {
            from: range.from.toISOString(),
            to: range.to.toISOString(),
            ...(workspaceId === undefined ? {} : { workspaceId }),
          },
          signal,
        );
      },
      [first, last, timeZone, workspaceId],
    ),
  );

  return (
    <section aria-labelledby="going-out-heading">
      <h2 id="going-out-heading">
        {isCurrentWeek
          ? 'Going out this week'
          : `Going out in the week of ${formatDayShort(first)}`}
      </h2>
      {controls}
      {state.status === 'loading' && <p role="status">Loading this week&apos;s posts.</p>}
      {state.status === 'error' && <ErrorLine message={state.error.message} />}
      {state.status === 'ready' && (
        <Days
          rows={groupEntriesByPost(state.data)}
          dates={dates}
          today={today}
          timeZone={timeZone}
          showVenture={showVenture}
        />
      )}
    </section>
  );
}

function Days({
  rows,
  dates,
  today,
  timeZone,
  showVenture,
}: {
  readonly rows: readonly PostRow[];
  readonly dates: readonly string[];
  readonly today: string;
  readonly timeZone: string;
  readonly showVenture: boolean;
}) {
  const byDay = groupRowsByDay(rows, dates, timeZone);
  return (
    <div className="week-days">
      {dates.map((date) => {
        const dayRows = byDay.get(date) ?? [];
        return (
          <div key={date} className="week-day-block">
            <h3>{date === today ? `Today, ${formatDayShort(date)}` : formatDayShort(date)}</h3>
            {dayRows.length === 0 ? (
              <p className="week-empty">
                Nothing scheduled. <Link to="/posts/new">New post</Link>
              </p>
            ) : (
              <ul className="week-list">
                {dayRows.map((row) => (
                  <PostRowItem
                    key={row.postId}
                    row={row}
                    timeZone={timeZone}
                    showVenture={showVenture}
                  />
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PostRowItem({
  row,
  timeZone,
  showVenture,
}: {
  readonly row: PostRow;
  readonly timeZone: string;
  readonly showVenture: boolean;
}) {
  const time = utcToZonedInput(row.at, timeZone).slice(11);
  const others = row.otherTimes.map((instant) => utcToZonedInput(instant, timeZone).slice(11));
  return (
    <li className="week-row">
      <span className="week-time">{time}</span>
      <div className="week-main">
        <p className="week-title">
          <Link to={`/posts/${encodeURIComponent(row.postId)}`}>{row.label}</Link>
        </p>
        {(showVenture || others.length > 0) && (
          <p className="meta">
            {showVenture && row.workspaceName}
            {showVenture && others.length > 0 && ' · '}
            {others.length > 0 && `Other accounts at ${[...new Set(others)].join(', ')}`}
          </p>
        )}
        <ul className="platform-list" aria-label="Platforms">
          {row.platforms.map((platform) => (
            <li key={platform} className="platform-chip">
              {PLATFORM_RULES[platform].label}
            </li>
          ))}
          {row.imageCount >= 2 && <li className="platform-chip">{row.imageCount} images</li>}
          {row.hasVideo && <li className="platform-chip">Video</li>}
        </ul>
      </div>
      <p className="week-status">
        <RowStatus row={row} />
      </p>
    </li>
  );
}
