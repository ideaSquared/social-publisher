import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PLATFORM_RULES, formatAccountName, formatPlatformAccount } from '@sp/contracts';
import type { AccountListItemDto, SocialAccountDto } from '@sp/contracts';
import { listAllAccounts, tiktokStartUrl } from '../api/client.js';
import {
  AccountPanel,
  AddAccountForm,
  ConnectionChip,
  PostedByHandChip,
} from '../components/AccountControls.js';
import { AccountTests, isTestable, lastTestedText } from '../components/AccountTests.js';
import { TiktokResultNotice } from '../components/TiktokControls.js';
import { VentureNote } from '../components/VentureNote.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import type { Resource } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';
import { useVenture } from '../venture.js';

const NEEDS_ATTENTION = 'needs_attention';

/** Every social account of every venture, or of the chosen venture, in one table. */
export function AccountsPage() {
  useDocumentTitle('Accounts');
  const { venture } = useVenture();
  return (
    <>
      <h1>Accounts</h1>
      <TiktokResultNotice />
      <VentureNote />
      <AccountsBody key={venture?.id ?? ''} />
    </>
  );
}

function AccountsBody() {
  const { venture, ventures } = useVenture();
  const workspaceId = venture?.id;
  const managesOrganisation = useManagedOrganisations().length > 0;
  const [searchParams, setSearchParams] = useSearchParams();
  const showId = useId();
  const status = searchParams.get('status') === NEEDS_ATTENTION ? NEEDS_ATTENTION : '';
  const openId = searchParams.get('account') ?? undefined;
  const [adding, setAdding] = useState(searchParams.get('add') === '1');
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const noticeRef = useRef<HTMLParagraphElement | null>(null);
  const previousOpen = useRef<string | undefined>(undefined);
  // Bumped when a connection test ends, so each row's "last tested" is read again.
  const [reload, setReload] = useState(0);
  const { state, update } = useResource(
    useCallback(
      (signal: AbortSignal) => listAllAccounts(workspaceId, signal),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [workspaceId, reload],
    ),
  );
  const [testRequest, setTestRequest] = useState<readonly AccountListItemDto[] | undefined>(
    undefined,
  );
  const canManageWorkspace = useCallback(
    (id: string): boolean => ventures.find((candidate) => candidate.id === id)?.canManage ?? false,
    [ventures],
  );
  const testable =
    state.status === 'ready'
      ? state.data.filter((account) => isTestable(account, canManageWorkspace(account.workspaceId)))
      : [];
  const [tiktokOpen, setTiktokOpen] = useState(false);
  const refreshAccounts = () => setReload((value) => value + 1);
  const closeRequest = () => setTestRequest(undefined);
  const [lookup, setLookup] = useState<
    { readonly id: string; readonly account: AccountListItemDto | undefined } | undefined
  >(undefined);
  const managed = ventures.filter((candidate) => candidate.canManage);

  const setParam = (name: string, value: string | undefined): void => {
    const next = new URLSearchParams(searchParams);
    if (value === undefined || value === '') next.delete(name);
    else next.set(name, value);
    setSearchParams(next);
  };

  // An account in the address that the list does not hold (another venture): look it up.
  const loadedIds = state.status === 'ready' ? state.data.map((account) => account.id) : undefined;
  const needsLookup =
    openId !== undefined &&
    loadedIds !== undefined &&
    !loadedIds.includes(openId) &&
    lookup?.id !== openId;
  useEffect(() => {
    if (!needsLookup || openId === undefined) return;
    const controller = new AbortController();
    listAllAccounts(undefined, controller.signal).then(
      (all) => {
        if (!controller.signal.aborted) {
          setLookup({ id: openId, account: all.find((account) => account.id === openId) });
        }
      },
      () => {
        if (!controller.signal.aborted) setLookup({ id: openId, account: undefined });
      },
    );
    return () => controller.abort();
  }, [needsLookup, openId]);

  // Closing the panel returns focus to the button that opened it.
  useEffect(() => {
    const was = previousOpen.current;
    previousOpen.current = openId;
    if (was !== undefined && openId === undefined) {
      (document.getElementById(`manage-${was}`) ?? noticeRef.current)?.focus();
    }
  }, [openId]);

  const setStatus = (value: string): void => setParam('status', value);

  const open: AccountListItemDto | undefined =
    openId === undefined
      ? undefined
      : ((state.status === 'ready'
          ? state.data.find((account) => account.id === openId)
          : undefined) ?? (lookup?.id === openId ? lookup.account : undefined));

  const replaceAccount = (updated: SocialAccountDto): void => {
    update((list) =>
      list.map((account) => (account.id === updated.id ? { ...account, ...updated } : account)),
    );
    if (lookup?.account?.id === updated.id) {
      setLookup({ id: lookup.id, account: { ...lookup.account, ...updated } });
    }
  };

  const rows =
    state.status === 'ready' && status === NEEDS_ATTENTION
      ? state.data.filter((account) => account.connectionStatus === 'needs_attention')
      : state.status === 'ready'
        ? state.data
        : [];
  const openInRows = open !== undefined && rows.some((account) => account.id === open.id);
  const otherVenture =
    open !== undefined && venture !== undefined && open.workspaceId !== venture.id
      ? `This account is in ${open.workspaceName}, not in ${venture.name}, the venture you chose.`
      : undefined;

  const panel =
    open === undefined ? null : (
      <AccountPanel
        key={open.id}
        account={open}
        canManage={
          ventures.find((candidate) => candidate.id === open.workspaceId)?.canManage ?? false
        }
        managesOrganisation={managesOrganisation}
        note={otherVenture}
        onUpdated={replaceAccount}
        onTest={
          isTestable(open, canManageWorkspace(open.workspaceId))
            ? () => setTestRequest([open])
            : undefined
        }
        onDeleted={() => {
          const name = formatPlatformAccount(open.platform, open.handle);
          update((list) => list.filter((account) => account.id !== open.id));
          setLookup(undefined);
          setNotice(`Account ${name} deleted.`);
          setParam('account', undefined);
        }}
        onClose={() => setParam('account', undefined)}
      />
    );

  return (
    <>
      <div className="actions">
        {managed.length > 0 && (
          <button
            type="button"
            ref={addButton}
            className="secondary"
            aria-expanded={adding}
            onClick={() => {
              setNotice(undefined);
              setAdding(true);
            }}
          >
            Add an account
          </button>
        )}
        <Link className="button" to="/accounts/add">
          Add accounts from a list
        </Link>
        {testable.length > 0 && (
          <button type="button" onClick={() => setTestRequest(testable)}>
            Test all connected accounts
          </button>
        )}
        {managesOrganisation && (
          <Link className="button" to="/accounts/meta">
            Connect Meta
          </Link>
        )}
        <button type="button" aria-expanded={tiktokOpen} onClick={() => setTiktokOpen(!tiktokOpen)}>
          Connect TikTok
        </button>
      </div>
      {tiktokOpen && (
        <TiktokSetup
          accounts={
            state.status === 'ready'
              ? state.data.filter((account) => account.platform === 'tiktok')
              : []
          }
          loading={state.status !== 'ready'}
          canManage={canManageWorkspace}
          canAdd={managed.length > 0}
          onAdd={() => {
            setTiktokOpen(false);
            setAdding(true);
          }}
          onClose={() => setTiktokOpen(false)}
        />
      )}
      {notice !== undefined && (
        <p role="status" tabIndex={-1} ref={noticeRef}>
          {notice}
        </p>
      )}
      <AccountTests
        workspaceId={workspaceId}
        request={testRequest}
        canManageWorkspace={canManageWorkspace}
        onCancelRequest={closeRequest}
        onStarted={closeRequest}
        onChanged={refreshAccounts}
      />
      {adding && (
        <AddAccountForm
          ventures={managed}
          initialVentureId={
            managed.some((item) => item.id === venture?.id)
              ? (venture?.id ?? '')
              : managed.length === 1
                ? (managed[0]?.id ?? '')
                : ''
          }
          onAdded={(account, ventureName) => {
            if (workspaceId === undefined || workspaceId === account.workspaceId) {
              update((list) => [...list, { ...account, workspaceName: ventureName }]);
            }
          }}
          onClose={() => {
            setAdding(false);
            addButton.current?.focus();
          }}
        />
      )}
      <div className="list-filters" role="group" aria-label="Filter accounts">
        <div className="calendar-filter">
          <label htmlFor={showId}>Show</label>
          <select id={showId} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All accounts</option>
            <option value={NEEDS_ATTENTION}>Reconnection needed</option>
          </select>
        </div>
      </div>
      {openId !== undefined && open === undefined && lookup?.id === openId && (
        <p role="status">This account does not exist, or you do not have access to it.</p>
      )}
      {!openInRows && panel}
      <AccountTable
        state={state}
        rows={rows}
        openId={openId}
        panel={openInRows ? panel : null}
        ventureName={venture?.name}
        needsAttentionOnly={status === NEEDS_ATTENTION}
        canTest={(account) => isTestable(account, canManageWorkspace(account.workspaceId))}
        onTest={(account) => setTestRequest([account])}
        onShowAll={() => setStatus('')}
        onToggle={(id) => setParam('account', id === openId ? undefined : id)}
      />
    </>
  );
}

