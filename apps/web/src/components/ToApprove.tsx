import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import type { ApprovalItemDto, ApproveManyResponse } from '@sp/contracts';
import { approveMany, listApprovals, toApiError } from '../api/client.js';
import { accountsToApprove } from '../approvals.js';
import { useReadyCount } from '../attention.js';
import { useIncludeByHand } from '../byHand.js';
import { useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

/** Posts waiting for approval that share a venture and a campaign. */
export interface ApprovalGroup {
  readonly key: string;
  readonly campaign: string | null;
  readonly workspaceName: string;
  readonly items: readonly ApprovalItemDto[];
}

/** Groups posts waiting for approval by venture and campaign, largest group first. */
export function groupByCampaign(items: readonly ApprovalItemDto[]): ApprovalGroup[] {
  const groups = new Map<string, ApprovalGroup>();
  for (const item of items) {
    const campaign = item.post.campaignName;
    const key = `${item.post.workspaceId}|${item.post.campaignId ?? ''}`;
    const group = groups.get(key);
    groups.set(key, {
      key,
      campaign,
      workspaceName: item.workspaceName,
      items: [...(group?.items ?? []), item],
    });
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.items.length - a.items.length ||
      a.workspaceName.localeCompare(b.workspaceName) ||
      (a.campaign ?? '').localeCompare(b.campaign ?? ''),
  );
}

interface Outcome {
  readonly name: string;
  readonly approved: number;
  readonly refused: ReadonlyArray<{ readonly title: string; readonly reasons: string }>;
}

function summary(response: ApproveManyResponse, group: ApprovalGroup): Outcome {
  const titles = new Map(group.items.map((item) => [item.post.id, item.post.title]));
  return {
    name: group.campaign ?? 'No campaign',
    approved: response.results.filter((result) => result.outcome === 'approved').length,
    refused: response.results
      .filter((result) => result.outcome === 'refused')
      .map((result) => ({
        title: titles.get(result.postId) || 'Untitled post',
        reasons: result.reasons.join(' '),
      })),
  };
}

const posts = (count: number): string => (count === 1 ? '1 post' : `${count} posts`);

/**
 * "To approve" on the Inbox: the posts waiting for approval, by campaign, with "Approve all" for
 * each. Approving puts every account with no time, or a time that has passed, in its next free
 * slot (inside the campaign's dates when it has them). The by-hand switch is the one the
 * one-at-a-time view uses.
 */
export function ToApprove() {
  const { venture } = useVenture();
  const { refresh: refreshCounts } = useReadyCount();
  const [includeByHand, setIncludeByHand] = useIncludeByHand();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listApprovals('awaiting_approval', signal), []),
  );
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const items =
    state.status === 'ready'
      ? state.data.items.filter(
          (item) =>
            item.canManage && (venture === undefined || item.post.workspaceId === venture.id),
        )
      : [];
  const groups = groupByCampaign(items);

  async function approveGroup(group: ApprovalGroup): Promise<void> {
    setBusy(group.key);
    setError(undefined);
    setOutcome(undefined);
    try {
      const response = await approveMany({
        posts: group.items.map((item) => ({
          postId: item.post.id,
          variantIds: accountsToApprove(item.post, includeByHand).approve.map((v) => v.id),
          useNextFreeSlot: true,
        })),
      });
      setOutcome(summary(response, group));
      const approved = new Set(
        response.results
          .filter((result) => result.outcome === 'approved')
          .map((result) => result.postId),
      );
      update((list) => ({ items: list.items.filter((item) => !approved.has(item.post.id)) }));
      refreshCounts();
    } catch (failure) {
      setError(toApiError(failure).message);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section aria-labelledby="to-approve-heading">
      <h2 id="to-approve-heading">To approve</h2>
      {state.status === 'loading' && <p role="status">Loading posts to approve.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' && items.length === 0 && (
        <p className="empty">
          {outcome === undefined
            ? 'Nothing to approve.'
            : `Approved ${posts(outcome.approved)} from ${outcome.name}. Nothing else to approve.`}
        </p>
      )}
      {items.length > 0 && (
        <>
          <p className="meta">
            {posts(items.length)} waiting. Approving puts each account in its next free slot, inside
            the campaign&apos;s dates when it has them.
          </p>
          <label className="check queue-byhand">
            <input
              type="checkbox"
              checked={includeByHand}
              onChange={(event) => setIncludeByHand(event.target.checked)}
            />
            <span>Include accounts I post by hand</span>
          </label>
          {outcome !== undefined && (
            <div role="status" className="approve-outcome">
              <p>
                Approved {posts(outcome.approved)} from {outcome.name}.
              </p>
              {outcome.refused.length > 0 && (
                <ul className="needs-lines">
                  {outcome.refused.map((line) => (
                    <li key={line.title}>
                      Not approved: {line.title}. {line.reasons}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <ul className="needs-list">
            {groups.map((group) => {
              const first = group.items[0];
              return (
                <li key={group.key} className="needs-row needs-plain">
                  <div className="needs-body">
                    <p className="needs-title">
                      <strong>
                        <span className="needs-count">{group.items.length}</span>{' '}
                        {group.campaign ?? 'No campaign'}
                      </strong>
                    </p>
                    <p className="meta">{group.workspaceName}</p>
                  </div>
                  <div className="actions">
                    {first !== undefined && (
                      <Link
                        className="button sm"
                        to={`/needs-approval?post=${encodeURIComponent(first.post.id)}`}
                      >
                        Review one by one
                      </Link>
                    )}
                    <button
                      type="button"
                      className="sm primary"
                      disabled={busy !== undefined}
                      onClick={() => void approveGroup(group)}
                    >
                      {busy === group.key ? 'Approving…' : `Approve all ${group.items.length}`}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {error !== undefined && (
            <p className="form-error" role="alert">
              <span className="error-prefix">Error: </span>
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
