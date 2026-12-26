import { useCallback, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  PLATFORM_RULES,
  TIKTOK_SCHEDULE_WINDOW_DAYS,
  formatDay as formatDayWithYear,
  POST_FORMAT_LABELS,
  describePlannedSlot,
  formatAccountWithPlatform,
  plannedSlotOf,
  utcToZonedInput,
} from '@sp/contracts';
import type { ApprovalFilter, ApprovalItemDto, VariantDto } from '@sp/contracts';
import {
  approveMany,
  approvePost,
  listApprovals,
  rejectPost,
  reopenPost,
  toApiError,
} from '../api/client.js';
import {
  ALREADY_POSTED_LABEL,
  accountProblems,
  groupByVenture,
  groupByWeekAndDay,
  readTime,
} from '../approvals.js';
import type { AccountChoice, VentureGroup, WeekGroup } from '../approvals.js';
import { useApprovalSort } from '../approvalSort.js';
import { ApprovalChip } from '../components/ApprovalChip.js';
import { ApprovalSortSelect } from '../components/ApprovalSortSelect.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { TextAreaField, TextField } from '../components/fields.js';
import { useReadyCount } from '../attention.js';
import { RecommendedSlots } from '../components/RecommendedSlots.js';
import { VentureNote } from '../components/VentureNote.js';
import { VideoDownloads } from '../components/VideoDownloads.js';
import { VideoCover, videoMarkerText } from '../components/VideoMarker.js';
import { UNTITLED_POST, formatDay, formatInZone, handledOutsideLabel } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { joinNames } from '../publishing.js';
import { slotAccountsOf } from '../recommendedSlotsInput.js';
import { useVenture } from '../venture.js';
import { ApprovalQueue } from './ApprovalQueue.js';
import { DeletionRequests } from './DeletionRequests.js';

const NUMBER = new Intl.NumberFormat('en-GB');

type Choices = Readonly<Record<string, AccountChoice>>;

/** Messages kept on a card after something was tried on it. */
interface CardNotice {
  readonly kind: 'error' | 'done';
  readonly lead?: string;
  readonly messages: readonly string[];
  /** The refusal was about times in the past, which "next free slot" can fix. */
  readonly offerNextSlot?: boolean;
}

/**
 * The "Needs approval" page. By default one post at a time (`ApprovalQueue`); `?view=list` shows
 * every post by week and day, with "Approve all in this week", or by venture, and `?state=rejected` the rejected
 * posts. Deletions the generator asked for are listed first, when there are any.
 */
export function NeedsApprovalPage() {
  const [searchParams] = useSearchParams();
  const { deletionCount } = useReadyCount();
  // Once shown it stays, so what was done can still be read when the last request is decided.
  const [showDeletions, setShowDeletions] = useState(false);
  if (deletionCount > 0 && !showDeletions) setShowDeletions(true);
  const filter: ApprovalFilter =
    searchParams.get('state') === 'rejected' ? 'rejected' : 'awaiting_approval';
  const list = filter === 'rejected' || searchParams.get('view') === 'list';
  useDocumentTitle(filter === 'rejected' ? 'Rejected posts' : 'Needs approval');
  if (!list) {
    return (
      <>
        <h1 className="visually-hidden">Needs approval</h1>
        {showDeletions && <DeletionRequests />}
        <ApprovalQueue />
      </>
    );
  }
  // Starts again from clean choices when the filter changes.
  return (
    <>
      <h1>Needs approval</h1>
      <VentureNote />
      <div className="calendar-views" role="group" aria-label="Show">
        <Link to={{ search: '' }}>One at a time</Link>
        <Link
          to={{ search: '?view=list' }}
          aria-current={filter === 'awaiting_approval' ? 'true' : undefined}
        >
          Waiting
        </Link>
        <Link
          to={{ search: '?state=rejected' }}
          aria-current={filter === 'rejected' ? 'true' : undefined}
        >
          Rejected
        </Link>
      </div>
      {showDeletions && <DeletionRequests />}
      <ApprovalList key={filter} filter={filter} />
    </>
  );
}

