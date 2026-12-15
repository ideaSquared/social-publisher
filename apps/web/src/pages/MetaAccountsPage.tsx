import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  FacebookPageDto,
  InstagramDeleteState,
  InstagramAccountDto,
  MetaAssignmentDto,
  MetaOverviewDto,
  MetaWorkspaceOptionDto,
} from '@sp/contracts';
import { formatAccountName } from '@sp/contracts';
import {
  assignFacebookPage,
  assignInstagramAccount,
  disconnectMeta,
  getMetaOverview,
  metaStartUrl,
  refreshMetaAccounts,
  toApiError,
  unassignFacebookPage,
  unassignInstagramAccount,
} from '../api/client.js';
import { ConnectionChip } from '../components/AccountControls.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { MetaResultNotice } from '../components/MetaResultNotice.js';
import { formatUtcDate } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';

const INSTAGRAM_DELETION_SENTENCES: Readonly<Record<InstagramDeleteState, string>> = {
  unknown: 'Not tried yet. The app will try, and if Instagram refuses you delete the post there.',
  works: 'Works. The app deleted an Instagram post with this login.',
  refused:
    'Refused. Add instagram_manage_contents to the Meta login configuration, then reconnect. Until then you delete Instagram posts there and mark them as deleted here.',
};

export function MetaAccountsPage() {
  useDocumentTitle('Instagram and Facebook connection');
  const organisation = useManagedOrganisations()[0];
  return (
    <>
      <h1>Instagram and Facebook connection</h1>
      <MetaResultNotice />
      {organisation === undefined ? (
        <p>
          Only an organisation owner or admin can connect Meta and assign its Instagram accounts and
          Facebook Pages.
        </p>
      ) : (
        <MetaAccounts key={organisation.id} organisationId={organisation.id} />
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

function MetaAccounts({ organisationId }: { readonly organisationId: string }) {
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => getMetaOverview(organisationId, signal), [organisationId]),
  );
  if (state.status === 'loading')
    return <p role="status">Loading the Instagram and Facebook connection.</p>;
  if (state.status === 'error') return <ErrorLine>{state.error.message}</ErrorLine>;
  const overview = state.data;
  const replace = (next: MetaOverviewDto) => update(() => next);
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
      <FacebookPagesPanel
        overview={overview}
        onPageChange={(page) =>
          update((current) => ({
            ...current,
            facebook: {
              ...current.facebook,
              pages: current.facebook.pages.map((item) => (item.id === page.id ? page : item)),
            },
          }))
        }
      />
    </>
  );
}

const STATE_SENTENCES = {
  connected: 'Meta is connected.',
  needs_attention:
    'Meta no longer accepts this login, or it has expired. Reconnect to publish to the accounts below.',
  not_connected: 'Meta is not connected.',
} as const;

function LoginPanel({
  overview,
  onChange,
}: {
  readonly overview: MetaOverviewDto;
  readonly onChange: (overview: MetaOverviewDto) => void;
}) {
  const { connection, organisationId } = overview;
  const state = connection?.state ?? 'not_connected';
  const [pending, setPending] = useState<'refresh' | 'disconnect' | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const disconnectButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const assigned =
    overview.accounts.filter((account) => account.assignment !== null).length +
    overview.facebook.pages.filter((page) => page.assignment !== null).length;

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
          ? await refreshMetaAccounts(organisationId)
          : await disconnectMeta(organisationId);
      onChange(next);
      setConfirming(false);
    } catch (failure) {
      setError(toApiError(failure).message);
      if (kind === 'refresh') {
        // A refused refresh can change what the server records, such as marking the login as
        // needing to be made again. Read the page again so it does not show the old state.
        try {
          onChange(await getMetaOverview(organisationId));
        } catch {
          // Keep the error above. The page is read again on the next visit.
        }
      }
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className="panel" aria-labelledby="meta-login-heading">
      <h2 id="meta-login-heading">Meta login</h2>
      <p>
        One Meta login covers every Instagram account and Facebook Page below, for all ventures.
        Each one is assigned to a venture and brand in its table.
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
        {connection !== null && state === 'connected' && (
          <>
            <dt>Deleting Instagram posts</dt>
            <dd>{INSTAGRAM_DELETION_SENTENCES[connection.instagramDeletion]}</dd>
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
                className="secondary"
                disabled={pending !== undefined}
                onClick={() => {
                  void run('refresh');
                }}
              >
                Refresh accounts
              </button>
              <a className="button" href={metaStartUrl(organisationId)}>
                Reconnect Meta
              </a>
            </>
          ) : (
            <a className="button secondary" href={metaStartUrl(organisationId)}>
              {state === 'needs_attention' ? 'Reconnect Meta' : 'Connect Meta'}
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
          groupLabel="Confirm disconnecting Meta"
          question={`Disconnect Meta? This deletes the stored login and stops publishing for all ${assigned === 1 ? '1 assigned account' : `${assigned} assigned accounts`} on it. Their assignments are kept, and publishing resumes when you connect again.`}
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
  readonly overview: MetaOverviewDto;
  readonly onAccountChange: (account: InstagramAccountDto) => void;
}) {
  return (
    <section className="panel" aria-labelledby="instagram-accounts-heading">
      <h2 id="instagram-accounts-heading">Instagram accounts</h2>
      {overview.connection === null ? (
        <p>No accounts yet. Connect Meta to list the accounts it shares.</p>
      ) : overview.accounts.length === 0 ? (
        <p>Meta has not returned any Instagram accounts.</p>
      ) : (
        <>
          <p className="hint">
            Choose a venture and brand for each account you want to publish to, then save. Use
            &quot;Do not use&quot; for accounts that should not be used by any venture. An account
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
                  <AssignmentRow
                    key={account.id}
                    workspaces={overview.workspaces}
                    name={formatAccountName('instagram', account.username)}
                    assignment={account.assignment}
                    available={account.available}
                    unavailableSince={account.unavailableSince}
                    assign={(body) =>
                      assignInstagramAccount(overview.organisationId, account.id, body)
                    }
                    unassign={() => unassignInstagramAccount(overview.organisationId, account.id)}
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

const PAGES_PERMISSIONS = 'pages_manage_posts, pages_read_engagement and pages_show_list';

function FacebookPagesPanel({
  overview,
  onPageChange,
}: {
  readonly overview: MetaOverviewDto;
  readonly onPageChange: (page: FacebookPageDto) => void;
}) {
  const { connection, facebook } = overview;
  return (
    <section className="panel" aria-labelledby="facebook-pages-heading">
      <h2 id="facebook-pages-heading">Facebook Pages</h2>
      {connection === null ? (
        <p>No Pages yet. Connect Meta to list the Pages it shares.</p>
      ) : (
        <>
          <FacebookPagesState state={facebook.state} message={facebook.message} />
          {facebook.pages.length > 0 && (
            <>
              <p className="hint">
                An assigned Page is published to by the app. Choose a venture and brand for each
                Page you want to publish to, then save. If the brand already has a Facebook account
                with the same name, that account is linked. Otherwise one is created. A Facebook
                account that is not linked to a Page is posted to by hand. A Page with scheduled
                posts cannot be moved or unassigned.
              </p>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Facebook Page</th>
                      <th scope="col">Used by</th>
                      <th scope="col">Assign to</th>
                    </tr>
                  </thead>
                  <tbody>
                    {facebook.pages.map((page) => (
                      <AssignmentRow
                        key={page.id}
                        workspaces={overview.workspaces}
                        name={formatAccountName('facebook', page.name)}
                        detail={<PageDetail page={page} />}
                        assignment={page.assignment}
                        available={page.available}
                        unavailableSince={page.unavailableSince}
                        assign={(body) =>
                          assignFacebookPage(overview.organisationId, page.id, body)
                        }
                        unassign={() => unassignFacebookPage(overview.organisationId, page.id)}
                        onChange={onPageChange}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

function FacebookPagesState({
  state,
  message,
}: {
  readonly state: MetaOverviewDto['facebook']['state'];
  readonly message: string | null;
}) {
  switch (state) {
    case 'not_checked':
      return (
        <p>
          Facebook Pages have not been read yet. Press Refresh accounts to list them. If this stays
          empty, the Meta login may not include the Page permissions.
        </p>
      );
    case 'permission_missing':
      return (
        <div className="form-error" role="alert">
          <p>
            <span className="error-prefix">Error: </span>
            Facebook Pages are not available: the Meta login does not include the Page permissions.
          </p>
          {message !== null && <p>Meta said: {message}</p>}
          <p>
            Add {PAGES_PERMISSIONS} to the login configuration in the Meta app, then press Reconnect
            Meta. Instagram is not affected.
          </p>
        </div>
      );
    case 'error':
      return (
        <div className="form-error" role="alert">
          <p>
            <span className="error-prefix">Error: </span>
            Facebook Pages could not be read from Meta. Press Refresh accounts to try again.
            Instagram is not affected.
          </p>
          {message !== null && <p>Meta said: {message}</p>}
        </div>
      );
    case 'available':
      return null;
  }
}

function PageDetail({ page }: { readonly page: FacebookPageDto }) {
  return (
    <>
      {page.username !== null && <span className="hint"> @{page.username}</span>}
      {page.link !== null && (
        <>
          {' '}
          <a href={page.link} target="_blank" rel="noreferrer noopener">
            Open on Facebook
          </a>
        </>
      )}
    </>
  );
}

/** One row of either table: what Meta returned, where it is used, and the controls to change that. */
function AssignmentRow<
  T extends { readonly id: string; readonly assignment: MetaAssignmentDto | null },
>({
  workspaces,
  name,
  detail,
  assignment,
  available,
  unavailableSince,
  assign,
  unassign,
  onChange,
}: {
  readonly workspaces: readonly MetaWorkspaceOptionDto[];
  /** The account as shown: "@alpha_ig", "Adopt Dont Shop". */
  readonly name: string;
  readonly detail?: ReactNode;
  readonly assignment: MetaAssignmentDto | null;
  readonly available: boolean;
  readonly unavailableSince: string | null;
  readonly assign: (body: { workspaceId: string; brandId: string }) => Promise<T>;
  readonly unassign: () => Promise<T>;
  readonly onChange: (next: T) => void;
}) {
  const [workspaceId, setWorkspaceId] = useState(assignment?.workspaceId ?? '');
  const [brandId, setBrandId] = useState(assignment?.brandId ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const brands = workspaces.find((workspace) => workspace.id === workspaceId)?.brands ?? [];
  const unchanged = assignment?.workspaceId === workspaceId && assignment.brandId === brandId;

  async function send(action: () => Promise<T>, message: string) {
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
        <span className="item-name">{name}</span>
        {detail}
        {!available && (
          <span className="hint">
            {' '}
            No longer available from Meta
            {unavailableSince !== null && ` since ${formatUtcDate(unavailableSince)}`}.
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
            <span className="visually-hidden">Venture for {name}</span>
            <select
              value={workspaceId}
              disabled={pending}
              onChange={(event) => {
                setWorkspaceId(event.target.value);
                setBrandId('');
                setSaved(undefined);
              }}
            >
              <option value="">Choose a venture</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="visually-hidden">Brand for {name}</span>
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
              className="secondary"
              aria-label={`Save assignment for ${name}`}
              disabled={pending || workspaceId === '' || brandId === '' || unchanged || !available}
              onClick={() => {
                void send(() => assign({ workspaceId, brandId }), `${name} saved.`);
              }}
            >
              Save
            </button>
            {assignment !== null && (
              <button
                type="button"
                aria-label={`Do not use ${name}`}
                disabled={pending}
                onClick={() => {
                  void send(unassign, `${name} is not used by any venture.`);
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
