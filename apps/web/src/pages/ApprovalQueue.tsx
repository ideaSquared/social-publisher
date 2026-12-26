import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject, TouchEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  PLATFORM_RULES,
  formatAccountName,
  handledOutsideState,
  utcToZonedInput,
} from '@sp/contracts';
import type { ApprovalItemDto, PostDto, VariantDto } from '@sp/contracts';
import {
  approvePost,
  listApprovals,
  rejectPost,
  reopenPost,
  toApiError,
  unapprovePost,
} from '../api/client.js';
import {
  ALREADY_POSTED_LABEL,
  accountsToApprove,
  groupByVenture,
  nextInQueue,
  previousInQueue,
  queueProblems,
  readTime,
} from '../approvals.js';
import { useApprovalSort } from '../approvalSort.js';
import { ApprovalSortSelect } from '../components/ApprovalSortSelect.js';
import { VideoDownloads } from '../components/VideoDownloads.js';
import { useIncludeByHand } from '../byHand.js';
import { useReadyCount } from '../attention.js';
import { UNTITLED_POST } from '../format.js';
import { useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

/** How long "Undo" stays after a decision. */
export const UNDO_MS = 8000;

type Decision = 'approved' | 'rejected';

interface StatusLine {
  /** Changes with every new line, so the timer that hides "Undo" starts again. */
  readonly id: number;
  readonly kind: 'done' | 'error';
  readonly text: string;
  readonly undo?: () => void;
}

const titleOf = (post: PostDto): string => (post.title === '' ? UNTITLED_POST : post.title);
const left = (count: number): string => `${count} left.`;

/** The planned time of an account, as the time field holds it. */
function plannedInput(item: ApprovalItemDto, variant: VariantDto): string {
  return variant.plannedAt === null
    ? ''
    : utcToZonedInput(variant.plannedAt, item.workspaceTimezone);
}

/** True when the event comes from somewhere typing happens, where the single-letter keys must not act. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT', 'VIDEO', 'AUDIO'].includes(target.tagName);
}

/**
 * The default view of "Needs approval": one post at a time, as it will look, with Approve,
 * Reject and Skip in a bar that stays on screen. A decision shows the next post at once and is
 * sent in the background; a refusal brings the post back with the reason.
 */
export function ApprovalQueue() {
  const { refresh } = useReadyCount();
  const { venture } = useVenture();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listApprovals('awaiting_approval', signal), []),
  );
  const [decided, setDecided] = useState<Readonly<Record<string, Decision>>>({});
  const [currentId, setCurrentId] = useState<string | undefined>(
    () => searchParams.get('post') ?? undefined,
  );
  const [times, setTimes] = useState<Readonly<Record<string, string>>>({});
  /** By-hand accounts ticked as already posted. */
  const [posted, setPosted] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<StatusLine | undefined>(undefined);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [showProblems, setShowProblems] = useState(false);
  const [includeByHand, setIncludeByHand] = useIncludeByHand();
  const [sort, setSort] = useApprovalSort();
  const heading = useRef<HTMLHeadingElement | null>(null);
  const reasonField = useRef<HTMLInputElement | null>(null);
  const rejectButton = useRef<HTMLButtonElement | null>(null);
  const focusPost = useRef(false);
  const lineId = useRef(0);

  const say = useCallback((kind: StatusLine['kind'], text: string, undo?: () => void) => {
    lineId.current += 1;
    setStatus({ id: lineId.current, kind, text, ...(undo === undefined ? {} : { undo }) });
  }, []);

  // "Undo" goes after a few seconds; the line itself stays until the next one.
  useEffect(() => {
    if (status?.undo === undefined) return undefined;
    const timer = window.setTimeout(
      () =>
        setStatus((current) =>
          current?.id === status.id
            ? { id: current.id, kind: current.kind, text: current.text }
            : current,
        ),
      UNDO_MS,
    );
    return () => window.clearTimeout(timer);
  }, [status]);

  const all = state.status === 'ready' ? state.data.items : [];
  const chosen =
    venture === undefined ? all : all.filter((item) => item.post.workspaceId === venture.id);
  const items =
    sort === 'venture' ? groupByVenture(chosen).flatMap((group) => group.items) : chosen;
  const waiting = items.filter((item) => decided[item.post.id] === undefined);
  const ids = waiting.map((item) => item.post.id);
  const index = Math.max(0, currentId === undefined ? 0 : ids.indexOf(currentId));
  const current = waiting[index];

  // A new post on screen: put focus on its title, so a screen reader reads it out.
  useEffect(() => {
    if (!focusPost.current) return;
    focusPost.current = false;
    heading.current?.focus();
  }, [current?.post.id]);

  const show = (id: string | undefined): void => {
    focusPost.current = true;
    setCurrentId(id);
    setRejecting(false);
    setReason('');
    setShowProblems(false);
  };

  const timeOf = (item: ApprovalItemDto, variant: VariantDto): string =>
    times[variant.id] ?? plannedInput(item, variant);

  const undecide = (postId: string): void =>
    setDecided((existing) =>
      Object.fromEntries(Object.entries(existing).filter(([key]) => key !== postId)),
    );

  if (state.status === 'loading') return <p role="status">Loading posts.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }

  const where = venture === undefined ? '' : ` in ${venture.name}`;

  function approve(item: ApprovalItemDto): void {
    const { post } = item;
    const done = post.variants.filter(
      (variant) => variant.status === 'draft' && posted.has(variant.id),
    );
    const drafts = accountsToApprove(post, includeByHand).approve.filter(
      (variant) => !posted.has(variant.id),
    );
    const none = drafts.length === 0 && done.length === 0;
    const now = new Date();
    const blocked = drafts.some((variant) =>
      queueProblems(post, variant, timeOf(item, variant), item.workspaceTimezone, now).some(
        (problem) => !problem.note,
      ),
    );
    if (none || blocked) {
      setShowProblems(true);
      say(
        'error',
        none ? 'Not approved. Add an account first.' : 'Not approved. Fix the problems first.',
      );
      const first = document.querySelector<HTMLInputElement>(
        '.queue-account input:invalid, .queue-account input[aria-invalid="true"]',
      );
      first?.focus();
      return;
    }
    const typed: Record<string, string> = {};
    for (const variant of [...drafts, ...done]) {
      const input = timeOf(item, variant);
      if (input === plannedInput(item, variant)) continue;
      const read = readTime(input, item.workspaceTimezone);
      if ('at' in read) typed[variant.id] = read.at.toISOString();
    }
    const title = titleOf(post);
    const remaining = ids.length - 1;
    const sent = approvePost(post.id, {
      variantIds: drafts.map((variant) => variant.id),
      times: typed,
      useNextFreeSlot: true,
      ...(done.length === 0 ? {} : { postedVariantIds: done.map((variant) => variant.id) }),
    }).then(
      () => {
        refresh();
        return true;
      },
      (error: unknown) => {
        const failure = toApiError(error);
        const reasons =
          failure.fields.length > 0
            ? failure.fields.map((field) => field.message).join(' ')
            : failure.message;
        undecide(post.id);
        show(post.id);
        say('error', `Not approved: ${title}. ${reasons}`);
        return false;
      },
    );
    setDecided((existing) => ({ ...existing, [post.id]: 'approved' }));
    show(nextInQueue(ids, post.id));
    say('done', `Approved. ${left(remaining)}`, () => {
      void sent.then(async (ok) => {
        if (!ok) return;
        try {
          await unapprovePost(post.id);
          refresh();
          undecide(post.id);
          show(post.id);
          say('done', `Approval undone: ${title}.`);
        } catch (error) {
          say('error', `Could not undo: ${toApiError(error).message}`);
        }
      });
    });
  }

  function reject(item: ApprovalItemDto): void {
    const { post } = item;
    const title = titleOf(post);
    const remaining = ids.length - 1;
    const text = reason.trim();
    const sent = rejectPost(post.id, text === '' ? {} : { reason: text }).then(
      () => {
        refresh();
        return true;
      },
      (error: unknown) => {
        undecide(post.id);
        show(post.id);
        say('error', `Not rejected: ${title}. ${toApiError(error).message}`);
        return false;
      },
    );
    setDecided((existing) => ({ ...existing, [post.id]: 'rejected' }));
    show(nextInQueue(ids, post.id));
    say('done', `Rejected. ${left(remaining)}`, () => {
      void sent.then(async (ok) => {
        if (!ok) return;
        try {
          await reopenPost(post.id);
          refresh();
          undecide(post.id);
          show(post.id);
          say('done', `Rejection undone: ${title}.`);
        } catch (error) {
          say('error', `Could not undo: ${toApiError(error).message}`);
        }
      });
    });
  }

  function skip(item: ApprovalItemDto): void {
    const next = nextInQueue(ids, item.post.id);
    if (next === undefined) {
      say('done', 'No other post is waiting.');
      return;
    }
    show(next);
    say('done', 'Skipped.', () => {
      show(item.post.id);
      say('done', `Back to: ${titleOf(item.post)}.`);
    });
  }

  function previous(item: ApprovalItemDto): void {
    const before = previousInQueue(ids, item.post.id);
    if (before !== undefined) show(before);
  }

  function startRejecting(): void {
    setRejecting(true);
    queueMicrotask(() => reasonField.current?.focus());
  }

  const editState = (item: ApprovalItemDto) => ({
    returnTo: `/needs-approval?post=${encodeURIComponent(item.post.id)}`,
  });
  const composerOf = (item: ApprovalItemDto) => `/posts/${encodeURIComponent(item.post.id)}`;

  const actions = {
    approve: () => current !== undefined && current.canManage && approve(current),
    reject: () => current !== undefined && current.canManage && startRejecting(),
    skip: () => current !== undefined && skip(current),
    previous: () => current !== undefined && previous(current),
    edit: () =>
      current !== undefined && void navigate(composerOf(current), { state: editState(current) }),
  };

  return (
    <div className="queue">
      <QueueKeys actions={actions} enabled={current !== undefined && !rejecting} />
      <div className="queue-top">
        {current !== undefined && (
          <p className="queue-progress">
            <strong>
              Post {index + 1} of {waiting.length}
            </strong>
            <span>
              {current.workspaceName}
              {current.post.brandName !== '' && current.post.brandName !== current.workspaceName
                ? ` · ${current.post.brandName}`
                : ''}
            </span>
          </p>
        )}
        <div className="queue-tools">
          {current !== undefined && (
            <button
              type="button"
              className="sm"
              disabled={index === 0}
              aria-keyshortcuts="ArrowLeft"
              onClick={() => previous(current)}
            >
              Previous
            </button>
          )}
          <ApprovalSortSelect
            value={sort}
            onChange={(next) => {
              setSort(next);
              // A new order starts at its first post. Focus stays on the control.
              setCurrentId(undefined);
              setRejecting(false);
              setReason('');
              setShowProblems(false);
            }}
          />
          <label className="check queue-byhand">
            <input
              type="checkbox"
              checked={includeByHand}
              onChange={(event) => setIncludeByHand(event.target.checked)}
            />
            <span>Include accounts I post by hand</span>
          </label>
          <Link className="button sm" to={{ search: '?view=list' }}>
            See all as a list
          </Link>
          {current !== undefined && (
            <details className="queue-keys">
              <summary>Keys</summary>
              <dl>
                <div>
                  <dt>
                    <kbd>A</kbd>
                  </dt>
                  <dd>Approve</dd>
                </div>
                <div>
                  <dt>
                    <kbd>R</kbd>
                  </dt>
                  <dd>Reject</dd>
                </div>
                <div>
                  <dt>
                    <kbd>S</kbd> or <kbd>→</kbd>
                  </dt>
                  <dd>Skip</dd>
                </div>
                <div>
                  <dt>
                    <kbd>←</kbd>
                  </dt>
                  <dd>Previous</dd>
                </div>
                <div>
                  <dt>
                    <kbd>E</kbd>
                  </dt>
                  <dd>Edit post</dd>
                </div>
              </dl>
            </details>
          )}
        </div>
      </div>

      {current === undefined ? (
        <p className="empty queue-empty">
          Nothing waiting for approval{where}. <Link to="/calendar">Calendar</Link>
        </p>
      ) : (
        <QueuePost
          key={current.post.id}
          item={current}
          heading={heading}
          timeOf={(variant) => timeOf(current, variant)}
          onTime={(variant, value) =>
            setTimes((existing) => ({ ...existing, [variant.id]: value }))
          }
          posted={posted}
          onPosted={(variant, value) =>
            setPosted((existing) => {
              const next = new Set(existing);
              if (value) next.add(variant.id);
              else next.delete(variant.id);
              return next;
            })
          }
          showProblems={showProblems}
          includeByHand={includeByHand}
          composer={composerOf(current)}
          editState={editState(current)}
        />
      )}

      <div className="queue-bar">
        {status !== undefined && (
          <p
            key={status.id}
            className={status.kind === 'error' ? 'queue-status field-error' : 'queue-status'}
            role={status.kind === 'error' ? 'alert' : 'status'}
          >
            {status.kind === 'error' && <span className="error-prefix">Error: </span>}
            {status.text}
            {status.undo !== undefined && (
              <>
                {' '}
                <button type="button" className="sm" onClick={status.undo}>
                  Undo
                </button>
              </>
            )}
          </p>
        )}
        {current !== undefined &&
          (rejecting ? (
            <form
              className="queue-reject"
              aria-label="Reject"
              onSubmit={(event) => {
                event.preventDefault();
                reject(current);
              }}
              onKeyDown={(event: ReactKeyboardEvent) => {
                if (event.key === 'Escape') {
                  setRejecting(false);
                  queueMicrotask(() => rejectButton.current?.focus());
                }
              }}
            >
              <label className="queue-reason">
                <span>Reason (optional)</span>
                <input
                  ref={reasonField}
                  type="text"
                  maxLength={500}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <div className="queue-buttons">
                <button type="submit" className="danger">
                  Reject post
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRejecting(false);
                    queueMicrotask(() => rejectButton.current?.focus());
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="queue-buttons" role="group" aria-label="Decide">
              <button
                type="button"
                className="primary"
                disabled={!current.canManage}
                aria-keyshortcuts="A"
                onClick={() => approve(current)}
              >
                Approve
              </button>
              <button
                type="button"
                ref={rejectButton}
                disabled={!current.canManage}
                aria-keyshortcuts="R"
                onClick={startRejecting}
              >
                Reject
              </button>
              <button type="button" aria-keyshortcuts="S ArrowRight" onClick={() => skip(current)}>
                Skip
              </button>
            </div>
          ))}
      </div>
    </div>
  );
}

