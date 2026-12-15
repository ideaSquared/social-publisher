import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ApiError } from './api/client.js';
import { toApiError } from './api/client.js';

const APP_NAME = 'Social Publisher';

/** Sets the browser tab title to "<title> - Social Publisher". */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} - ${APP_NAME}`;
  }, [title]);
}

export type Resource<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: ApiError }
  | { readonly status: 'ready'; readonly data: T };

/**
 * Loads data once when the component mounts (or when `load` changes identity).
 * To load something else, remount the component with a different `key`.
 */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>): {
  readonly state: Resource<T>;
  readonly update: (change: (previous: T) => T) => void;
} {
  const [state, setState] = useState<Resource<T>>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ status: 'ready', data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', error: toApiError(error) });
      },
    );
    return () => controller.abort();
  }, [load]);

  const update = useCallback((change: (previous: T) => T) => {
    setState((current) =>
      current.status === 'ready' ? { status: 'ready', data: change(current.data) } : current,
    );
  }, []);

  return { state, update };
}

/**
 * Whether a CSS media query matches now, and again when it changes. Where the browser cannot
 * answer, `fallback` is used.
 */
export function useMediaQuery(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== 'function') return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  const getSnapshot = useCallback(
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback),
    [query, fallback],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => fallback);
}
