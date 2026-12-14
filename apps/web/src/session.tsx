import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { OrganisationDto, SessionDto } from '@sp/contracts';
import { getSession, login, logout, setUnauthenticatedHandler } from './api/client.js';

export type SessionState =
  | { readonly status: 'loading' }
  | { readonly status: 'signed-out' }
  | { readonly status: 'signed-in'; readonly session: SessionDto };

interface SessionContextValue {
  readonly state: SessionState;
  /** Throws `ApiError` when the sign-in is refused. */
  readonly signIn: (email: string, password: string) => Promise<void>;
  readonly signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | undefined>(undefined);

export function SessionProvider({ children }: { readonly children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    getSession(controller.signal).then(
      (session) => {
        if (!controller.signal.aborted) setState({ status: 'signed-in', session });
      },
      () => {
        if (!controller.signal.aborted) setState({ status: 'signed-out' });
      },
    );
    return () => controller.abort();
  }, []);

  // Any later request that comes back 401 means the session has ended.
  useEffect(() => {
    setUnauthenticatedHandler(() => setState({ status: 'signed-out' }));
    return () => setUnauthenticatedHandler(undefined);
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const session = await login({ email, password });
    setState({ status: 'signed-in', session });
  }, []);

  const signOut = useCallback(async () => {
    try {
      await logout();
    } finally {
      setState({ status: 'signed-out' });
    }
  }, []);

  const value = useMemo(() => ({ state, signIn, signOut }), [state, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (value === undefined) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

/** The organisations the signed-in user is an owner or admin of. Empty while loading or signed out. */
export function useManagedOrganisations(): readonly OrganisationDto[] {
  const { state } = useSession();
  if (state.status !== 'signed-in') return [];
  return state.session.organisations.filter(
    (organisation) => organisation.role === 'owner' || organisation.role === 'admin',
  );
}
