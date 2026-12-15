import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AttentionDto } from '@sp/contracts';
import { getAttention, toApiError } from './api/client.js';
import type { ApiError } from './api/client.js';
import { useVenture } from './venture.js';

/** How often what needs attention is read again while the app is open. */
export const ATTENTION_REFRESH_MS = 60_000;

interface AttentionValue {
  /** The last answer for the chosen venture. Undefined until the first one arrives. */
  readonly attention: AttentionDto | undefined;
  /** The error of the latest read, if it failed. The last answer stays in `attention`. */
  readonly error: ApiError | undefined;
  /** When `attention` was read, in milliseconds since 1970. */
  readonly readAt: number;
  /** Reads again. Never throws. */
  readonly refresh: () => void;
}

const AttentionContext = createContext<AttentionValue>({
  attention: undefined,
  error: undefined,
  readAt: 0,
  refresh: () => undefined,
});

interface Answer {
  /** The venture the answer is for. An empty string is "All ventures". */
  readonly ventureId: string;
  readonly data: AttentionDto;
  readonly readAt: number;
}

/**
 * Keeps what needs attention (failed posts, accounts to reconnect, posts to post by hand and
 * posts to approve) for the chosen venture. It reads again every 60 seconds, when the venture
 * changes and when `refresh()` is called. A failed read keeps the last answer.
 */
export function AttentionProvider({ children }: { readonly children: ReactNode }) {
  const { status, venture } = useVenture();
  const ventureId = venture?.id ?? '';
  // Which venture is chosen is not known until the list of ventures has been read.
  const ready = status !== 'loading';
  const [answer, setAnswer] = useState<Answer | undefined>(undefined);
  const [failure, setFailure] = useState<{
    readonly ventureId: string;
    readonly error: ApiError;
  }>();
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    if (!ready) return undefined;
    const controller = new AbortController();
    getAttention(ventureId === '' ? undefined : ventureId, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setAnswer({ ventureId, data, readAt: Date.now() });
        setFailure(undefined);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setFailure({ ventureId, error: toApiError(error) });
      },
    );
    return () => controller.abort();
  }, [ready, ventureId, tick]);

  useEffect(() => {
    const timer = setInterval(refresh, ATTENTION_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const value = useMemo<AttentionValue>(() => {
    // An answer for another venture is not shown as this venture's.
    const current = answer?.ventureId === ventureId ? answer : undefined;
    return {
      attention: current?.data,
      error: failure?.ventureId === ventureId ? failure.error : undefined,
      readAt: current?.readAt ?? 0,
      refresh,
    };
  }, [answer, failure, ventureId, refresh]);
  return <AttentionContext.Provider value={value}>{children}</AttentionContext.Provider>;
}

export function useAttention(): AttentionValue {
  return useContext(AttentionContext);
}

/** The numbers shown in the navigation. Zero until they have been read. */
export function useReadyCount(): {
  readonly count: number;
  readonly approvalCount: number;
  readonly reconnectCount: number;
  readonly refresh: () => void;
} {
  const { attention, refresh } = useAttention();
  return {
    count: attention?.counts.readyToPost ?? 0,
    approvalCount: attention?.counts.awaitingApproval ?? 0,
    reconnectCount: attention?.counts.accountsNeedingReconnection ?? 0,
    refresh,
  };
}
