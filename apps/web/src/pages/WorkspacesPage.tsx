import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { createWorkspace, listWorkspaces } from '../api/client.js';
import { SelectField } from '../components/fields.js';
import { MetaResultNotice } from '../components/MetaResultNotice.js';
import {
  DEFAULT_TIME_ZONE,
  STATUS_LABELS,
  WORKSPACE_LABELS,
  WorkspaceForm,
} from '../components/WorkspaceForm.js';
import { validateWith } from '../forms.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useSession } from '../session.js';
import { createWorkspaceRequestSchema } from '@sp/contracts';
import type { OrganisationDto, WorkspaceDto } from '@sp/contracts';

function canCreateIn(organisation: OrganisationDto): boolean {
  return organisation.role === 'owner' || organisation.role === 'admin';
}

function NewWorkspace({
  organisations,
  onCreated,
}: {
  readonly organisations: readonly OrganisationDto[];
  readonly onCreated: (workspace: WorkspaceDto) => void;
}) {
  const [organisationId, setOrganisationId] = useState(organisations[0]?.id ?? '');
  const [created, setCreated] = useState<string | undefined>(undefined);
  const selected = organisations.find((organisation) => organisation.id === organisationId);

  return (
    <section className="panel" aria-labelledby="new-workspace-heading">
      <h2 id="new-workspace-heading">New workspace</h2>
      {created !== undefined && <p role="status">Workspace “{created}” created.</p>}
      <WorkspaceForm
        initial={{ name: '', description: '', timezone: DEFAULT_TIME_ZONE, status: 'active' }}
        submitLabel="Create workspace"
        resetOnSuccess
        buildRequest={(values) => {
          setCreated(undefined);
          return validateWith(
            createWorkspaceRequestSchema,
            {
              name: values.name,
              timezone: values.timezone,
              status: values.status,
              ...(values.description.trim() !== '' ? { description: values.description } : {}),
            },
            WORKSPACE_LABELS,
          );
        }}
        send={async (data) => {
          const workspace = await createWorkspace(organisationId, data);
          onCreated(workspace);
          setCreated(workspace.name);
        }}
      >
        {organisations.length > 1 ? (
          <SelectField
            label="Organisation"
            value={organisationId}
            onChange={setOrganisationId}
            options={organisations.map((organisation) => ({
              value: organisation.id,
              label: organisation.name,
            }))}
          />
        ) : (
          selected !== undefined && <p>Organisation: {selected.name}</p>
        )}
      </WorkspaceForm>
    </section>
  );
}

export function WorkspacesPage() {
  useDocumentTitle('Workspaces');
  const { state: session } = useSession();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listWorkspaces(signal), []),
  );

  const manageable =
    session.status === 'signed-in' ? session.session.organisations.filter(canCreateIn) : [];

  return (
    <>
      <h1>Workspaces</h1>
      <MetaResultNotice />
      {state.status === 'loading' && <p role="status">Loading workspaces.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p>You do not have access to any workspaces yet.</p>
        ) : (
          <ul className="item-list workspace-list">
            {state.data.map((workspace) => (
              <li key={workspace.id}>
                <Link to={`/workspaces/${encodeURIComponent(workspace.id)}`}>{workspace.name}</Link>
                <p className="meta">
                  Status: {STATUS_LABELS[workspace.status]}. Time zone: {workspace.timezone}.
                </p>
                {workspace.description !== '' && <p>{workspace.description}</p>}
              </li>
            ))}
          </ul>
        ))}
      {(manageable.length > 0 ||
        (state.status === 'ready' && state.data.some((workspace) => workspace.canManage))) && (
        <p>
          <Link to="/add-accounts">Add accounts from a list</Link>
        </p>
      )}
      {manageable.length > 0 && (
        <NewWorkspace
          organisations={manageable}
          onCreated={(workspace) => update((previous) => [...previous, workspace])}
        />
      )}
    </>
  );
}
