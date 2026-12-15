import { useRef, useState } from 'react';
import { updateWorkspaceRequestSchema } from '@sp/contracts';
import { updateWorkspace } from '../api/client.js';
import { BrandsSection } from '../components/BrandsSection.js';
import { STATUS_LABELS, WORKSPACE_LABELS, WorkspaceForm } from '../components/WorkspaceForm.js';
import { useWorkspace } from '../components/WorkspaceData.js';
import { validateWith } from '../forms.js';
import { useDocumentTitle } from '../hooks.js';
import { useVenture } from '../venture.js';

/** A venture's page: its details and its brands. Accounts are managed on the Accounts page. */
export function WorkspaceDetailPage() {
  const { workspace, brands, accounts, update } = useWorkspace();
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const editHeading = useRef<HTMLHeadingElement | null>(null);
  useDocumentTitle(workspace.name);
  const { refresh: refreshVentures } = useVenture();

  return (
    <>
      <dl className="details panel">
        <dt>Status</dt>
        <dd>{STATUS_LABELS[workspace.status]}</dd>
        <dt>Time zone</dt>
        <dd>{workspace.timezone}</dd>
        <dt>Description</dt>
        <dd>{workspace.description === '' ? 'No description.' : workspace.description}</dd>
      </dl>

      {workspace.canManage && !editing && (
        <p className="actions">
          <button
            type="button"
            ref={editButton}
            className="secondary"
            onClick={() => {
              setSaved(false);
              setEditing(true);
              // The form appears after this render: move focus to its heading.
              setTimeout(() => editHeading.current?.focus(), 0);
            }}
          >
            Edit venture
          </button>
        </p>
      )}
      {workspace.canManage && editing && (
        <section className="panel" aria-labelledby="edit-workspace-heading">
          <h2 id="edit-workspace-heading" tabIndex={-1} ref={editHeading}>
            Edit venture
          </h2>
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
              // The switcher in the top bar shows the venture's name.
              refreshVentures();
              setSaved(true);
            }}
          />
          <p className="actions">
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setTimeout(() => editButton.current?.focus(), 0);
              }}
            >
              Close
            </button>
          </p>
        </section>
      )}

      <BrandsSection
        workspaceId={workspace.id}
        brands={brands}
        accounts={accounts}
        canManage={workspace.canManage}
        onChange={(change) =>
          update((previous) => ({ ...previous, brands: change(previous.brands) }))
        }
      />
    </>
  );
}