function AccountTable({
  state,
  rows,
  openId,
  panel,
  ventureName,
  needsAttentionOnly,
  canTest,
  onTest,
  onShowAll,
  onToggle,
}: {
  readonly state: Resource<readonly AccountListItemDto[]>;
  readonly rows: readonly AccountListItemDto[];
  readonly openId: string | undefined;
  readonly panel: ReactNode;
  readonly ventureName: string | undefined;
  readonly needsAttentionOnly: boolean;
  readonly canTest: (account: AccountListItemDto) => boolean;
  readonly onTest: (account: AccountListItemDto) => void;
  readonly onShowAll: () => void;
  readonly onToggle: (id: string) => void;
}) {
  if (state.status === 'loading') return <p role="status">Loading accounts.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  const accounts = rows;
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
      <table className="data-table accounts-table" role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">
              Venture
            </th>
            <th scope="col" role="columnheader">
              Brand
            </th>
            <th scope="col" role="columnheader">
              Platform
            </th>
            <th scope="col" role="columnheader">
              Account
            </th>
            <th scope="col" role="columnheader">
              How it posts
            </th>
            <th scope="col" role="columnheader">
              Status
            </th>
            <th scope="col" role="columnheader">
              Last tested
            </th>
            <th scope="col" role="columnheader">
              <span className="visually-hidden">Manage</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {accounts.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              isOpen={account.id === openId}
              panel={account.id === openId ? panel : null}
              canTest={canTest(account)}
              onTest={onTest}
              onToggle={onToggle}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AccountRow({
  account,
  isOpen,
  panel,
  canTest,
  onTest,
  onToggle,
}: {
  readonly account: AccountListItemDto;
  readonly isOpen: boolean;
  readonly panel: ReactNode;
  readonly canTest: boolean;
  readonly onTest: (account: AccountListItemDto) => void;
  readonly onToggle: (id: string) => void;
}) {
  const name = formatAccountName(account.platform, account.handle);
  return (
    <>
      <tr role="row">
        <th scope="row" role="rowheader" data-label="Venture">
          {account.workspaceName}
        </th>
        <td role="cell" data-label="Brand">
          {account.brandName}
        </td>
        <td role="cell" data-label="Platform">
          {PLATFORM_RULES[account.platform].label}
        </td>
        <td role="cell" data-label="Account">
          {name}
        </td>
        <td role="cell" data-label="How it posts">
          {account.publishMode === 'automatic' ? 'The app posts' : 'You post by hand'}
        </td>
        <td role="cell" data-label="Status">
          {account.publishMode === 'manual' ? (
            <PostedByHandChip />
          ) : (
            <ConnectionChip status={account.connectionStatus} />
          )}
        </td>
        <td role="cell" data-label="Last tested">
          {lastTestedText(account)}
        </td>
        <td role="cell">
          {canTest && (
            <>
              <button
                type="button"
                id={`test-${account.id}`}
                aria-label={`Test ${PLATFORM_RULES[account.platform].label} ${name}`}
                onClick={() => onTest(account)}
              >
                Test
              </button>{' '}
            </>
          )}
          <button
            type="button"
            id={`manage-${account.id}`}
            aria-expanded={isOpen}
            aria-label={`Manage ${PLATFORM_RULES[account.platform].label} ${name}`}
            onClick={() => onToggle(account.id)}
          >
            Manage
          </button>
        </td>
      </tr>
      {isOpen && panel !== null && (
        <tr className="account-panel-row" role="row">
          <td colSpan={8} role="cell">
            {panel}
          </td>
        </tr>
      )}
    </>
  );
}

/** Where TikTok is connected: every TikTok account in the list, with its state and its button. */
function TiktokSetup({
  accounts,
  loading,
  canManage,
  canAdd,
  onAdd,
  onClose,
}: {
  readonly accounts: readonly AccountListItemDto[];
  readonly loading: boolean;
  readonly canManage: (workspaceId: string) => boolean;
  readonly canAdd: boolean;
  readonly onAdd: () => void;
  readonly onClose: () => void;
}) {
  const headingId = useId();
  return (
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId}>Connect TikTok</h2>
      <p>
        Each TikTok account is connected with its own TikTok login. Before you press Connect, log in
        to TikTok in this browser as the account you are connecting.
      </p>
      {loading && <p role="status">Loading the accounts.</p>}
      {!loading && accounts.length === 0 && (
        <>
          <p>
            No TikTok account has been added to the app yet. Add the account first (platform:
            TikTok), then come back here to connect it.
          </p>
          {canAdd && (
            <div className="actions">
              <button type="button" className="secondary" onClick={onAdd}>
                Add an account
              </button>
            </div>
          )}
        </>
      )}
      {accounts.length > 0 && (
        <ul>
          {accounts.map((account) => {
            const name = `${formatPlatformAccount(account.platform, account.handle)} (${account.workspaceName})`;
            const connected = account.tiktok !== null && account.tiktok.state === 'connected';
            return (
              <li key={account.id}>
                {name}:{' '}
                {account.tiktok === null
                  ? 'not connected.'
                  : connected
                    ? 'connected.'
                    : 'has to be connected again.'}{' '}
                {canManage(account.workspaceId) ? (
                  <a
                    href={tiktokStartUrl(account.id)}
                    aria-label={`${account.tiktok === null ? 'Connect' : 'Reconnect'} TikTok for ${name}`}
                  >
                    {account.tiktok === null ? 'Connect TikTok' : 'Reconnect TikTok'}
                  </a>
                ) : (
                  'You cannot manage this venture, so you cannot connect it.'
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="actions">
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}
