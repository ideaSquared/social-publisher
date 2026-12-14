import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { getPublishingSummary } from './api/client.js';

interface ReadyCountValue {
  /** How many posts are waiting to be made by hand. Zero until it has been read. */
  readonly count: number;
  /** Reads the count again. Never throws: a failed read leaves the last count. */
  readonly refresh: () => void;
}

const ReadyCountContext = createContext<ReadyCountValue>({ count: 0, refresh: () => undefined });

/** How often the count is read again while the app is open. */
const REFRESH_INTERVAL_MS = 60_000;

/** Keeps the number of posts waiting to be made by hand, for the menu. */
export function ReadyCountProvider({ children }: { readonly children: ReactNode }) {
  const [count, setCount] = useState(0);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    getPublishingSummary(controller.signal).then(
      (summary) => {
        if (!controller.signal.aborted) setCount(summary.readyToPost);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [tick]);

  useEffect(() => {
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const value = useMemo(() => ({ count, refresh }), [count, refresh]);
  return <ReadyCountContext.Provider value={value}>{children}</ReadyCountContext.Provider>;
}

export function useReadyCount(): ReadyCountValue {
  return useContext(ReadyCountContext);
}
