import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { updateWorkspaceRequestSchema } from '@sp/contracts';
import { updateWorkspace } from '../api/client.js';
import { BrandsSection } from '../components/BrandsSection.js';
import { STATUS_LABELS, WORKSPACE_LABELS, WorkspaceForm } from '../components/WorkspaceForm.js';
import { useWorkspace } from '../components/WorkspaceData.js';
import { validateWith } from '../forms.js';
import { useDocumentTitle } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';
import { useVenture } from '../venture.js';

/** A venture's page: its details, brands and their social accounts. */
export function WorkspaceDetailPage() {
  const { workspace, brands, accounts, update } = useWorkspace();
  const [saved, setSaved] = useState(false);
  useDocumentTitle(workspace.name);
  const { refresh: refreshVentures } = useVenture();
  const { hash } = useLocation();
  // An address ending in #account-<id> points at one account: bring it into view.
  useEffect(() => {
    if (!hash.startsWith('#account-')) return;
    const element = document.getElementById(hash.slice(1));
    if (element === null) return;
    if (typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'start' });
    element.focus();
  }, [hash]);
  const managesOrganisation = useManagedOrganisations().some(
    (organisation) => organisation.id === workspace.organisationId,
  );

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

      {workspace.canManage && (
        <section className="panel" aria-labelledby="edit-workspace-heading">
          <h2 id="edit-workspace-heading">Edit venture</h2>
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
        </section>
      )}

      {managesOrganisation && (
        <p>
          Instagram accounts and Facebook Pages are connected and assigned to ventures on the{' '}
          <Link to="/accounts/meta">Instagram and Facebook connection</Link> page.
        </p>
      )}

      {workspace.canManage && (
        <p>
          Have a list of accounts in a spreadsheet?{' '}
          <Link to="/accounts/add">Add accounts from a list</Link>.
        </p>
      )}

      <BrandsSection
        workspaceId={workspace.id}
        brands={brands}
        accounts={accounts}
        canManage={workspace.canManage}
        onChange={(change) =>
          update((previous) => ({ ...previous, brands: change(previous.brands) }))
        }
        onAccountsChange={(change) =>
          update((previous) => ({ ...previous, accounts: change(previous.accounts) }))
        }
      />
    </>
  );
}
