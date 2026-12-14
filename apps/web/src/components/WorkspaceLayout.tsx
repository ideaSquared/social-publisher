import { useCallback } from 'react';
import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router';
import type { BrandDto, SocialAccountDto, WorkspaceDto } from '@sp/contracts';
import { getWorkspace, listAccounts, listBrands } from '../api/client.js';
import { useDocumentTitle, useResource } from '../hooks.js';

export interface WorkspaceData {
  readonly workspace: WorkspaceDto;
  readonly brands: readonly BrandDto[];
  readonly accounts: readonly SocialAccountDto[];
}

export interface WorkspaceContext extends WorkspaceData {
  /** Changes what the workspace pages share, so every page sees the same brands and accounts. */
  readonly update: (change: (previous: WorkspaceData) => WorkspaceData) => void;
}

/** The workspace data shared by the pages inside the workspace layout. */
export function useWorkspace(): WorkspaceContext {
  return useOutletContext<WorkspaceContext>();
}

export function WorkspaceLayout() {
  const { workspaceId } = useParams();
  // The key makes React start from a clean state when the address changes to another workspace.
  return <WorkspaceFrame key={workspaceId} workspaceId={workspaceId ?? ''} />;
}

function WorkspaceFrame({ workspaceId }: { readonly workspaceId: string }) {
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
  let title = 'Workspace';
  if (state.status === 'error' && state.error.code === 'not_found') title = 'Workspace not found';
  useDocumentTitle(title);

  if (state.status === 'loading') {
    return (
      <>
        <h1>Workspace</h1>
        <p role="status">Loading workspace.</p>
      </>
    );
  }

  if (state.status === 'error') {
    if (state.error.code === 'not_found') {
      return (
        <>
          <h1>Workspace not found</h1>
          <p>This workspace does not exist, or you do not have access to it.</p>
          <p>
            <Link to="/workspaces">Go to workspaces</Link>
          </p>
        </>
      );
    }
    return (
      <>
        <h1>Workspace</h1>
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      </>
    );
  }

  const context: WorkspaceContext = { ...state.data, update };
  const base = `/workspaces/${encodeURIComponent(state.data.workspace.id)}`;
  return (
    <>
      <div className="workspace-head">
        <p className="back-link">
          <Link to="/workspaces">Back to workspaces</Link>
        </p>
        <h1>{state.data.workspace.name}</h1>
        <nav className="tabs" aria-label="Workspace">
          <NavLink to={base} end>
            Overview
          </NavLink>
          <NavLink to={`${base}/calendar`}>Calendar</NavLink>
          <NavLink to={`${base}/posts`}>Posts</NavLink>
          <NavLink to={`${base}/campaigns`}>Campaigns</NavLink>
          {state.data.workspace.canManage && <NavLink to={`${base}/schedule`}>Schedule</NavLink>}
        </nav>
      </div>
      <Outlet context={context} />
    </>
  );
}
