import { useEffect, useId, useMemo, useState } from 'react';
import { outsidePeriodMessage, periodPosition } from '@sp/contracts';
import type {
  Platform,
  RecommendedTimesDto,
  RecommendedTimesRequest,
  RecommendedTimeSlotDto,
} from '@sp/contracts';
import { formatAccountWithPlatform } from '@sp/contracts';
import { getRecommendedTimes, toApiError } from '../api/client.js';
import { formatInZone } from '../format.js';
import { formatLongDate } from './CampaignPeriod.js';
import { formatSlotLabel } from './PlanReview.js';

export interface RecommendedSlotsAccount {
  readonly accountId: string;
  readonly platform: Platform;
  /** The account's handle or name, as the page shows it. */
  readonly label: string;
  /** The time the account has now, as an ISO instant, or null. */
  readonly currentAt: string | null;
}

interface Props {
  readonly workspaceId: string;
  readonly timeZone: string;
  /** The saved post, when there is one. Its own times do not count against it. */
  readonly postId?: string | undefined;
  /** The campaign's id, or null for none. */
  readonly campaignId: string | null;
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
  /** The calendar date the post's plan falls on, when the page knows it, to flag one outside the period. */
  readonly plannedDay?: string | null | undefined;
  readonly accounts: readonly RecommendedSlotsAccount[];
  /** Puts a time in the page's time field for the account. Nothing else changes a time. */
  readonly onUse?: ((accountId: string, atIso: string, appliesToAll: boolean) => void) | undefined;
  readonly canManage: boolean;
  /** The level of the heading, so it fits under the page's own headings. */
  readonly headingLevel?: 2 | 3 | 4 | 5;
  readonly debounceMs?: number;
}

type Load =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: RecommendedTimesDto };

/** The answer to one request, with the text of the request it answers. */
type Answer =
  | { readonly key: string; readonly message: string }
  | { readonly key: string; readonly data: RecommendedTimesDto };

/**
 * The recommended times for the accounts of one post. It asks when the campaign, the plan or the
 * accounts change, and it only offers: a time already in a field is never replaced unless a
 * button here is pressed.
 */
