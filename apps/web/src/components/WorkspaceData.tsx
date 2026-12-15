import { createContext, useCallback, useContext } from 'react';
import type { ReactNode } from 'react';
import { Link, Outlet, useLocation, useParams } from 'react-router';
import type { BrandDto, SocialAccountDto, WorkspaceDto } from '@sp/contracts';
import { getWorkspace, listAccounts, listBrands } from '../api/client.js';
import { useDocumentTitle, useResource } from '../hooks.js';

export interface WorkspaceData {
  readonly workspace: WorkspaceDto;
  readonly brands: readonly BrandDto[];
  readonly accounts: readonly SocialAccountDto[];
}

export interface WorkspaceContext extends WorkspaceData {
  /** Changes what the venture's pages share, so every page sees the same brands and accounts. */
  readonly update: (change: (previous: WorkspaceData) => WorkspaceData) => void;
}

const WorkspaceDataContext = createContext<WorkspaceContext | undefined>(undefined);

/** The venture (workspace) data shared by the pages inside a `WorkspaceProvider`. */
export function useWorkspace(): WorkspaceContext {
  const value = useContext(WorkspaceDataContext);
  if (value === undefined) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return value;
}

/**
 * Loads one venture with its brands and accounts and shares them with `useWorkspace()`. The
 * venture comes from the address, from a post or from a campaign, depending on the route.
 * Loading, not found and error states have their own heading.
 */
export function WorkspaceProvider({
  workspaceId,
  heading = 'Venture',
  children,
}: {
  readonly workspaceId: string;
  /** The page heading while the venture loads, so the heading does not change on the way. */
  readonly heading?: string;
  readonly children: ReactNode;
}) {
  // The key makes React start from a clean state when the venture changes.
  return (
    <WorkspaceFrame key={workspaceId} workspaceId={workspaceId} heading={heading}>
      {children}
    </WorkspaceFrame>
  );
}

function WorkspaceFrame({
  workspaceId,
  heading,
  children,
}: {
  readonly workspaceId: string;
  readonly heading: string;
  readonly children: ReactNode;
}) {
  const { state, update } = useResource(
    useCallback(
      async (signal: AbortSignal): Promise<WorkspaceData> => {
        const [workspace, brands, accounts] = await Promise.all([
          getWorkspace(workspaceId, signal),
          listBrands(workspaceId, signal),
          listAccounts(workspaceId, signal),
        ]);
        return { workspace, brands, accounts };
      },
      [workspaceId],
    ),
  );

  // The pages inside set their own titles once the data is ready.
  let title = 'Venture';
  if (state.status === 'error' && state.error.code === 'not_found') title = 'Venture not found';
  useDocumentTitle(title);

  if (state.status === 'loading') {
    return (
      <>
        <h1>{heading}</h1>
        <p role="status">Loading venture.</p>
      </>
    );
  }

  if (state.status === 'error') {
    if (state.error.code === 'not_found') {
      return (
        <>
          <h1>Venture not found</h1>
          <p>This venture does not exist, or you do not have access to it.</p>
          <p>
            <Link to="/ventures">Go to ventures</Link>
          </p>
        </>
      );
    }
    return (
      <>
        <h1>{heading}</h1>
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      </>
    );
  }

  const context: WorkspaceContext = { ...state.data, update };
  return (
    <WorkspaceDataContext.Provider value={context}>{children}</WorkspaceDataContext.Provider>
  );
}

/**
 * The frame of `/ventures/:workspaceId` and its sub-pages: the venture's name as the page
 * heading, then the page. There are no per-venture tabs; Posts, Calendar and Campaigns are
 * pages of their own that the venture switcher filters.
 */
export function VentureFrame() {
  const { workspaceId } = useParams();
  return (
    <WorkspaceProvider workspaceId={workspaceId ?? ''}>
      <VentureFrameBody />
    </WorkspaceProvider>
  );
}

function VentureFrameBody() {
  const { workspace } = useWorkspace();
  const onSchedule = useLocation().pathname.replace(/\/$/, '').endsWith('/schedule');
  const home = `/ventures/${encodeURIComponent(workspace.id)}`;
  return (
    <>
      <div className="venture-head">
        <h1>{workspace.name}</h1>
        {workspace.canManage && (
          <p className="actions">
            {onSchedule ? (
              <Link className="button sm" to={home}>
                Back to {workspace.name}
              </Link>
            ) : (
              <Link className="button sm" to={`${home}/schedule`}>
                Schedule settings
              </Link>
            )}
          </p>
        )}
      </div>
      <Outlet />
    </>
  );
}