/** The single-letter keys. They do nothing while typing in a field. */
function QueueKeys({
  actions,
  enabled,
}: {
  readonly actions: Readonly<
    Record<'approve' | 'reject' | 'skip' | 'previous' | 'edit', () => unknown>
  >;
  readonly enabled: boolean;
}) {
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTyping(event.target)) return;
      if (event.target instanceof HTMLElement && event.target.closest('dialog') !== null) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const action =
        key === 'a'
          ? latest.current.approve
          : key === 'r'
            ? latest.current.reject
            : key === 's' || key === 'ArrowRight'
              ? latest.current.skip
              : key === 'ArrowLeft'
                ? latest.current.previous
                : key === 'e'
                  ? latest.current.edit
                  : undefined;
      if (action === undefined) return;
      event.preventDefault();
      action();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
  return null;
}

function QueuePost({
  item,
  heading,
  timeOf,
  onTime,
  posted: alreadyPosted,
  onPosted,
  showProblems,
  includeByHand,
  composer,
  editState,
}: {
  readonly item: ApprovalItemDto;
  readonly heading: RefObject<HTMLHeadingElement | null>;
  readonly includeByHand: boolean;
  readonly timeOf: (variant: VariantDto) => string;
  readonly onTime: (variant: VariantDto, value: string) => void;
  readonly posted: ReadonlySet<string>;
  readonly onPosted: (variant: VariantDto, value: boolean) => void;
  readonly showProblems: boolean;
  readonly composer: string;
  readonly editState: { readonly returnTo: string };
}) {
  const { post } = item;
  const title = titleOf(post);
  // The import key first: the generator names its files and folders after it, even if the code was changed.
  const code = post.importRef ?? post.postCode;
  const headingId = useId();
  const now = new Date();
  const handled = post.variants.filter((variant) => variant.handledOutside);
  const own = post.variants.filter((variant) => !variant.handledOutside);
  const [captionOf, setCaptionOf] = useState(own[0]?.id ?? '');
  const captions = new Set(own.map((variant) => variant.caption));
  const shown = own.find((variant) => variant.id === captionOf) ?? own[0];
  const posted = handled.filter(
    (variant) => handledOutsideState(variant.publishedAt, now) === 'posted',
  );
  const outsideLater = handled.filter((variant) => !posted.includes(variant));
  const label = (variant: VariantDto) => PLATFORM_RULES[variant.platform].label;
  const leftOut = new Set(accountsToApprove(post, includeByHand).leftOut.map((v) => v.id));

  return (
    <article className="queue-post" aria-labelledby={headingId}>
      <div className="queue-head">
        <h2 id={headingId} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <Link className="button sm" to={composer} state={editState} aria-keyshortcuts="E">
          Edit post
        </Link>
      </div>
      {code !== null && <p className="meta">Code: {code}</p>}
      {!item.canManage && <p className="meta">You cannot approve this post.</p>}

      <QueueMedia post={post} title={title} />

      {shown !== undefined && (
        <div className="queue-caption">
          {captions.size > 1 && (
            <div className="queue-caption-for" role="group" aria-label="Caption for">
              <span className="queue-caption-label" aria-hidden="true">
                Caption for
              </span>
              {own.map((variant) => (
                <button
                  key={variant.id}
                  type="button"
                  className="sm"
                  aria-pressed={variant.id === shown.id}
                  onClick={() => setCaptionOf(variant.id)}
                >
                  {label(variant)}
                </button>
              ))}
            </div>
          )}
          <p className="caption-text">{shown.caption === '' ? 'No caption.' : shown.caption}</p>
        </div>
      )}

      {post.checkNotes !== '' && (
        <details className="approval-notes">
          <summary>Writer's notes</summary>
          <p>{post.checkNotes}</p>
        </details>
      )}
      {post.link !== null && (
        <p className="meta">
          Link:{' '}
          <a href={post.link} target="_blank" rel="noreferrer">
            {post.link}
          </a>
        </p>
      )}

      {own.length === 0 ? (
        <p className="queue-problem">
          No accounts.{' '}
          <Link to={composer} state={editState}>
            Edit post
          </Link>
        </p>
      ) : (
        <ul className="queue-accounts" aria-label={`Accounts, times in ${item.workspaceTimezone}`}>
          {own.map((variant) => (
            <QueueAccount
              key={variant.id}
              item={item}
              variant={variant}
              time={timeOf(variant)}
              onTime={(value) => onTime(variant, value)}
              showProblems={showProblems}
              posted={alreadyPosted.has(variant.id)}
              onPosted={(value) => onPosted(variant, value)}
              leftOut={leftOut.has(variant.id) && !alreadyPosted.has(variant.id)}
              now={now}
              composer={composer}
              editState={editState}
            />
          ))}
        </ul>
      )}
      {posted.length > 0 && (
        <p className="queue-handled">Already posted: {posted.map(label).join(', ')}</p>
      )}
      {outsideLater.length > 0 && (
        <p className="queue-handled">
          Scheduled outside the app: {outsideLater.map(label).join(', ')}
        </p>
      )}
    </article>
  );
}

