import { useCallback, useState } from 'react';

const KEY = 'sp.approve.includeByHand';

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== 'false';
  } catch {
    return true;
  }
}

/**
 * Whether approving also schedules the accounts the person posts by hand (they come back on Ready
 * to post at their time). On by default, as before; the choice is kept in this browser.
 */
export function useIncludeByHand(): readonly [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(read);
  const set = useCallback((next: boolean) => {
    setValue(next);
    try {
      window.localStorage.setItem(KEY, String(next));
    } catch {
      // Not kept: the choice lasts until the page is closed.
    }
  }, []);
  return [value, set] as const;
}
