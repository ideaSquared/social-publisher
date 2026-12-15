import type { VariantStatus } from '@sp/contracts';
import { VARIANT_STATUS_LABELS } from '../format.js';

/**
 * A variant's status as a compact chip: a marker whose shape and colour depend on the status,
 * followed by the status word. The word always carries the meaning; the marker only helps scanning.
 */
export function StatusChip({
  status,
  label,
}: {
  readonly status: VariantStatus;
  /** Words to use instead of the status word, such as for an account handled outside the app. */
  readonly label?: string;
}) {
  return (
    <span className={`status-chip status-${status}`}>
      <span className="status-dot" aria-hidden="true" />
      {label ?? VARIANT_STATUS_LABELS[status]}
    </span>
  );
}