function ApprovalList({ filter }: { readonly filter: ApprovalFilter }) {
  const { refresh } = useReadyCount();
  const { venture } = useVenture();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listApprovals(filter, signal), [filter]),
  );
  const [sort, setSort] = useApprovalSort();
  const [choices, setChoices] = useState<Choices>({});
  const [notices, setNotices] = useState<Readonly<Record<string, CardNotice>>>({});
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [report, setReport] = useState<readonly string[] | undefined>(undefined);

  const removePost = (postId: string): void => {
    update((data) => ({ items: data.items.filter((item) => item.post.id !== postId) }));
    refresh();
  };
  const setNotice = (postId: string, notice: CardNotice | undefined): void =>
    setNotices((current) => {
      const rest = Object.fromEntries(Object.entries(current).filter(([key]) => key !== postId));
      return notice === undefined ? rest : { ...rest, [postId]: notice };
    });
  const choiceOf = (item: ApprovalItemDto, variant: VariantDto): AccountChoice =>
    choices[variant.id] ?? {
      ticked: true,
      time:
        variant.plannedAt === null
          ? ''
          : utcToZonedInput(variant.plannedAt, item.workspaceTimezone),
    };
  const change = (variantId: string, current: AccountChoice, patch: Partial<AccountChoice>) =>
    setChoices((existing) => ({ ...existing, [variantId]: { ...current, ...patch } }));

  if (state.status === 'loading') return <p role="status">Loading posts.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  // The list covers every venture. Only the chosen venture's posts are shown.
  const items =
    venture === undefined
      ? state.data.items
      : state.data.items.filter((item) => item.post.workspaceId === venture.id);
  const where = venture === undefined ? '' : ` in ${venture.name}`;
  const done = report !== undefined && (
    <section className="panel" role="status" aria-label="What was done">
      <h2>Done</h2>
      <ul>
        {report.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
  if (items.length === 0) {
    return (
      <>
        {done}
        <p className="empty">
          {filter === 'rejected'
            ? `No post is rejected${where}.`
            : `Nothing waiting for approval${where}.`}
        </p>
      </>
    );
  }
  const cardProps: CardProps = {
    filter,
    choiceOf,
    change,
    notices,
    setNotice,
    busy,
    setBusy,
    onRemove: removePost,
    onReport: (lines) => setReport((current) => [...(current ?? []), ...lines]),
    update,
    refresh,
  };

  return (
    <>
      {done}
      <ApprovalSortSelect value={sort} onChange={setSort} />
      {sort === 'venture'
        ? groupByVenture(items).map((group) => (
            <VentureSection key={group.id} group={group} {...cardProps} />
          ))
        : groupByWeekAndDay(items).map((week) => (
            <WeekSection key={week.monday ?? 'unplanned'} week={week} {...cardProps} />
          ))}
    </>
  );
}

interface CardProps {
  readonly filter: ApprovalFilter;
  readonly choiceOf: (item: ApprovalItemDto, variant: VariantDto) => AccountChoice;
  readonly change: (
    variantId: string,
    current: AccountChoice,
    patch: Partial<AccountChoice>,
  ) => void;
  readonly notices: Readonly<Record<string, CardNotice>>;
  readonly setNotice: (postId: string, notice: CardNotice | undefined) => void;
  readonly busy: string | undefined;
  readonly setBusy: (value: string | undefined) => void;
  readonly onRemove: (postId: string) => void;
  /** Adds lines to what the page says was done. */
  readonly onReport: (lines: readonly string[]) => void;
  readonly update: (
    change: (previous: { readonly items: readonly ApprovalItemDto[] }) => {
      readonly items: readonly ApprovalItemDto[];
    },
  ) => void;
  readonly refresh: () => void;
}

interface SectionProps extends CardProps {
  readonly week: WeekGroup;
}

function weekHeading(week: WeekGroup): string {
  if (week.monday === null) return 'Not planned to a day';
  const from = `from ${formatDay(week.monday)}`;
  return week.planWeek === null ? `Week ${from}` : `Week ${week.planWeek}, ${from}`;
}

function WeekSection(props: SectionProps) {
  const { week, filter } = props;
  const headingId = useId();
  return (
    <section className="approval-week" aria-labelledby={headingId}>
      <h2 id={headingId}>{weekHeading(week)}</h2>
      {filter === 'awaiting_approval' && week.items.some((item) => item.canManage) && (
        <ApproveWeek {...props} />
      )}
      {week.days.map((day) => (
        <div className="approval-day" key={day.date ?? 'none'}>
          <h3>{day.date === null ? 'No planned day' : formatDay(day.date)}</h3>
          {day.items.map((item) => (
            <PostCard key={item.post.id} item={item} {...props} />
          ))}
        </div>
      ))}
    </section>
  );
}

/** One venture's posts in date order, with no week or day headings. */
function VentureSection({
  group,
  ...props
}: CardProps & {
  readonly group: VentureGroup;
}) {
  const headingId = useId();
  return (
    <section className="approval-week" aria-labelledby={headingId}>
      <h2 id={headingId}>{group.name}</h2>
      {group.items.map((item) => (
        <PostCard key={item.post.id} item={item} heading="h3" {...props} />
      ))}
    </section>
  );
}

/** What approving a post would do, from what the page can see. The server decides again. */
function plan(
  item: ApprovalItemDto,
  choiceOf: SectionProps['choiceOf'],
  now: Date,
): {
  /** Every account that approving acts on: those to schedule and those already posted. */
  readonly ticked: readonly VariantDto[];
  /** The ticked accounts to schedule. */
  readonly schedule: readonly VariantDto[];
  /** The ticked accounts to mark as posted. */
  readonly posted: readonly VariantDto[];
  readonly blocked: readonly { readonly variant: VariantDto; readonly problems: string[] }[];
} {
  const isPosted = (variant: VariantDto) => choiceOf(item, variant).posted === true;
  const ticked = item.post.variants.filter(
    (variant) =>
      variant.status === 'draft' && (choiceOf(item, variant).ticked || isPosted(variant)),
  );
  const posted = ticked.filter(isPosted);
  const schedule = ticked.filter((variant) => !isPosted(variant));
  const blocked = schedule
    .map((variant) => ({
      variant,
      problems: accountProblems(
        item.post,
        variant,
        choiceOf(item, variant).time,
        item.workspaceTimezone,
        now,
      ),
    }))
    .filter((entry) => entry.problems.length > 0);
  return { ticked, schedule, posted, blocked };
}

/** The part of the request that marks accounts as posted, when there are any. */
const postedBody = (posted: readonly VariantDto[]) =>
  posted.length === 0 ? {} : { postedVariantIds: posted.map((variant) => variant.id) };

/** Request times for the accounts whose field differs from the planned time. */
function typedTimes(
  item: ApprovalItemDto,
  variants: readonly VariantDto[],
  choiceOf: SectionProps['choiceOf'],
): Record<string, string> {
  const times: Record<string, string> = {};
  for (const variant of variants) {
    const input = choiceOf(item, variant).time;
    const planned =
      variant.plannedAt === null ? '' : utcToZonedInput(variant.plannedAt, item.workspaceTimezone);
    if (input === planned) continue;
    const read = readTime(input, item.workspaceTimezone);
    if ('at' in read) times[variant.id] = read.at.toISOString();
  }
  return times;
}

function ApproveWeek({
  week,
  choiceOf,
  setNotice,
  busy,
  setBusy,
  onReport,
  update,
  refresh,
}: SectionProps) {
  const [confirming, setConfirming] = useState(false);
  const [nextSlot, setNextSlot] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const checkId = useId();
  const manageable = week.items.filter((item) => item.canManage);
  const now = new Date();
  const plans = manageable.map((item) => ({ item, ...plan(item, choiceOf, now) }));
  const withProblems = plans.filter(
    (entry) => entry.blocked.length > 0 || entry.ticked.length === 0,
  );
  const pastOnly = (entry: (typeof plans)[number]) =>
    entry.blocked.every((blocked) =>
      blocked.problems.every((text) => text === 'This time has passed.'),
    );
  const willGo = nextSlot
    ? plans.filter(
        (entry) =>
          entry.ticked.length > 0 &&
          entry.blocked.every((b) => b.problems.every((text) => text === 'This time has passed.')),
      )
    : plans.filter((entry) => entry.ticked.length > 0 && entry.blocked.length === 0);
  const skipped = plans.length - willGo.length;

  async function run(): Promise<void> {
    setBusy('week');
    setProblem(undefined);
    try {
      const response = await approveMany({
        posts: plans
          .filter((entry) => entry.ticked.length > 0)
          .map((entry) => ({
            postId: entry.item.post.id,
            variantIds: entry.schedule.map((variant) => variant.id),
            ...postedBody(entry.posted),
            ...(nextSlot ? { useNextFreeSlot: true } : {}),
            times: typedTimes(entry.item, entry.ticked, choiceOf),
          })),
      });
      const lines: string[] = [];
      const approvedIds = new Set(
        response.results.filter((result) => result.outcome === 'approved').map((r) => r.postId),
      );
      const accountsDone = response.results.reduce(
        (sum, result) => sum + result.scheduledAccounts,
        0,
      );
      const markedPosted = plans
        .filter((entry) => approvedIds.has(entry.item.post.id))
        .reduce((sum, entry) => sum + entry.posted.length, 0);
      const tiktokWaiting = response.results.reduce(
        (sum, result) => sum + result.waitingForTiktok,
        0,
      );
      lines.push(
        `${approvedIds.size} ${approvedIds.size === 1 ? 'post' : 'posts'} approved, ${accountsDone} ${accountsDone === 1 ? 'account' : 'accounts'} scheduled${
          markedPosted > 0 ? `, ${markedPosted} marked as posted` : ''
        }.${
          tiktokWaiting > 0
            ? ` ${tiktokWaiting} TikTok ${tiktokWaiting === 1 ? 'account is' : 'accounts are'} more than ${TIKTOK_SCHEDULE_WINDOW_DAYS} days away and will be scheduled automatically once they are inside that window.`
            : ''
        }`,
      );
      for (const result of response.results) {
        if (result.outcome !== 'refused') continue;
        const found = plans.find((entry) => entry.item.post.id === result.postId);
        const name = found === undefined ? 'A post' : found.item.post.title || UNTITLED_POST;
        lines.push(`${name} was not approved: ${result.reasons.join(' ')}`);
        setNotice(result.postId, {
          kind: 'error',
          lead: 'This post was not approved:',
          messages: result.reasons,
        });
      }
      for (const entry of plans) {
        if (entry.ticked.length === 0) {
          lines.push(
            `${entry.item.post.title || UNTITLED_POST} was not approved: no account is ticked.`,
          );
        }
      }
      update((data) => ({
        items: data.items.filter((entry) => !approvedIds.has(entry.post.id)),
      }));
      refresh();
      onReport(lines);
      setConfirming(false);
    } catch (error) {
      setProblem(toApiError(error).message);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="bulk-bar">
      {confirming ? (
        <ConfirmAction
          groupLabel="Confirm approving this week"
          question={`Approve ${willGo.length} of ${plans.length} ${plans.length === 1 ? 'post' : 'posts'} in this week?`}
          confirmLabel={`Approve ${willGo.length} ${willGo.length === 1 ? 'post' : 'posts'}`}
          confirmDisabled={willGo.length === 0}
          pending={busy === 'week'}
          cancelRef={cancel}
          onConfirm={() => void run()}
          onCancel={() => {
            setConfirming(false);
            button.current?.focus();
          }}
        >
          <ul>
            <li>
              Posts: {willGo.length} to approve, {skipped} left alone.
            </li>
            <li>
              Accounts to schedule: {willGo.reduce((sum, entry) => sum + entry.schedule.length, 0)}.
            </li>
            {willGo.some((entry) => entry.posted.length > 0) && (
              <li>
                Accounts to mark as posted:{' '}
                {willGo.reduce((sum, entry) => sum + entry.posted.length, 0)}.
              </li>
            )}
          </ul>
          {withProblems.length > 0 && (
            <>
              <p>Cannot be approved yet:</p>
              <ul>
                {withProblems.map((entry) => (
                  <li key={entry.item.post.id}>
                    {entry.item.post.title || UNTITLED_POST}:{' '}
                    {entry.ticked.length === 0
                      ? 'no account is ticked.'
                      : joinNames(
                          entry.blocked.flatMap((blocked) =>
                            blocked.problems.map(
                              (text) =>
                                `${formatAccountWithPlatform(blocked.variant.platform, blocked.variant.handle)}: ${text.replace(/\.$/, '')}`,
                            ),
                          ),
                        ) + '.'}
                    {pastOnly(entry) &&
                      entry.ticked.length > 0 &&
                      !nextSlot &&
                      ' Tick "Move to the next free slot" to include it.'}
                  </li>
                ))}
              </ul>
            </>
          )}
          <label className="check" htmlFor={checkId}>
            <input
              id={checkId}
              type="checkbox"
              checked={nextSlot}
              onChange={(event) => setNextSlot(event.target.checked)}
            />
            <span>Move times that have passed to the next free slot</span>
          </label>
        </ConfirmAction>
      ) : (
        <button
          type="button"
          ref={button}
          disabled={busy !== undefined}
          onClick={() => {
            setConfirming(true);
          }}
        >
          Approve all in this week
        </button>
      )}
      {problem !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
    </div>
  );
}

function PostCard({
  item,
  heading: Heading = 'h4',
  filter,
  choiceOf,
  change,
  notices,
  setNotice,
  busy,
  setBusy,
  onRemove,
  onReport,
  refresh,
}: CardProps & {
  readonly item: ApprovalItemDto;
  /** One level below the heading the card is under. */
  readonly heading?: 'h3' | 'h4';
}) {
  const { post } = item;
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const rejectCancel = useRef<HTMLButtonElement | null>(null);
  const notice = notices[post.id];
  const now = new Date();
  const decided = plan(item, choiceOf, now);
  const title = post.title === '' ? UNTITLED_POST : post.title;
  const headingId = useId();
  const slot = plannedSlotOf(post);
  const pending = busy === post.id;
  const composer = `/posts/${encodeURIComponent(post.id)}`;

  async function run(
    send: () => Promise<{ readonly done: string } | undefined>,
    failureLead: string,
  ): Promise<void> {
    setBusy(post.id);
    setNotice(post.id, undefined);
    try {
      const outcome = await send();
      if (outcome !== undefined) {
        onReport([`${title}: ${outcome.done}`]);
        onRemove(post.id);
      }
    } catch (error) {
      const failure = toApiError(error);
      const reasons =
        failure.fields.length > 0
          ? failure.fields.map((field) => field.message)
          : [failure.message];
      setNotice(post.id, {
        kind: 'error',
        lead: failureLead,
        messages: reasons,
        offerNextSlot:
          failure.code === 'cannot_schedule' &&
          reasons.some((text) => text.includes('in the past')),
      });
    } finally {
      setBusy(undefined);
    }
  }

  function approve(useNextFreeSlot: boolean): Promise<void> {
    return run(async () => {
      const variantIds = decided.schedule.map((variant) => variant.id);
      const response = await approvePost(post.id, {
        variantIds,
        ...postedBody(decided.posted),
        times: typedTimes(item, decided.ticked, choiceOf),
        ...(useNextFreeSlot ? { useNextFreeSlot: true } : {}),
      });
      return {
        done: `Approved. ${response.scheduledAccounts} ${response.scheduledAccounts === 1 ? 'account is' : 'accounts are'} scheduled${
          decided.posted.length > 0 ? `, ${decided.posted.length} marked as posted` : ''
        }${
          response.draftAccounts > 0
            ? `, ${response.draftAccounts} left as ${response.draftAccounts === 1 ? 'a draft' : 'drafts'}`
            : ''
        }.${
          response.waitingForTiktok.length > 0
            ? ` ${response.waitingForTiktok.length === 1 ? 'A TikTok account is' : `${response.waitingForTiktok.length} TikTok accounts are`} more than ${TIKTOK_SCHEDULE_WINDOW_DAYS} days away, so ${response.waitingForTiktok.length === 1 ? 'it is' : 'they are'} approved and will be scheduled automatically from ${formatDayWithYear(response.waitingForTiktok.map((w) => w.canScheduleFrom).sort()[0] ?? '', true)}.`
            : ''
        }`,
      };
    }, 'This post cannot be approved yet:');
  }

  return (
    <article className="approval-card" aria-labelledby={headingId}>
      <div className="approval-card-head">
        {post.media[0] !== undefined && <img src={post.media[0].url} alt={`Image for ${title}`} />}
        {post.video !== null && (
          <VideoCover video={post.video} title={title} className="approval-cover" />
        )}
        <div>
          <Heading id={headingId}>
            <Link to={composer}>{title}</Link>
          </Heading>
          <p className="meta">
            {item.workspaceName} · Brand: {post.brandName}
            {post.campaignName !== null && <> · Campaign: {post.campaignName}</>}
          </p>
          <p className="meta">
            {post.postCode !== null && <>Code: {post.postCode} · </>}
            Format: {POST_FORMAT_LABELS[post.effectiveFormat]}
            {post.media.length >= 2 && <> · {post.media.length} images</>}
            {post.video !== null && (
              <>
                {' · '}
                <span className="video-marker">{videoMarkerText(post.video)}</span>
              </>
            )}
            {post.pillar !== '' && <> · Pillar: {post.pillar}</>}
            {slot !== null && <> · Planned: {describePlannedSlot(slot)}</>}
          </p>
          {post.link !== null && (
            <p className="meta">
              Link:{' '}
              <a href={post.link} target="_blank" rel="noreferrer">
                {post.link}
              </a>
            </p>
          )}
          {filter === 'rejected' && (
            <p className="post-approval">
              <ApprovalChip state="rejected" />{' '}
              {post.approvalDecidedByName !== null && `by ${post.approvalDecidedByName}`}
              {post.approvalDecidedAt !== null &&
                ` on ${formatInZone(post.approvalDecidedAt, item.workspaceTimezone)}`}
            </p>
          )}
        </div>
      </div>

      {filter === 'rejected' && post.approvalNote !== null && (
        <p>Reason given: {post.approvalNote}</p>
      )}
      {post.checkNotes !== '' && (
        <details className="approval-notes">
          <summary>Writer's notes</summary>
          <p>{post.checkNotes}</p>
        </details>
      )}

      {post.video !== null && post.variants.some((variant) => variant.publishMode === 'manual') && (
        <div className="actions">
          <VideoDownloads video={post.video} />
        </div>
      )}

      {post.variants.length === 0 ? (
        <p>No accounts. Edit the post to add one.</p>
      ) : (
        post.variants.map((variant) => (
          <AccountRow
            key={variant.id}
            item={item}
            variant={variant}
            choice={choiceOf(item, variant)}
            filter={filter}
            disabled={pending || !item.canManage}
            now={now}
            onChange={(patch) => change(variant.id, choiceOf(item, variant), patch)}
          />
        ))
      )}

      {filter === 'awaiting_approval' && (
        <RecommendedSlots
          workspaceId={post.workspaceId}
          timeZone={item.workspaceTimezone}
          postId={post.id}
          campaignId={post.campaignId}
          plannedWeek={post.plannedWeek}
          plannedWeekday={post.plannedWeekday}
          plannedDate={post.plannedDate}
          plannedDay={post.plannedOn}
          headingLevel={5}
          accounts={slotAccountsOf(
            post.variants
              .filter((variant) => variant.status === 'draft')
              .map((variant) => ({
                accountId: variant.socialAccountId,
                platform: variant.platform,
                handle: variant.handle,
                schedule: choiceOf(item, variant).time,
              })),
            item.workspaceTimezone,
          )}
          canManage={item.canManage}
          onUse={(accountId, at) => {
            const variant = post.variants.find(
              (candidate) => candidate.socialAccountId === accountId,
            );
            if (variant === undefined) return;
            change(variant.id, choiceOf(item, variant), {
              time: utcToZonedInput(at, item.workspaceTimezone),
            });
          }}
        />
      )}

      {notice !== undefined && (
        <div
          className={notice.kind === 'error' ? 'field-error' : undefined}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.lead !== undefined && (
            <p>
              <span className="error-prefix">Error: </span>
              {notice.lead}
            </p>
          )}
          <ul className="approval-problems">
            {notice.messages.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
          {notice.offerNextSlot === true && (
            <p>
              Choose new times above, or{' '}
              <button type="button" disabled={pending} onClick={() => void approve(true)}>
                Move to the next free slot and approve
              </button>
            </p>
          )}
        </div>
      )}

      {!item.canManage ? (
        <p className="meta">You cannot approve this post.</p>
      ) : rejecting ? (
        <ConfirmAction
          groupLabel={`Confirm rejecting ${title}`}
          question="Reject this post?"
          confirmLabel="Reject post"
          pending={pending}
          cancelRef={rejectCancel}
          onConfirm={() =>
            void run(async () => {
              await rejectPost(post.id, reason.trim() === '' ? {} : { reason });
              return { done: 'Rejected.' };
            }, 'This post could not be rejected:').then(() => setRejecting(false))
          }
          onCancel={() => setRejecting(false)}
        >
          <TextAreaField label="Reason (optional)" rows={2} value={reason} onChange={setReason} />
        </ConfirmAction>
      ) : (
        <div className="approval-actions">
          {filter === 'awaiting_approval' ? (
            <>
              <button
                type="button"
                className="secondary"
                disabled={pending || decided.ticked.length === 0}
                onClick={() => void approve(false)}
              >
                Approve
              </button>
              <Link className="button" to={composer}>
                Edit
              </Link>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setRejecting(true);
                  queueMicrotask(() => rejectCancel.current?.focus());
                }}
              >
                Reject
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    await reopenPost(post.id);
                    refresh();
                    return { done: 'Reopened.' };
                  }, 'This post could not be reopened:')
                }
              >
                Reopen for approval
              </button>
              <Link className="button" to={composer}>
                Edit
              </Link>
            </>
          )}
        </div>
      )}
    </article>
  );
}

