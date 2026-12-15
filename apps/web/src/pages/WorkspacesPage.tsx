import { useState } from 'react';
import { Link } from 'react-router';
import { createWorkspace } from '../api/client.js';
import { SelectField } from '../components/fields.js';
import { MetaResultNotice } from '../components/MetaResultNotice.js';
import { VentureColourForm } from '../components/VentureColourForm.js';
import { VentureSwatch } from '../components/VentureSwatch.js';
import {
  DEFAULT_TIME_ZONE,
  STATUS_LABELS,
  WORKSPACE_LABELS,
  WorkspaceForm,
} from '../components/WorkspaceForm.js';
import { validateWith } from '../forms.js';
import { useDocumentTitle } from '../hooks.js';
import { useSession } from '../session.js';
import { useVenture } from '../venture.js';
import { createWorkspaceRequestSchema } from '@sp/contracts';
import type { OrganisationDto } from '@sp/contracts';

function canCreateIn(organisation: OrganisationDto): boolean {
  return organisation.role === 'owner' || organisation.role === 'admin';
}

function NewWorkspace({
  organisations,
  onCreated,
}: {
  readonly organisations: readonly OrganisationDto[];
  readonly onCreated: () => void;
}) {
  const [organisationId, setOrganisationId] = useState(organisations[0]?.id ?? '');
  const [created, setCreated] = useState<string | undefined>(undefined);
  const selected = organisations.find((organisation) => organisation.id === organisationId);

  return (
    <section className="panel" aria-labelledby="new-workspace-heading">
      <h2 id="new-workspace-heading">New venture</h2>
      {created !== undefined && <p role="status">Venture “{created}” created.</p>}
      <WorkspaceForm
        initial={{ name: '', description: '', timezone: DEFAULT_TIME_ZONE, status: 'active' }}
        submitLabel="Create venture"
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
          onCreated();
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
  useDocumentTitle('Ventures');
  const { state: session } = useSession();
  const { status, ventures, refresh } = useVenture();

  const manageable =
    session.status === 'signed-in' ? session.session.organisations.filter(canCreateIn) : [];

  return (
    <>
      <h1>Ventures</h1>
      <MetaResultNotice />
      {status === 'ready' &&
        (ventures.length === 0 ? (
          <p>You do not have access to any ventures yet.</p>
        ) : (
          <ul className="item-list workspace-list">
            {ventures.map((workspace) => (
              <li key={workspace.id}>
                <Link
                  className="venture-name-link"
                  to={`/ventures/${encodeURIComponent(workspace.id)}`}
                >
                  <VentureSwatch venture={workspace} />
                  {workspace.name}
                </Link>
                <p className="meta">
                  Status: {STATUS_LABELS[workspace.status]}. Time zone: {workspace.timezone}.
                </p>
                {workspace.description !== '' && <p>{workspace.description}</p>}
                <VentureColourForm
                  workspace={workspace}
                  canChange={manageable.some(
                    (organisation) => organisation.id === workspace.organisationId,
                  )}
                  onSaved={refresh}
                />
              </li>
            ))}
          </ul>
        ))}
      {(manageable.length > 0 ||
        (status === 'ready' && ventures.some((workspace) => workspace.canManage))) && (
        <p>
          <Link to="/accounts/add">Add accounts from a list</Link>
        </p>
      )}
      {manageable.length > 0 && <NewWorkspace organisations={manageable} onCreated={refresh} />}
    </>
  );
}
