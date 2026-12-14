import type { VariantStatus } from '@sp/contracts';
import { VARIANT_STATUS_LABELS } from '../format.js';

/**
 * A variant's status as a compact chip: a marker whose shape and colour depend on the status,
 * followed by the status word. The word always carries the meaning; the marker only helps scanning.
 */
export function StatusChip({ status }: { readonly status: VariantStatus }) {
  return (
    <span className={`status-chip status-${status}`}>
      <span className="status-dot" aria-hidden="true" />
      {VARIANT_STATUS_LABELS[status]}
    </span>
  );
}
