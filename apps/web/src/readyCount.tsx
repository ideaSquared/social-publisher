import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { getPublishingSummary } from './api/client.js';

interface ReadyCountValue {
  /** How many posts are waiting to be made by hand. Zero until it has been read. */
  readonly count: number;
  /** How many posts are waiting for approval. Zero until it has been read. */
  readonly approvalCount: number;
  /** Reads the count again. Never throws: a failed read leaves the last count. */
  readonly refresh: () => void;
}

const ReadyCountContext = createContext<ReadyCountValue>({
  count: 0,
  approvalCount: 0,
  refresh: () => undefined,
});

/** How often the count is read again while the app is open. */
const REFRESH_INTERVAL_MS = 60_000;

/** Keeps the numbers of posts waiting to be made by hand and waiting for approval, for the menu. */
export function ReadyCountProvider({ children }: { readonly children: ReactNode }) {
  const [count, setCount] = useState(0);
  const [approvalCount, setApprovalCount] = useState(0);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    getPublishingSummary(controller.signal).then(
      (summary) => {
        if (controller.signal.aborted) return;
        setCount(summary.readyToPost);
        setApprovalCount(summary.awaitingApproval ?? 0);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [tick]);

  useEffect(() => {
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const value = useMemo(() => ({ count, approvalCount, refresh }), [count, approvalCount, refresh]);
  return <ReadyCountContext.Provider value={value}>{children}</ReadyCountContext.Provider>;
}

export function useReadyCount(): ReadyCountValue {
  return useContext(ReadyCountContext);
}
