import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import { updateWorkspaceRequestSchema } from '@sp/contracts';
import type { BrandDto, WorkspaceDto } from '@sp/contracts';
import { getWorkspace, listBrands, updateWorkspace } from '../api/client.js';
import { BrandsSection } from '../components/BrandsSection.js';
import { STATUS_LABELS, WORKSPACE_LABELS, WorkspaceForm } from '../components/WorkspaceForm.js';
import { validateWith } from '../forms.js';
import { useDocumentTitle, useResource } from '../hooks.js';

interface Loaded {
  readonly workspace: WorkspaceDto;
  readonly brands: readonly BrandDto[];
}

export function WorkspaceDetailPage() {
  const { workspaceId } = useParams();
  // The key makes React start from a clean state when the address changes to another workspace.
  return <WorkspaceDetail key={workspaceId} workspaceId={workspaceId ?? ''} />;
}

function WorkspaceDetail({ workspaceId }: { readonly workspaceId: string }) {
  const { state, update } = useResource(
    useCallback(
      async (signal: AbortSignal): Promise<Loaded> => {
        const [workspace, brands] = await Promise.all([
          getWorkspace(workspaceId, signal),
          listBrands(workspaceId, signal),
        ]);
        return { workspace, brands };
      },
      [workspaceId],
    ),
  );
  const [saved, setSaved] = useState(false);

  let title = 'Workspace';
  if (state.status === 'ready') title = state.data.workspace.name;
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

  const { workspace, brands } = state.data;
  return (
    <>
      <p>
        <Link to="/workspaces">Back to workspaces</Link>
      </p>
      <h1>{workspace.name}</h1>
      <dl className="details">
        <dt>Status</dt>
        <dd>{STATUS_LABELS[workspace.status]}</dd>
        <dt>Time zone</dt>
        <dd>{workspace.timezone}</dd>
        <dt>Description</dt>
        <dd>{workspace.description === '' ? 'No description.' : workspace.description}</dd>
      </dl>

      {workspace.canManage && (
        <section aria-labelledby="edit-workspace-heading">
          <h2 id="edit-workspace-heading">Edit workspace</h2>
          {saved && <p role="status">Changes saved.</p>}
          <WorkspaceForm
            initial={{
              name: workspace.name,
              description: workspace.description,
              timezone: workspace.timezone,
              status: workspace.status,
            }}
            submitLabel="Save changes"
            buildRequest={(values) => {
              setSaved(false);
              return validateWith(updateWorkspaceRequestSchema, values, WORKSPACE_LABELS);
            }}
            send={async (data) => {
              const updated = await updateWorkspace(workspace.id, data);
              update((previous) => ({ ...previous, workspace: updated }));
              setSaved(true);
            }}
          />
        </section>
      )}

      <BrandsSection
        workspaceId={workspace.id}
        brands={brands}
        canManage={workspace.canManage}
        onChange={(change) =>
          update((previous) => ({ ...previous, brands: change(previous.brands) }))
        }
      />
    </>
  );
}