function QueueAccount({
  item,
  variant,
  time,
  onTime,
  posted,
  onPosted,
  showProblems,
  leftOut,
  now,
  composer,
  editState,
}: {
  readonly item: ApprovalItemDto;
  readonly variant: VariantDto;
  readonly leftOut: boolean;
  readonly time: string;
  readonly onTime: (value: string) => void;
  readonly posted: boolean;
  readonly onPosted: (value: boolean) => void;
  readonly showProblems: boolean;
  readonly now: Date;
  readonly composer: string;
  readonly editState: { readonly returnTo: string };
}) {
  const id = useId();
  const rules = PLATFORM_RULES[variant.platform];
  const name = `${rules.label} ${formatAccountName(variant.platform, variant.handle)}`;
  const editable = variant.status === 'draft' && item.canManage;
  const problems =
    variant.status === 'draft' && !leftOut && !posted
      ? queueProblems(item.post, variant, time, item.workspaceTimezone, now)
      : [];
  const timeProblem = problems.some((problem) => problem.time && !problem.note);
  const who = variant.publishMode === 'automatic' ? 'App' : 'You';
  return (
    <li className={leftOut ? 'queue-account queue-account-left-out' : 'queue-account'}>
      <span className="queue-account-name">{name}</span>
      <span className="who-tag">
        <span className="visually-hidden">Posted by: </span>
        {who}
      </span>
      <label className="queue-when" htmlFor={`${id}-when`}>
        <span>
          When<span className="visually-hidden">, {name}</span>
        </span>
        <input
          id={`${id}-when`}
          type="datetime-local"
          disabled={!editable || leftOut}
          value={time}
          aria-invalid={timeProblem && (showProblems || time === '') ? true : undefined}
          aria-describedby={problems.length > 0 ? `${id}-problems` : undefined}
          onChange={(event) => onTime(event.target.value)}
        />
      </label>
      {editable && variant.publishMode === 'manual' && (
        <label className="check queue-posted">
          <input
            type="checkbox"
            checked={posted}
            onChange={(event) => onPosted(event.target.checked)}
          />
          <span>
            {ALREADY_POSTED_LABEL}
            <span className="visually-hidden">, {name}</span>
          </span>
        </label>
      )}
      {leftOut && <p className="queue-note">Left out: you post this by hand. It stays a draft.</p>}
      {problems.length > 0 && (
        <div className="queue-problems" id={`${id}-problems`}>
          {problems.map((problem) => (
            <p key={problem.text} className={problem.note ? 'queue-note' : 'queue-problem'}>
              {problem.text}
              {!problem.time && (
                <>
                  {' '}
                  <Link to={composer} state={editState}>
                    Edit post
                  </Link>
                </>
              )}
            </p>
          ))}
        </div>
      )}
    </li>
  );
}

