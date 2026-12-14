import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  InstagramAccountDto,
  InstagramOverviewDto,
  InstagramWorkspaceOptionDto,
} from '@sp/contracts';
import { formatAccountName } from '@sp/contracts';
import {
  assignInstagramAccount,
  disconnectInstagram,
  getInstagramOverview,
  metaStartUrl,
  refreshInstagramAccounts,
  toApiError,
  unassignInstagramAccount,
} from '../api/client.js';
import { ConnectionChip } from '../components/AccountsSection.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { MetaResultNotice } from '../components/MetaResultNotice.js';
import { formatUtcDate } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';

export function InstagramAccountsPage() {
  useDocumentTitle('Instagram accounts');
  const organisation = useManagedOrganisations()[0];
  return (
    <>
      <h1>Instagram accounts</h1>
      <MetaResultNotice />
      {organisation === undefined ? (
        <p>Only an organisation owner or admin can connect Instagram and assign its accounts.</p>
      ) : (
        <InstagramAccounts key={organisation.id} organisationId={organisation.id} />
      )}
    </>
  );
}

function ErrorLine({ children }: { readonly children: ReactNode }) {
  return (
    <p className="form-error" role="alert">
      <span className="error-prefix">Error: </span>
      {children}
    </p>
  );
}

function InstagramAccounts({ organisationId }: { readonly organisationId: string }) {
  const { state, update } = useResource(
    useCallback(
      (signal: AbortSignal) => getInstagramOverview(organisationId, signal),
      [organisationId],
    ),
  );
  if (state.status === 'loading') return <p role="status">Loading Instagram accounts.</p>;
  if (state.status === 'error') return <ErrorLine>{state.error.message}</ErrorLine>;
  const overview = state.data;
  const replace = (next: InstagramOverviewDto) => update(() => next);
  return (
    <>
      <LoginPanel overview={overview} onChange={replace} />
      <AccountsPanel
        overview={overview}
        onAccountChange={(account) =>
          update((current) => ({
            ...current,
            accounts: current.accounts.map((item) => (item.id === account.id ? account : item)),
          }))
        }
      />
    </>
  );
}

const STATE_SENTENCES = {
  connected: 'Instagram is connected.',
  needs_attention:
    'Meta no longer accepts this login, or it has expired. Reconnect to publish to the accounts below.',
  not_connected: 'Instagram is not connected.',
} as const;

