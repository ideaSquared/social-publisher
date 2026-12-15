import { useCallback, useId } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PLATFORM_RULES, formatAccountName } from '@sp/contracts';
import type { AccountListItemDto } from '@sp/contracts';
import { listAllAccounts } from '../api/client.js';
import { ConnectionChip } from '../components/AccountsSection.js';
import { VentureNote } from '../components/VentureNote.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';
import { useVenture } from '../venture.js';

const NEEDS_ATTENTION = 'needs_attention';

/** Every social account of every venture, or of the chosen venture, in one table. */
export function AccountsPage() {
  useDocumentTitle('Accounts');
  const { venture } = useVenture();
  const managesOrganisation = useManagedOrganisations().length > 0;
  const [searchParams, setSearchParams] = useSearchParams();
  const showId = useId();
  const status = searchParams.get('status') === NEEDS_ATTENTION ? NEEDS_ATTENTION : '';

  const setStatus = (value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value === '') next.delete('status');
    else next.set('status', value);
    setSearchParams(next);
  };

  return (
    <>
      <h1>Accounts</h1>
      <VentureNote />
      <ul className="link-list">
        {managesOrganisation && (
          <li>
            <Link to="/accounts/meta">Connect Instagram and Facebook</Link>
          </li>
        )}
        <li>
          <Link to="/accounts/add">Add accounts from a list</Link>
        </li>
      </ul>
      <p>
        Single accounts, profile addresses and Discord webhooks are managed on each venture&apos;s
        page for now.
      </p>
      <div className="list-filters" role="group" aria-label="Filter accounts">
        <div className="calendar-filter">
          <label htmlFor={showId}>Show</label>
          <select id={showId} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All accounts</option>
            <option value={NEEDS_ATTENTION}>Reconnection needed</option>
          </select>
        </div>
      </div>
      <AccountTable
        key={venture?.id ?? ''}
        workspaceId={venture?.id}
        ventureName={venture?.name}
        needsAttentionOnly={status === NEEDS_ATTENTION}
        onShowAll={() => setStatus('')}
      />
    </>
  );
}

function AccountTable({
  workspaceId,
  ventureName,
  needsAttentionOnly,
  onShowAll,
}: {
  readonly workspaceId: string | undefined;
  readonly ventureName: string | undefined;
  readonly needsAttentionOnly: boolean;
  readonly onShowAll: () => void;
}) {
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listAllAccounts(workspaceId, signal), [workspaceId]),
  );
  if (state.status === 'loading') return <p role="status">Loading accounts.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  const accounts = needsAttentionOnly
    ? state.data.filter((account) => account.connectionStatus === 'needs_attention')
    : state.data;
  if (accounts.length === 0) {
    const where = ventureName === undefined ? 'any venture' : ventureName;
    return (
      <div className="empty">
        <p>
          {needsAttentionOnly
            ? `No accounts need reconnection in ${where}.`
            : ventureName === undefined
              ? 'There are no accounts yet.'
              : `${ventureName} has no accounts yet.`}
        </p>
        {needsAttentionOnly && (
          <button type="button" onClick={onShowAll}>
            Show all accounts
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="table-scroll" role="region" aria-label="Accounts table" tabIndex={0}>
      <table className="data-table accounts-table">
        <thead>
          <tr>
            <th scope="col">Venture</th>
            <th scope="col">Brand</th>
            <th scope="col">Platform</th>
            <th scope="col">Account</th>
            <th scope="col">How it posts</th>
            <th scope="col">Status</th>
            <th scope="col">
              <span className="visually-hidden">Manage</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((account) => (
            <AccountRow key={account.id} account={account} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AccountRow({ account }: { readonly account: AccountListItemDto }) {
  const name = formatAccountName(account.platform, account.handle);
  const href = `/ventures/${encodeURIComponent(account.workspaceId)}#account-${encodeURIComponent(account.id)}`;
  return (
    <tr>
      <th scope="row">
        {account.workspaceName}
      </th>
      <td>{account.brandName}</td>
      <td>{PLATFORM_RULES[account.platform].label}</td>
      <td>{name}</td>
      <td>
        {account.publishMode === 'automatic' ? 'The app posts' : 'You post by hand'}
      </td>
      <td>
        <ConnectionChip status={account.connectionStatus} />
      </td>
      <td>
        <Link to={href}>
          Manage<span className="visually-hidden"> {PLATFORM_RULES[account.platform].label} {name}</span>
        </Link>
      </td>
    </tr>
  );
}
