import { useCallback, useId, useState } from 'react';
import { Link } from 'react-router';
import { formatAccountWithPlatform } from '@sp/contracts';
import type { ApprovalItemDto } from '@sp/contracts';
import { decideDeletions, listApprovals, toApiError } from '../api/client.js';
import { useReadyCount } from '../attention.js';
import { plannedDayOf } from '../approvals.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { UNTITLED_POST, formatDay } from '../format.js';
import { useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

/** The most posts one request may decide. The same limit as the API's. */
const MOST_AT_ONCE = 100;

const postsWord = (count: number): string => (count === 1 ? '1 post' : `${count} posts`);

/**
 * Posts the generator asked to delete that were already approved or scheduled. Nothing has changed
 * for them yet: a person ticks the ones to delete and confirms, or keeps them. None is ticked to
 * begin with, so every deletion is a choice.
 */
export function DeletionRequests() {
  const { refresh } = useReadyCount();
  const { venture } = useVenture();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listApprovals('deletion_requested', signal), []),
  );
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const headingId = useId();

  if (state.status === 'loading') return null;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  const items = state.data.items.filter(
    (item) => venture === undefined || item.post.workspaceId === venture.id,
  );
  if (items.length === 0 && report.length === 0) return null;
  const selectable = items.filter((item) => item.canManage).slice(0, MOST_AT_ONCE);
  const chosen = selectable.filter((item) => ticked.has(item.post.id));
  const titleOf = (item: ApprovalItemDto): string => item.post.title || UNTITLED_POST;

  function tick(postId: string, on: boolean): void {
    const next = new Set(ticked);
    if (on) next.add(postId);
    else next.delete(postId);
    setTicked(next);
    setConfirming(false);
  }

  async function decide(decision: 'delete' | 'keep'): Promise<void> {
    setBusy(true);
    setProblem(undefined);
    try {
      const { results } = await decideDeletions({
        decision,
        postIds: chosen.map((item) => item.post.id),
      });
      const decided = new Set(
        results.filter((result) => result.outcome !== 'refused').map((result) => result.postId),
      );
      const titles = new Map(chosen.map((item) => [item.post.id, titleOf(item)]));
      setReport([
        ...(decided.size === 0
          ? []
          : [`${decision === 'delete' ? 'Deleted' : 'Kept'} ${postsWord(decided.size)}.`]),
        ...results
          .filter((result) => result.outcome === 'refused')
          .map((result) => `${titles.get(result.postId) ?? UNTITLED_POST}: ${result.reason ?? ''}`),
      ]);
      update((data) => ({ items: data.items.filter((item) => !decided.has(item.post.id)) }));
      setTicked(new Set());
      refresh();
    } catch (error) {
      setProblem(toApiError(error).message);
    } finally {
      setConfirming(false);
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId}>Deletions to confirm</h2>
      {report.length > 0 && (
        <ul role="status">
          {report.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {problem !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
      {items.length > 0 && (
        <>
          <p>
            The generator asked to delete {postsWord(items.length)} already approved or scheduled.
            They still go out at their times until you decide.
          </p>
          {selectable.length > 1 && (
            <label className="check">
              <input
                type="checkbox"
                disabled={busy}
                checked={chosen.length === selectable.length}
                onChange={(event) => {
                  setTicked(
                    new Set(event.target.checked ? selectable.map((item) => item.post.id) : []),
                  );
                  setConfirming(false);
                }}
              />{' '}
              Tick all {selectable.length}
            </label>
          )}
          <ul>
            {items.map((item) => {
              const day = plannedDayOf(item);
              return (
                <li key={item.post.id}>
                  <label className="check">
                    <input
                      type="checkbox"
                      disabled={busy || !selectable.includes(item)}
                      checked={ticked.has(item.post.id)}
                      onChange={(event) => tick(item.post.id, event.target.checked)}
                    />{' '}
                    {titleOf(item)}
                  </label>{' '}
                  <span className="muted">
                    {[
                      item.post.postCode,
                      item.post.brandName,
                      day === null ? 'No planned day' : formatDay(day),
                      item.post.variants
                        .map((variant) =>
                          formatAccountWithPlatform(variant.platform, variant.handle),
                        )
                        .join(', '),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>{' '}
                  <Link to={`/posts/${item.post.id}`}>
                    Open<span className="visually-hidden"> {titleOf(item)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {confirming && chosen.length > 0 ? (
            <ConfirmAction
              groupLabel="Confirm deleting posts"
              question={`Delete ${postsWord(chosen.length)} from the app for good? They will not go out, and this cannot be undone.`}
              confirmLabel={`Delete ${postsWord(chosen.length)}`}
              pending={busy}
              onConfirm={() => void decide('delete')}
              onCancel={() => setConfirming(false)}
            />
          ) : (
            <div className="actions">
              <button
                type="button"
                className="danger"
                disabled={busy || chosen.length === 0}
                onClick={() => setConfirming(true)}
              >
                Delete ticked
              </button>
              <button
                type="button"
                disabled={busy || chosen.length === 0}
                onClick={() => void decide('keep')}
              >
                Keep ticked
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