function LoginPanel({
  overview,
  onChange,
}: {
  readonly overview: InstagramOverviewDto;
  readonly onChange: (overview: InstagramOverviewDto) => void;
}) {
  const { connection, organisationId } = overview;
  const state = connection?.state ?? 'not_connected';
  const [pending, setPending] = useState<'refresh' | 'disconnect' | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const disconnectButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const assigned = overview.accounts.filter((account) => account.assignment !== null).length;

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancelButton.current?.focus();
      else disconnectButton.current?.focus();
      previous.current = confirming;
    }
  }, [confirming]);

  async function run(kind: 'refresh' | 'disconnect') {
    setPending(kind);
    setError(undefined);
    try {
      const next =
        kind === 'refresh'
          ? await refreshInstagramAccounts(organisationId)
          : await disconnectInstagram(organisationId);
      onChange(next);
      setConfirming(false);
    } catch (failure) {
      setError(toApiError(failure).message);
      if (kind === 'refresh') {
        // A refused refresh can change what the server records, such as marking the login as
        // needing to be made again. Read the page again so it does not show the old state.
        try {
          onChange(await getInstagramOverview(organisationId));
        } catch {
          // Keep the error above. The page is read again on the next visit.
        }
      }
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className="panel" aria-labelledby="instagram-login-heading">
      <h2 id="instagram-login-heading">Instagram login</h2>
      <p>
        One Meta login covers every Instagram account below, for all workspaces. Accounts are
        assigned to workspaces and brands in the table.
      </p>
      <dl className="details">
        <dt>Status</dt>
        <dd>
          <ConnectionChip status={state} />
        </dd>
        {connection !== null && state === 'connected' && (
          <>
            <dt>Expires</dt>
            <dd>
              {connection.expiresAt === null
                ? 'Meta did not give an expiry date.'
                : formatUtcDate(connection.expiresAt)}
            </dd>
          </>
        )}
        {connection !== null && connection.refreshedAt !== null && (
          <>
            <dt>Accounts read from Meta</dt>
            <dd>{formatUtcDate(connection.refreshedAt)}</dd>
          </>
        )}
      </dl>
      <p>{STATE_SENTENCES[state]}</p>
      {state === 'not_connected' && connection !== null && (
        <p>
          The stored login was deleted. Assignments are kept, and publishing resumes when you
          connect again.
        </p>
      )}
      {error !== undefined && <ErrorLine>{error}</ErrorLine>}
      {!confirming && (
        <div className="actions">
          {state === 'connected' ? (
            <>
              <button
                type="button"
                className="primary"
                disabled={pending !== undefined}
                onClick={() => {
                  void run('refresh');
                }}
              >
                Refresh accounts
              </button>
              <a className="button" href={metaStartUrl(organisationId)}>
                Reconnect Instagram
              </a>
            </>
          ) : (
            <a className="button primary" href={metaStartUrl(organisationId)}>
              {state === 'needs_attention' ? 'Reconnect Instagram' : 'Connect Instagram'}
            </a>
          )}
          {state !== 'not_connected' && (
            <button
              type="button"
              ref={disconnectButton}
              disabled={pending !== undefined}
              onClick={() => setConfirming(true)}
            >
              Disconnect
            </button>
          )}
        </div>
      )}
      {confirming && (
        <ConfirmAction
          groupLabel="Confirm disconnecting Instagram"
          question={`Disconnect Instagram? This deletes the stored login and stops publishing for all ${assigned === 1 ? '1 assigned account' : `${assigned} assigned accounts`} on it. Their assignments are kept, and publishing resumes when you connect again.`}
          confirmLabel="Confirm disconnect"
          pending={pending === 'disconnect'}
          cancelRef={cancelButton}
          onConfirm={() => {
            void run('disconnect');
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  );
}

function AccountsPanel({
  overview,
  onAccountChange,
}: {
  readonly overview: InstagramOverviewDto;
  readonly onAccountChange: (account: InstagramAccountDto) => void;
}) {
  return (
    <section className="panel" aria-labelledby="instagram-accounts-heading">
      <h2 id="instagram-accounts-heading">Accounts from Meta</h2>
      {overview.connection === null ? (
        <p>No accounts yet. Connect Instagram to list the accounts Meta shares.</p>
      ) : overview.accounts.length === 0 ? (
        <p>Meta has not returned any Instagram accounts.</p>
      ) : (
        <>
          <p className="hint">
            Choose a workspace and brand for each account you want to publish to, then save. Use
            &quot;Do not use&quot; for accounts that should not be used by any workspace. An account
            with scheduled posts cannot be moved or unassigned.
          </p>
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Instagram account</th>
                  <th scope="col">Used by</th>
                  <th scope="col">Assign to</th>
                </tr>
              </thead>
              <tbody>
                {overview.accounts.map((account) => (
                  <AccountRow
                    key={account.id}
                    organisationId={overview.organisationId}
                    workspaces={overview.workspaces}
                    account={account}
                    onChange={onAccountChange}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function AccountRow({
  organisationId,
  workspaces,
  account,
  onChange,
}: {
  readonly organisationId: string;
  readonly workspaces: readonly InstagramWorkspaceOptionDto[];
  readonly account: InstagramAccountDto;
  readonly onChange: (account: InstagramAccountDto) => void;
}) {
  const { assignment } = account;
  const [workspaceId, setWorkspaceId] = useState(assignment?.workspaceId ?? '');
  const [brandId, setBrandId] = useState(assignment?.brandId ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const brands = workspaces.find((workspace) => workspace.id === workspaceId)?.brands ?? [];
  const unchanged = assignment?.workspaceId === workspaceId && assignment.brandId === brandId;
  const handle = formatAccountName('instagram', account.username);

  async function send(action: () => Promise<InstagramAccountDto>, message: string) {
    setPending(true);
    setError(undefined);
    setSaved(undefined);
    try {
      const next = await action();
      onChange(next);
      setWorkspaceId(next.assignment?.workspaceId ?? '');
      setBrandId(next.assignment?.brandId ?? '');
      setSaved(message);
    } catch (failure) {
      setError(toApiError(failure).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <tr>
      <th scope="row">
        <span className="item-name">{handle}</span>
        {!account.available && (
          <span className="hint">
            {' '}
            No longer available from Meta
            {account.unavailableSince !== null &&
              ` since ${formatUtcDate(account.unavailableSince)}`}
            .
          </span>
        )}
      </th>
      <td>
        {assignment === null ? (
          'Not used'
        ) : (
          <>
            {assignment.workspaceName}, {assignment.brandName} <br />
            <ConnectionChip status={assignment.connectionStatus} />
          </>
        )}
      </td>
      <td>
        <div className="assign-controls">
          <label>
            <span className="visually-hidden">Workspace for {handle}</span>
            <select
              value={workspaceId}
              disabled={pending}
              onChange={(event) => {
                setWorkspaceId(event.target.value);
                setBrandId('');
                setSaved(undefined);
              }}
            >
              <option value="">Choose a workspace</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="visually-hidden">Brand for {handle}</span>
            <select
              value={brandId}
              disabled={pending || workspaceId === ''}
              onChange={(event) => {
                setBrandId(event.target.value);
                setSaved(undefined);
              }}
            >
              <option value="">Choose a brand</option>
              {brands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.name}
                </option>
              ))}
            </select>
          </label>
          <div className="actions">
            <button
              type="button"
              className="primary"
              aria-label={`Save assignment for ${handle}`}
              disabled={
                pending || workspaceId === '' || brandId === '' || unchanged || !account.available
              }
              onClick={() => {
                void send(
                  () =>
                    assignInstagramAccount(organisationId, account.id, { workspaceId, brandId }),
                  `${handle} saved.`,
                );
              }}
            >
              Save
            </button>
            {assignment !== null && (
              <button
                type="button"
                aria-label={`Do not use ${handle}`}
                disabled={pending}
                onClick={() => {
                  void send(
                    () => unassignInstagramAccount(organisationId, account.id),
                    `${handle} is not used by any workspace.`,
                  );
                }}
              >
                Do not use
              </button>
            )}
          </div>
          {error !== undefined && <ErrorLine>{error}</ErrorLine>}
          {saved !== undefined && <p role="status">{saved}</p>}
        </div>
      </td>
    </tr>
  );
}
