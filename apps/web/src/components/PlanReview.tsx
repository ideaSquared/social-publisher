import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  InvalidLocalTimeError,
  utcToZonedDate,
  utcToZonedInput,
  zonedInputToUtc,
} from '@sp/contracts';
import type { CampaignPhase, PlanDto, PlanRowDto } from '@sp/contracts';
import { applyPlan, toApiError } from '../api/client.js';
import { formatDay, formatInZone } from '../format.js';

const PHASE_LABELS: Readonly<Record<CampaignPhase, string>> = {
  teaser: 'teaser',
  launch: 'launch',
  sustain: 'sustain',
  last_call: 'last call',
};

const ON_ACCEPT_TEXT: Readonly<Record<PlanRowDto['onAccept'], string>> = {
  set_planned_time: 'Sets the planned time',
  schedule: 'Schedules this account',
};

const accounts = (count: number): string => `${count} ${count === 1 ? 'account' : 'accounts'}`;

/** "Tue 15 Dec 2026 12:00": a time as a button label, in the workspace time zone. */
export function formatSlotLabel(instant: string, timeZone: string): string {
  const input = utcToZonedInput(instant, timeZone);
  const time = input.split('T')[1] ?? '';
  return `${formatDay(utcToZonedDate(instant, timeZone))} ${time}`;
}

/** What a row is called in its labels. */
const rowName = (row: PlanRowDto): string => `${row.postTitle} on ${row.accountLabel}`;

const rowKey = (row: PlanRowDto): string => row.variantId ?? `${row.postId}:${row.socialAccountId}`;

/** A row that has a time and keeps it: it is listed apart and never sent. */
const isUnchanged = (row: PlanRowDto): boolean => row.proposedAt !== null && !row.changed;

type ReadValue = { readonly at: Date } | { readonly problem: string } | null;

function readValue(value: string, timeZone: string): ReadValue {
  if (value.trim() === '') return null;
  try {
    return { at: zonedInputToUtc(value, timeZone) };
  } catch (error) {
    if (error instanceof InvalidLocalTimeError) return { problem: error.message };
    throw error;
  }
}

interface Props {
  readonly plan: PlanDto;
  readonly workspaceId: string;
  /** People who cannot manage the workspace see the proposal without the way to accept it. */
  readonly canManage: boolean;
  /** Called once the rows were applied, so the page can load what changed. */
  readonly onApplied: () => void;
  readonly onDiscard: () => void;
}

interface Outcome {
  readonly planned: number;
  readonly scheduled: number;
  readonly refused: ReadonlyArray<{ readonly name: string; readonly message: string }>;
}

/**
 * A plan the app proposes: rows of current time and proposed time, which the owner accepts in
 * whole, row by row, or discards. Nothing is saved until Accept.
 */
