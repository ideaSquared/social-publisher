import type { ApprovalSort } from '../approvalSort.js';

/** "Sort by" on Needs approval, in both the one-at-a-time view and the list. */
export function ApprovalSortSelect({
  value,
  onChange,
}: {
  readonly value: ApprovalSort;
  readonly onChange: (value: ApprovalSort) => void;
}) {
  return (
    <label className="approval-sort">
      <span>Sort by</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value === 'venture' ? 'venture' : 'date')}
      >
        <option value="date">Date</option>
        <option value="venture">Venture</option>
      </select>
    </label>
  );
}