export function RecommendedSlots({
  workspaceId,
  timeZone,
  postId,
  campaignId,
  plannedWeek,
  plannedWeekday,
  plannedDate,
  plannedDay = null,
  accounts,
  onUse,
  canManage,
  headingLevel = 3,
  debounceMs = 300,
}: Props) {
  const id = useId();
  const [answer, setAnswer] = useState<Answer | undefined>(undefined);
  const hasPlan = plannedDate !== null || (plannedWeek !== null && plannedWeekday !== null);
  const wanted = (campaignId !== null || hasPlan) && accounts.length > 0;
  const accountIds = accounts
    .map((account) => account.accountId)
    .sort()
    .join(',');

  const body = useMemo<RecommendedTimesRequest | null>(() => {
    if (!wanted) return null;
    return {
      ...(postId === undefined ? {} : { postId }),
      campaignId,
      plannedWeek,
      plannedWeekday,
      plannedDate,
      socialAccountIds: accountIds.split(','),
    };
  }, [wanted, postId, campaignId, plannedWeek, plannedWeekday, plannedDate, accountIds]);
  const bodyKey = JSON.stringify(body);

  useEffect(() => {
    if (body === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getRecommendedTimes(workspaceId, body, controller.signal).then(
        (data) => {
          if (!controller.signal.aborted) setAnswer({ key: bodyKey, data });
        },
        (error: unknown) => {
          if (!controller.signal.aborted) {
            setAnswer({ key: bodyKey, message: toApiError(error).message });
          }
        },
      );
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // The body is rebuilt on every render; its text says whether it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyKey, workspaceId, debounceMs]);

  // An answer to an earlier request is not shown for a later one.
  const load: Load =
    body === null
      ? { status: 'idle' }
      : answer?.key !== bodyKey
        ? { status: 'loading' }
        : 'data' in answer
          ? { status: 'ready', data: answer.data }
          : { status: 'error', message: answer.message };

  if (!wanted) return null;
  const Heading = `h${headingLevel}` as const;

  const plannedOutside =
    load.status === 'ready' &&
    plannedDay !== null &&
    load.data.period !== null &&
    outsidePeriodMessage(plannedDay, load.data.period) !== null;

  return (
    <section className="recommended-slots" aria-labelledby={`${id}-heading`}>
      <Heading id={`${id}-heading`}>Recommended times</Heading>
      {load.status === 'loading' && <p role="status">Loading recommended times.</p>}
      {load.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {load.message}
        </p>
      )}
      {load.status === 'ready' && (
        <>
          {plannedDay !== null &&
            load.data.period !== null &&
            outsidePeriodMessage(plannedDay, load.data.period) !== null && (
              <p className="plan-problem">
                Problem: {outsidePeriodMessage(plannedDay, load.data.period)}
              </p>
            )}
          <ul className="plain-list recommended-list">
            {accounts.map((account) => (
              <AccountSlots
                key={account.accountId}
                account={account}
                result={load.data.accounts.find(
                  (item) => item.socialAccountId === account.accountId,
                )}
                period={load.data.period}
                plannedOutside={plannedOutside}
                timeZone={timeZone}
                canUse={canManage && onUse !== undefined}
                onUse={(at) =>
                  onUse?.(
                    account.accountId,
                    at,
                    // The time suits every account when each of them was offered it.
                    accounts.every((other) =>
                      load.data.accounts
                        .find((item) => item.socialAccountId === other.accountId)
                        ?.slots.some(
                          (slot) => new Date(slot.at).getTime() === new Date(at).getTime(),
                        ),
                    ),
                  )
                }
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function AccountSlots({
  account,
  result,
  period,
  plannedOutside,
  timeZone,
  canUse,
  onUse,
}: {
  readonly account: RecommendedSlotsAccount;
  readonly result: RecommendedTimesDto['accounts'][number] | undefined;
  readonly period: RecommendedTimesDto['period'];
  /** The post's planned day is outside the period, so the times offered are inside it. */
  readonly plannedOutside: boolean;
  readonly timeZone: string;
  readonly canUse: boolean;
  readonly onUse: (atIso: string) => void;
}) {
  const id = useId();
  const nameId = `${id}-name`;
  const [first, ...others] = result?.slots ?? [];
  const alternatives = others.slice(0, 2);
  const outside =
    period !== null &&
    account.currentAt !== null &&
    periodPosition(account.currentAt, period.startDate, period.endDate, timeZone) !== 'inside';
  const already =
    first !== undefined &&
    account.currentAt !== null &&
    new Date(account.currentAt).getTime() === new Date(first.at).getTime();

  return (
    <li className="recommended-account">
      <p className="item-name" id={nameId}>
        {formatAccountWithPlatform(account.platform, account.label)}
      </p>
      {outside && period !== null && account.currentAt !== null && (
        <p className="plan-problem">
          Problem: this account&apos;s time, {formatInZone(account.currentAt, timeZone)}, is outside
          the campaign period ({formatLongDate(period.startDate)} to{' '}
          {formatLongDate(period.endDate)}
          ). It was not moved.
        </p>
      )}
      {result === undefined ? null : first === undefined ? (
        <p>{result.noFit ?? 'No recommended time fits.'}</p>
      ) : (
        <>
          <p>
            {plannedOutside ? 'Recommended, inside the campaign period' : 'Recommended'}:{' '}
            {formatSlotLabel(first.at, timeZone)}
          </p>
          <p className="meta">{first.reason}</p>
          {first.warnings.map((warning) => (
            <p key={warning} className="plan-problem">
              Problem: {warning}
            </p>
          ))}
          {already ? (
            <p>This account already has the recommended time.</p>
          ) : (
            canUse && <UseButton label="Use this time" nameId={nameId} slot={first} onUse={onUse} />
          )}
          {plannedOutside && (
            <p className="meta">
              The post&apos;s planned week and weekday stay as they are. Change them in Details if
              the post should move for every account.
            </p>
          )}
          {alternatives.length > 0 && (
            <div className="plan-others">
              <p className="meta">Other times: </p>
              <ul className="plain-list">
                {alternatives.map((slot) => (
                  <li key={slot.at}>
                    {canUse ? (
                      <UseButton
                        label={`Use ${formatSlotLabel(slot.at, timeZone)}`}
                        nameId={nameId}
                        slot={slot}
                        onUse={onUse}
                        describeWithReason
                      />
                    ) : (
                      <span>{formatSlotLabel(slot.at, timeZone)}</span>
                    )}
                    {!canUse && <span className="meta">: {slot.reason}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </li>
  );
}

function UseButton({
  label,
  nameId,
  slot,
  onUse,
  describeWithReason = false,
}: {
  readonly label: string;
  readonly nameId: string;
  readonly slot: RecommendedTimeSlotDto;
  readonly onUse: (atIso: string) => void;
  readonly describeWithReason?: boolean;
}) {
  const reasonId = useId();
  return (
    <>
      <button
        type="button"
        aria-describedby={describeWithReason ? `${reasonId} ${nameId}` : nameId}
        onClick={() => onUse(slot.at)}
      >
        {label}
      </button>
      {describeWithReason && (
        <span className="visually-hidden" id={reasonId}>
          {slot.reason}
        </span>
      )}
    </>
  );
}
