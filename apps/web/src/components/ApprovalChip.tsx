import { APPROVAL_STATE_LABELS } from '@sp/contracts';
import type { ApprovalState } from '@sp/contracts';

/**
 * A post's approval state as a chip, drawn like a status chip. The word carries the meaning.
 * Nothing is shown for a post that needs no approval.
 */
export function ApprovalChip({ state }: { readonly state: ApprovalState }) {
  if (state === 'not_needed') return null;
  return (
    <span className={`status-chip approval-${state}`}>
      <span className="status-dot" aria-hidden="true" />
      {APPROVAL_STATE_LABELS[state]}
    </span>
  );
}