/** The post's images (with arrows, swipe and thumbnails) or its video, as it will be posted. */
function QueueMedia({ post, title }: { readonly post: PostDto; readonly title: string }) {
  const [index, setIndex] = useState(0);
  const touchStart = useRef<number | undefined>(undefined);
  if (post.video !== null) {
    return (
      <div className="queue-media">
        <video
          className="queue-video"
          controls
          preload="metadata"
          src={post.video.url}
          {...(post.video.cover === null ? {} : { poster: post.video.cover.url })}
          aria-label={`Video for ${title}`}
        />
        {post.variants.some((variant) => variant.publishMode === 'manual') && (
          <div className="actions">
            <VideoDownloads video={post.video} />
          </div>
        )}
      </div>
    );
  }
  const total = post.media.length;
  const image = post.media[Math.min(index, total - 1)];
  if (image === undefined) return null;
  const go = (to: number) => setIndex((to + total) % total);
  return (
    <div className="queue-media">
      <div
        className="queue-image"
        onTouchStart={(event: TouchEvent) => {
          touchStart.current = event.touches[0]?.clientX;
        }}
        onTouchEnd={(event: TouchEvent) => {
          const start = touchStart.current;
          const end = event.changedTouches[0]?.clientX;
          touchStart.current = undefined;
          if (start === undefined || end === undefined || Math.abs(end - start) < 40) return;
          go(end < start ? index + 1 : index - 1);
        }}
      >
        <img
          src={image.url}
          alt={total > 1 ? `Image ${index + 1} of ${total} for ${title}` : `Image for ${title}`}
          width={image.width}
          height={image.height}
        />
      </div>
      {total > 1 && (
        <>
          <div className="queue-image-nav">
            <button type="button" className="sm" onClick={() => go(index - 1)}>
              <span aria-hidden="true">←</span> Previous image
            </button>
            <span aria-live="polite">
              {index + 1} of {total}
            </span>
            <button type="button" className="sm" onClick={() => go(index + 1)}>
              Next image <span aria-hidden="true">→</span>
            </button>
          </div>
          <ul className="queue-thumbs" aria-label="All images">
            {post.media.map((media, position) => (
              <li key={`${media.id}-${position}`}>
                <button
                  type="button"
                  aria-label={`Show image ${position + 1}`}
                  aria-current={position === index ? 'true' : undefined}
                  onClick={() => setIndex(position)}
                >
                  <img src={media.url} alt="" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