function AccountRow({
  item,
  variant,
  choice,
  filter,
  disabled,
  now,
  onChange,
}: {
  readonly item: ApprovalItemDto;
  readonly variant: VariantDto;
  readonly choice: AccountChoice;
  readonly filter: ApprovalFilter;
  readonly disabled: boolean;
  readonly now: Date;
  readonly onChange: (patch: Partial<AccountChoice>) => void;
}) {
  const { post } = item;
  const id = useId();
  const rules = PLATFORM_RULES[variant.platform];
  const length = [...variant.caption].length;
  const problems = accountProblems(post, variant, choice.time, item.workspaceTimezone, now);
  const name = formatAccountWithPlatform(variant.platform, variant.handle);
  const waiting = filter === 'awaiting_approval' && variant.status === 'draft';
  const time = readTime(choice.time, item.workspaceTimezone);
  const posted = choice.posted === true;
  return (
    <div className="approval-account">
      <div className="approval-account-head">
        {waiting ? (
          <label className="check" htmlFor={`${id}-tick`}>
            <input
              id={`${id}-tick`}
              type="checkbox"
              checked={choice.ticked || posted}
              disabled={disabled || posted}
              onChange={(event) => onChange({ ticked: event.target.checked })}
            />
            <span>
              {name}
              <span className="visually-hidden">: schedule this account</span>
            </span>
          </label>
        ) : (
          <strong>{name}</strong>
        )}
        <span className="who-tag">
          <span className="visually-hidden">Posted by: </span>
          {variant.handledOutside
            ? handledOutsideLabel(variant.publishedAt)
            : variant.publishMode === 'manual'
              ? 'You'
              : 'App'}
        </span>
      </div>
      <p className="caption-text">{variant.caption === '' ? 'No caption.' : variant.caption}</p>
      <p className={length > rules.captionMaxLength ? 'field-error' : 'meta'}>
        {NUMBER.format(length)} of {NUMBER.format(rules.captionMaxLength)} characters
        {length > rules.captionMaxLength ? ' (over the limit)' : ''}
      </p>
      {waiting && variant.publishMode === 'manual' && (
        <label className="check queue-posted">
          <input
            type="checkbox"
            checked={posted}
            disabled={disabled}
            onChange={(event) => onChange({ posted: event.target.checked })}
          />
          <span>
            {ALREADY_POSTED_LABEL}
            <span className="visually-hidden">, {name}</span>
          </span>
        </label>
      )}
      {waiting ? (
        <TextField
          label={`Time (${item.workspaceTimezone})`}
          {...('at' in time
            ? {
                hint: `Planned: ${formatInZone(time.at.toISOString(), item.workspaceTimezone)}${
                  variant.plannedAtSource === 'calculated' ? ', from the schedule settings' : ''
                }`,
              }
            : {})}
          type="datetime-local"
          value={choice.time}
          onChange={(value) => onChange({ time: value })}
        />
      ) : variant.handledOutside ? null : (
        <p className="meta">
          {variant.plannedAt === null
            ? 'No time planned.'
            : `Planned: ${formatInZone(variant.plannedAt, item.workspaceTimezone)}`}
        </p>
      )}
      {waiting && choice.ticked && !posted && problems.length > 0 && (
        <div className="field-error">
          <ul className="approval-problems">
            {problems.map((problem) => (
              <li key={problem}>
                <span className="error-prefix">Problem: </span>
                {problem}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!waiting && !variant.handledOutside && filter === 'rejected' && problems.length > 0 && (
        <ul className="approval-problems">
          {problems
            .filter((text) => text !== 'This time has passed.')
            .map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
        </ul>
      )}
    </div>
  );
}