export function PlanReview({ plan, workspaceId, canManage, onApplied, onDiscard }: Props) {
  const { timeZone } = plan;
  const id = useId();
  const heading = useRef<HTMLHeadingElement | null>(null);
  const result = useRef<HTMLDivElement | null>(null);
  const listed = plan.rows.filter((row) => !isUnchanged(row));
  const unchanged = plan.rows.filter(isUnchanged);

  const [values, setValues] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      plan.rows.map((row) => [
        rowKey(row),
        row.proposedAt === null ? '' : utcToZonedInput(row.proposedAt, timeZone),
      ]),
    ),
  );
  const [ticked, setTicked] = useState<Readonly<Record<string, boolean>>>(() =>
    Object.fromEntries(
      plan.rows.map((row) => [rowKey(row), row.proposedAt !== null && row.variantId !== null]),
    ),
  );
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);

  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    if (outcome !== undefined) result.current?.focus();
  }, [outcome]);

  /** What a row would send, or why it cannot be sent. Rows that are not ticked send nothing. */
  function chosen(row: PlanRowDto): ReadValue {
    return readValue(values[rowKey(row)] ?? '', timeZone);
  }
  const isTicked = (row: PlanRowDto): boolean =>
    ticked[rowKey(row)] === true && (values[rowKey(row)] ?? '') !== '';
  /** Typed by the owner: not the proposal and not one of the other recommended times. */
  function isEdited(row: PlanRowDto): boolean {
    const value = values[rowKey(row)] ?? '';
    if (value === '') return false;
    const recommended = [
      ...(row.proposedAt === null ? [] : [row.proposedAt]),
      ...row.alternatives.map((alternative) => alternative.at),
    ].map((at) => utcToZonedInput(at, timeZone));
    return !recommended.includes(value);
  }

  const toSend = listed.filter((row) => {
    if (row.variantId === null || !isTicked(row)) return false;
    const read = chosen(row);
    return read !== null && 'at' in read;
  });
  const count = toSend.length;

  const waitingRows = listed.filter((row) => row.onAccept === 'set_planned_time').length;
  const scheduleRows = listed.filter((row) => row.onAccept === 'schedule').length;

  async function accept(): Promise<void> {
    setPending(true);
    setProblem(undefined);
    try {
      const response = await applyPlan(workspaceId, {
        rows: toSend.map((row) => {
          const read = chosen(row);
          return {
            // toSend only holds rows with a variant and a valid time.
            variantId: row.variantId ?? '',
            at: read !== null && 'at' in read ? read.at.toISOString() : '',
            edited: isEdited(row),
          };
        }),
      });
      const refused = response.results
        .filter((item) => item.outcome === 'refused')
        .map((item) => {
          const row = toSend.find((candidate) => candidate.variantId === item.variantId);
          return {
            name: row === undefined ? item.variantId : rowName(row),
            message: item.message ?? 'The time was refused.',
          };
        });
      setOutcome({
        planned: response.results.filter((item) => item.outcome === 'planned').length,
        scheduled: response.results.filter((item) => item.outcome === 'scheduled').length,
        refused,
      });
      onApplied();
    } catch (error) {
      setProblem(toApiError(error).message);
    } finally {
      setPending(false);
    }
  }

  const leftAlone = (
    <p>
      Not in this plan and not changed: {plan.leftAlone.manual} times typed by hand,{' '}
      {plan.leftAlone.scheduled} scheduled accounts, {plan.leftAlone.published} published accounts.
    </p>
  );

  if (outcome !== undefined) {
    return (
      <section className="plan-review" aria-labelledby={`${id}-heading`}>
        <h3 id={`${id}-heading`}>Proposed times</h3>
        <div ref={result} tabIndex={-1} role="status" className="plan-result">
          <p>
            {outcome.planned} planned times set. {outcome.scheduled} accounts scheduled.{' '}
            {outcome.refused.length} refused.
          </p>
          {outcome.refused.length > 0 && (
            <ul>
              {outcome.refused.map((item) => (
                <li key={`${item.name}:${item.message}`}>
                  {item.name}: {item.message}
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="button" onClick={onDiscard}>
          Close
        </button>
      </section>
    );
  }

  const reasonId = `${id}-why-disabled`;
  const disabledReason =
    listed.length === 0
      ? 'There are no proposed times to accept.'
      : 'No row is ticked with a time, so there is nothing to accept.';

  return (
    <section className="plan-review" aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`} ref={heading} tabIndex={-1}>
        Review proposed times
      </h3>
      {canManage ? (
        <>
          <p>
            Accepting sets the planned time of {accounts(waitingRows)} on posts that are waiting for
            approval. Nothing is scheduled for them: approving a post schedules it.
          </p>
          {scheduleRows > 0 && (
            <p>
              {scheduleRows === 1
                ? '1 account is on a post that does not need approval. Accepting schedules it: it will be published at the time shown.'
                : `${scheduleRows} accounts are on posts that do not need approval. Accepting schedules them: they will be published at the time shown.`}
            </p>
          )}
        </>
      ) : (
        <p>
          These are the times the app proposes. Only people who manage this workspace can accept
          them.
        </p>
      )}
      {leftAlone}

      {listed.length > 0 && (
        <div
          className="table-scroll plan-scroll"
          role="region"
          aria-label="Proposed times table"
          tabIndex={0}
        >
          <table className="data-table plan-table">
            <caption>Proposed times</caption>
            <thead>
              <tr>
                <th scope="col">Include</th>
                <th scope="col">Post</th>
                <th scope="col">Account</th>
                <th scope="col">Current time</th>
                <th scope="col">Proposed time</th>
                <th scope="col">Reason</th>
                <th scope="col">On accept</th>
                <th scope="col">Problems</th>
              </tr>
            </thead>
            <tbody>
              {listed.map((row) => (
                <PlanRow
                  key={rowKey(row)}
                  row={row}
                  timeZone={timeZone}
                  canManage={canManage}
                  disabled={pending}
                  value={values[rowKey(row)] ?? ''}
                  ticked={isTicked(row)}
                  edited={isEdited(row)}
                  read={chosen(row)}
                  onTick={(on) => setTicked((current) => ({ ...current, [rowKey(row)]: on }))}
                  onValue={(value) =>
                    setValues((current) => ({ ...current, [rowKey(row)]: value }))
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {unchanged.length > 0 && (
        <details className="plan-unchanged">
          <summary>No change ({unchanged.length})</summary>
          <p>These accounts already have the proposed time. They are not sent.</p>
          <ul>
            {unchanged.map((row) => (
              <li key={rowKey(row)}>
                {rowName(row)}: {formatInZone(row.proposedAt ?? '', timeZone)}
              </li>
            ))}
          </ul>
        </details>
      )}

      {problem !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
      <div className="actions">
        {canManage && (
          <button
            type="button"
            className="primary"
            disabled={pending || count === 0}
            aria-describedby={count === 0 ? reasonId : undefined}
            onClick={() => void accept()}
          >
            {count === 1 ? 'Accept 1 time' : `Accept ${count} times`}
          </button>
        )}
        <button type="button" disabled={pending} onClick={onDiscard}>
          {canManage ? 'Discard' : 'Close'}
        </button>
      </div>
      {canManage && count === 0 && (
        <p className="hint" id={reasonId}>
          {disabledReason}
        </p>
      )}
    </section>
  );
}

interface RowProps {
  readonly row: PlanRowDto;
  readonly timeZone: string;
  readonly canManage: boolean;
  readonly disabled: boolean;
  readonly value: string;
  readonly ticked: boolean;
  readonly edited: boolean;
  readonly read: ReadValue;
  readonly onTick: (on: boolean) => void;
  readonly onValue: (value: string) => void;
}

function PlanRow({
  row,
  timeZone,
  canManage,
  disabled,
  value,
  ticked,
  edited,
  read,
  onTick,
  onValue,
}: RowProps) {
  const id = useId();
  const name = rowName(row);
  const readProblem = read !== null && 'problem' in read ? read.problem : undefined;
  const problems = [...row.conflicts];
  const noTime = row.proposedAt === null;
  const cell = (label: string, children: ReactNode, className?: string) => (
    <td data-label={label} {...(className === undefined ? {} : { className })}>
      {children}
    </td>
  );
  return (
    <tr>
      {cell(
        'Include',
        canManage ? (
          <label className="check">
            <input
              type="checkbox"
              checked={ticked}
              disabled={disabled || value === '' || row.variantId === null}
              onChange={(event) => onTick(event.target.checked)}
            />
            <span className="visually-hidden">Include {name}</span>
          </label>
        ) : (
          <span>View only</span>
        ),
      )}
      <th scope="row" data-label="Post">
        {row.postTitle}
        {row.postCode !== null && <span className="meta"> ({row.postCode})</span>}
      </th>
      {cell('Account', row.accountLabel)}
      {cell(
        'Current time',
        row.currentAt === null ? 'None' : formatInZone(row.currentAt, timeZone),
      )}
      {cell(
        'Proposed time',
        canManage ? (
          <>
            <label htmlFor={`${id}-time`} className="visually-hidden">
              Proposed time for {name}
            </label>
            <input
              id={`${id}-time`}
              type="datetime-local"
              value={value}
              disabled={disabled}
              aria-invalid={readProblem !== undefined ? true : undefined}
              aria-describedby={readProblem !== undefined ? `${id}-time-error` : undefined}
              onChange={(event) => onValue(event.target.value)}
            />
            {noTime && value === '' && <p className="meta">No time fits. Type one to use it.</p>}
            {edited && <p className="plan-changed">Changed by you</p>}
            {readProblem !== undefined && (
              <p className="field-error" id={`${id}-time-error`} role="alert">
                <span className="error-prefix">Error: </span>
                {readProblem}
              </p>
            )}
          </>
        ) : row.proposedAt === null ? (
          'None'
        ) : (
          formatInZone(row.proposedAt, timeZone)
        ),
      )}
      {cell(
        'Reason',
        <>
          {row.reason !== null && <p>{row.reason}</p>}
          {row.phase !== null && <p className="meta">Phase: {PHASE_LABELS[row.phase]}</p>}
          {canManage && row.alternatives.length > 0 && (
            <div className="plan-others">
              <p className="meta">Other times:</p>
              <ul className="plain-list">
                {row.alternatives.map((alternative) => (
                  <li key={alternative.at}>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-describedby={`${id}-${alternative.at}`}
                      onClick={() => onValue(utcToZonedInput(alternative.at, timeZone))}
                    >
                      Use {formatSlotLabel(alternative.at, timeZone)}
                    </button>
                    <span className="visually-hidden" id={`${id}-${alternative.at}`}>
                      {alternative.reason}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>,
      )}
      {cell('On accept', ON_ACCEPT_TEXT[row.onAccept])}
      {cell(
        'Problems',
        problems.length === 0 ? (
          'None'
        ) : (
          <>
            {problems.map((text) => (
              <p key={text} className="plan-problem">
                Problem: {text}
              </p>
            ))}
          </>
        ),
      )}
    </tr>
  );
}
