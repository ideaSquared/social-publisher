import { useCallback, useState } from 'react';

const KEY = 'sp.approve.sort';

/** The order of Needs approval: by planned date, or all of one venture's posts, then the next's. */
export type ApprovalSort = 'date' | 'venture';

function read(): ApprovalSort {
  try {
    return window.localStorage.getItem(KEY) === 'venture' ? 'venture' : 'date';
  } catch {
    return 'date';
  }
}

/** The chosen order. Kept in this browser, so it is still there after editing a post. */
export function useApprovalSort(): readonly [ApprovalSort, (value: ApprovalSort) => void] {
  const [value, setValue] = useState(read);
  const set = useCallback((next: ApprovalSort) => {
    setValue(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // Not kept: the choice lasts until the page is closed.
    }
  }, []);
  return [value, set] as const;
}
