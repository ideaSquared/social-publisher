import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { WorkspaceDto } from '@sp/contracts';
import { listWorkspaces, toApiError } from './api/client.js';

/** Where the chosen venture is kept. Session storage: a new browser session starts on "All ventures". */
export const VENTURE_STORAGE_KEY = 'sp-venture';

/** The value of `?venture=` that clears the choice. */
export const ALL_VENTURES_PARAM = 'all';

/** The calendar's own choice of ventures (see `CalendarPage`). A top-bar choice replaces it. */
export const CALENDAR_VENTURES_PARAM = 'ventures';

export interface VentureValue {
  /** `loading` until the list of ventures has been read. `error` when it could not be read. */
  readonly status: 'loading' | 'ready' | 'error';
  readonly errorMessage: string | undefined;
  /** Every venture (workspace) the user can see. */
  readonly ventures: readonly WorkspaceDto[];
  /** The chosen venture. Undefined means "All ventures". */
  readonly venture: WorkspaceDto | undefined;
  /**
   * Chooses a venture by id, as the person did in the top bar. An empty string chooses "All
   * ventures". It also drops the calendar's `?ventures=` choice, which it replaces.
   */
  readonly setVentureId: (id: string) => void;
  /**
   * Makes the top bar agree with a page's own venture filter (the calendar's chips), without
   * touching the address.
   */
  readonly followVentureId: (id: string) => void;
  /** Reads the list of ventures again, after one was created or renamed. */
  readonly refresh: () => void;
}

const VentureContext = createContext<VentureValue | undefined>(undefined);

/** Used when the browser will not give storage: the choice then lasts until the page reloads. */
let memoryId = '';
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function readStoredId(): string {
  try {
    return window.sessionStorage.getItem(VENTURE_STORAGE_KEY) ?? '';
  } catch {
    return memoryId;
  }
}

function storeId(id: string): void {
  memoryId = id;
  try {
    if (id === '') window.sessionStorage.removeItem(VENTURE_STORAGE_KEY);
    else window.sessionStorage.setItem(VENTURE_STORAGE_KEY, id);
  } catch {
    // The choice still applies until the page is reloaded.
  }
  for (const listener of listeners) listener();
}

type Loaded =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly ventures: readonly WorkspaceDto[] }
  | { readonly status: 'error'; readonly message: string };

/**
 * The ventures the user can see and which one is chosen. The choice filters every section.
 * `?venture=<id>` on any address sets it (and `?venture=all` clears it); the parameter is then
 * removed from the address. A stored id the user cannot see falls back to "All ventures".
 */
export function VentureProvider({ children }: { readonly children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const storedId = useSyncExternalStore(subscribe, readStoredId, () => '');

  useEffect(() => {
    const controller = new AbortController();
    listWorkspaces(controller.signal).then(
      (ventures) => {
        if (!controller.signal.aborted) setLoaded({ status: 'ready', ventures });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ status: 'error', message: toApiError(error).message });
        }
      },
    );
    return () => controller.abort();
  }, [tick]);

  const ventures = useMemo(() => (loaded.status === 'ready' ? loaded.ventures : []), [loaded]);
  const settled = loaded.status !== 'loading';
  const param = new URLSearchParams(location.search).get('venture');

  // The address wins over the stored choice, from the first render after the list is read, so
  // no page asks for the wrong venture's data first.
  const wantedId =
    settled && param !== null ? (param === ALL_VENTURES_PARAM ? '' : param) : storedId;
  const venture = ventures.find((candidate) => candidate.id === wantedId);
  const effectiveId = venture?.id ?? '';

  useEffect(() => {
    if (!settled) return;
    if (effectiveId !== storedId) storeId(effectiveId);
    if (param !== null) {
      const next = new URLSearchParams(location.search);
      next.delete('venture');
      const search = next.toString();
      void navigate(
        {
          pathname: location.pathname,
          search: search === '' ? '' : `?${search}`,
          hash: location.hash,
        },
        { replace: true, state: location.state },
      );
    }
  }, [settled, effectiveId, storedId, param, location, navigate]);

  const setVentureId = useCallback(
    (id: string) => {
      const next = new URLSearchParams(location.search);
      if (next.has(CALENDAR_VENTURES_PARAM)) {
        next.delete(CALENDAR_VENTURES_PARAM);
        const search = next.toString();
        void navigate(
          {
            pathname: location.pathname,
            search: search === '' ? '' : `?${search}`,
            hash: location.hash,
          },
          { replace: true, state: location.state },
        );
      }
      storeId(id);
    },
    [location, navigate],
  );
  const followVentureId = useCallback((id: string) => storeId(id), []);
  const refresh = useCallback(() => setTick((value) => value + 1), []);

  const value = useMemo<VentureValue>(
    () => ({
      status: loaded.status,
      errorMessage: loaded.status === 'error' ? loaded.message : undefined,
      ventures,
      venture,
      setVentureId,
      followVentureId,
      refresh,
    }),
    [loaded, ventures, venture, setVentureId, followVentureId, refresh],
  );
  return <VentureContext.Provider value={value}>{children}</VentureContext.Provider>;
}

export function useVenture(): VentureValue {
  const value = useContext(VentureContext);
  if (value === undefined) throw new Error('useVenture must be used inside VentureProvider');
  return value;
}
