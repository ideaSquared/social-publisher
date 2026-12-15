import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PLATFORM_RULES, formatPlatformAccount, linkedinLoginState } from '@sp/contracts';
import type { AccountListItemDto, Platform, SocialAccountDto } from '@sp/contracts';
import { listAllAccounts, tiktokStartUrl, youtubeStartUrl } from '../api/client.js';
import { AccountPanel, AddAccountForm, isPlatform } from '../components/AccountControls.js';
import { AccountTests, isTestable } from '../components/AccountTests.js';
import { AccountsList, goToTestResults } from '../components/AccountsList.js';
import { TiktokResultNotice } from '../components/TiktokControls.js';
import { YoutubeResultNotice } from '../components/YoutubeControls.js';
import { VentureNote } from '../components/VentureNote.js';
import {
  PLATFORM_ORDER,
  STATE_FILTERS,
  STATE_FILTER_LABELS,
  countAccounts,
  describeAccount,
  groupByVenture,
  isStateFilter,
  matchesState,
  summaryText,
} from '../accountsView.js';
import type { AccountView, StateFilter, ViewContext } from '../accountsView.js';
import { formatUtcDate } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import type { Resource } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';
import { useVenture } from '../venture.js';

const NEEDS_ATTENTION = 'needs_attention';

/** Every social account of every venture, or of the chosen venture, one table per venture. */
export function AccountsPage() {
  useDocumentTitle('Accounts');
  const { venture } = useVenture();
  return (
    <>
      <h1>Accounts</h1>
      <TiktokResultNotice />
      <YoutubeResultNotice />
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
  const platformId = useId();
  const connectionsId = useId();
  const stateParam = searchParams.get('state');
  const stateFilter: StateFilter = isStateFilter(stateParam) ? stateParam : 'all';
  const platformParam = searchParams.get('platform');
  const platformFilter: Platform | '' =
    platformParam !== null && isPlatform(platformParam) ? platformParam : '';
  // Older links (the attention counts on other pages) use ?status=needs_attention.
  const reconnectionOnly = searchParams.get('status') === NEEDS_ATTENTION;
  const openId = searchParams.get('account') ?? undefined;
  const [adding, setAdding] = useState(searchParams.get('add') === '1');
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const noticeRef = useRef<HTMLParagraphElement | null>(null);
  const previousOpen = useRef<string | undefined>(undefined);
  // What to do instead of returning focus to Manage when the panel closes.
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const [testSlot, setTestSlot] = useState<HTMLDivElement | null>(null);
  // The panel was opened by a row's "Add webhook" or "Replace webhook".
  const [openedForForm, setOpenedForForm] = useState(false);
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
  const [youtubeOpen, setYoutubeOpen] = useState(false);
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
      const next = afterClose.current;
      afterClose.current = undefined;
      if (next !== undefined) next();
      else (document.getElementById(`manage-${was}`) ?? noticeRef.current)?.focus();
    }
  }, [openId]);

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

  const now = new Date();
  const linkedinLogins = (state.status === 'ready' ? state.data : []).flatMap((account) =>
    account.linkedin === null ? [] : [account.linkedin],
  );
  const contextOf = (account: AccountListItemDto): ViewContext => ({
    canManage: canManageWorkspace(account.workspaceId),
    managesOrganisation,
    linkedinConnected: linkedinLogins.length > 0,
    now,
  });
  // LinkedIn gives most apps no refresh token: the login has to be made again every 60 days.
  const linkedinEndsSoon = linkedinLogins
    .map((login) => login.loginEndsAt)
    .find((end) => end !== null && linkedinLoginState(end, now) === 'soon');
  const viewOf = (account: AccountListItemDto): AccountView =>
    describeAccount(account, contextOf(account));
  const everyAccount: readonly AccountListItemDto[] = state.status === 'ready' ? state.data : [];
  const counts = countAccounts(everyAccount, viewOf);
  const filtered = stateFilter !== 'all' || platformFilter !== '' || reconnectionOnly;
  const groups = groupByVenture(
    everyAccount,
    (account) =>
      (!reconnectionOnly || account.connectionStatus === 'needs_attention') &&
      (platformFilter === '' || account.platform === platformFilter) &&
      matchesState(stateFilter, account, viewOf(account)),
    (account) => viewOf(account).needsYou,
  ).filter((group) => group.shown.length > 0);
  const shownCount = groups.reduce((sum, group) => sum + group.shown.length, 0);
  const platformsPresent = PLATFORM_ORDER.filter((platform) =>
    everyAccount.some((account) => account.platform === platform),
  );
  const clearFilters = (): void => {
    const next = new URLSearchParams(searchParams);
    next.delete('state');
    next.delete('platform');
    next.delete('status');
    setSearchParams(next);
  };
  const otherVenture =
    open !== undefined && venture !== undefined && open.workspaceId !== venture.id
      ? `This account is in ${open.workspaceName}, not in ${venture.name}, the venture you chose.`
      : undefined;

  const closePanel = (then?: () => void): void => {
    afterClose.current = then;
    setOpenedForForm(false);
    // A test confirmation opened in the panel closes with it.
    if (testRequest?.length === 1 && testRequest[0]?.id === openId) setTestRequest(undefined);
    setParam('account', undefined);
  };
  const testingOpen =
    open !== undefined && testRequest?.length === 1 && testRequest[0]?.id === open.id;

  const panel =
    open === undefined ? null : (
      <AccountPanel
        key={open.id}
        account={open}
        view={viewOf(open)}
        now={now}
        testing={testingOpen}
        testSlot={setTestSlot}
        openWebhookForm={openedForForm}
        canManage={
          ventures.find((candidate) => candidate.id === open.workspaceId)?.canManage ?? false
        }
        managesOrganisation={managesOrganisation}
        note={otherVenture}
        onUpdated={replaceAccount}
        onTest={
          isTestable(open, canManageWorkspace(open.workspaceId))
            ? () => setTestRequest(testingOpen ? undefined : [open])
            : undefined
        }
        onResults={() => closePanel(goToTestResults)}
        onDeleted={() => {
          const name = formatPlatformAccount(open.platform, open.handle);
          update((list) => list.filter((account) => account.id !== open.id));
          setLookup(undefined);
          setNotice(`Account ${name} deleted.`);
          setParam('account', undefined);
        }}
        onClose={() => closePanel()}
      />
    );

  return (
    <>
      <div className="accounts-actions">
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
        </div>
        <div className="actions connection-actions" role="group" aria-labelledby={connectionsId}>
          <span id={connectionsId} className="actions-label">
            Connections
          </span>
          {managesOrganisation && (
            <Link className="button" to="/accounts/meta">
              Connect Meta
            </Link>
          )}
          {managesOrganisation && (
            <Link className="button" to="/accounts/linkedin">
              Connect LinkedIn
            </Link>
          )}
          <button
            type="button"
            aria-expanded={tiktokOpen}
            onClick={() => setTiktokOpen(!tiktokOpen)}
          >
            Connect TikTok
          </button>
          <button
            type="button"
            aria-expanded={youtubeOpen}
            onClick={() => setYoutubeOpen(!youtubeOpen)}
          >
            Connect YouTube
          </button>
          {testable.length > 0 && (
            <button type="button" onClick={() => setTestRequest(testable)}>
              Test all connected accounts
            </button>
          )}
        </div>
      </div>
      {youtubeOpen && (
        <OwnLoginSetup
          label="YouTube"
          intro="Each YouTube channel is connected with its own Google login. Press Connect, sign in with the Google Workspace account that owns the channel, then choose the channel (its Brand Account) when Google asks which account to use. Choosing the Workspace account itself connects nothing, because it has no channel."
          startUrl={youtubeStartUrl}
          isConnected={(account) =>
            account.youtube === null
              ? 'none'
              : account.youtube.state === 'connected'
                ? 'ok'
                : 'again'
          }
          accounts={
            state.status === 'ready'
              ? state.data.filter((account) => account.platform === 'youtube')
              : []
          }
          loading={state.status !== 'ready'}
          canManage={canManageWorkspace}
          canAdd={managed.length > 0}
          onAdd={() => {
            setYoutubeOpen(false);
            setAdding(true);
          }}
          onClose={() => setYoutubeOpen(false)}
        />
      )}
      {tiktokOpen && (
        <OwnLoginSetup
          label="TikTok"
          intro="Each TikTok account is connected with its own TikTok login. Before you press Connect, log in to TikTok in this browser as the account you are connecting."
          startUrl={tiktokStartUrl}
          isConnected={(account) =>
            account.tiktok === null ? 'none' : account.tiktok.state === 'connected' ? 'ok' : 'again'
          }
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
      {linkedinEndsSoon !== undefined && linkedinEndsSoon !== null && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Reconnect LinkedIn: </span>
          The LinkedIn login ends on {formatUtcDate(linkedinEndsSoon)}. Reconnect before then, or
          posts to the LinkedIn pages will fail.{' '}
          {managesOrganisation && <Link to="/accounts/linkedin">Open the LinkedIn connection</Link>}
        </p>
      )}
      {notice !== undefined && (
        <p role="status" tabIndex={-1} ref={noticeRef}>
          {notice}
        </p>
      )}
      <AccountTests
        workspaceId={workspaceId}
        request={testRequest}
        panel={open === undefined ? undefined : { accountId: open.id, slot: testSlot }}
        canManageWorkspace={canManageWorkspace}
        onCancelRequest={closeRequest}
        onStarted={() => {
          closeRequest();
          // The open panel's "Last tested" line says the test is waiting or running.
          if (open !== undefined) refreshAccounts();
        }}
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
      {state.status === 'ready' && everyAccount.length > 0 && (
        <>
          <p className="accounts-summary">
            {summaryText(counts)}
            {filtered ? ` Showing ${shownCount}.` : ''}
          </p>
          <div className="list-filters" role="group" aria-label="Filter accounts">
            <div className="filter-buttons" role="group" aria-label="Show">
              {STATE_FILTERS.map((value) => {
                const count =
                  value === 'all'
                    ? counts.total
                    : value === 'needs_you'
                      ? counts.needsYou
                      : value === 'app'
                        ? counts.app
                        : counts.hand;
                return (
                  <button
                    key={value}
                    type="button"
                    className="sm filter-button"
                    aria-pressed={stateFilter === value && !reconnectionOnly}
                    onClick={() => {
                      const next = new URLSearchParams(searchParams);
                      next.delete('status');
                      if (value === 'all') next.delete('state');
                      else next.set('state', value);
                      setSearchParams(next);
                    }}
                  >
                    {STATE_FILTER_LABELS[value]} ({count})
                  </button>
                );
              })}
            </div>
            <div className="calendar-filter">
              <label htmlFor={platformId}>Platform</label>
              <select
                id={platformId}
                value={platformFilter}
                onChange={(event) => setParam('platform', event.target.value)}
              >
                <option value="">All platforms</option>
                {platformsPresent.map((platform) => (
                  <option key={platform} value={platform}>
                    {PLATFORM_RULES[platform].label}
                  </option>
                ))}
              </select>
            </div>
            {filtered && shownCount > 0 && (
              <button type="button" className="sm" onClick={clearFilters}>
                Show all accounts
              </button>
            )}
          </div>
          {reconnectionOnly && (
            <p>Showing only accounts that need reconnection, from the link you followed.</p>
          )}
        </>
      )}
      {openId !== undefined && open === undefined && lookup?.id === openId && (
        <p role="status">This account does not exist, or you do not have access to it.</p>
      )}
      {panel}
      <AccountResults
        state={state}
        groups={groups}
        filtered={filtered}
        reconnectionOnly={reconnectionOnly}
        ventureName={venture?.name}
        openId={openId}
        context={contextOf}
        onTest={(account) => setTestRequest([account])}
        onOpen={(id) => {
          setOpenedForForm(true);
          setParam('account', id);
        }}
        onClear={clearFilters}
        onToggle={(id) => {
          setOpenedForForm(false);
          setParam('account', id === openId ? undefined : id);
        }}
      />
    </>
  );
}

function AccountResults({
  state,
  groups,
  filtered,
  reconnectionOnly,
  ventureName,
  openId,
  context,
  onTest,
  onOpen,
  onClear,
  onToggle,
}: {
  readonly state: Resource<readonly AccountListItemDto[]>;
  readonly groups: ComponentProps<typeof AccountsList>['groups'];
  readonly filtered: boolean;
  readonly reconnectionOnly: boolean;
  readonly ventureName: string | undefined;
  readonly openId: string | undefined;
  readonly context: (account: AccountListItemDto) => ViewContext;
  readonly onTest: (account: AccountListItemDto) => void;
  readonly onOpen: (id: string) => void;
  readonly onClear: () => void;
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
  if (groups.length === 0) {
    const where = ventureName === undefined ? 'any venture' : ventureName;
    const none = state.data.length === 0;
    return (
      <div className="empty">
        <p>
          {none
            ? ventureName === undefined
              ? 'There are no accounts yet.'
              : `${ventureName} has no accounts yet.`
            : reconnectionOnly
              ? `No accounts need reconnection in ${where}.`
              : 'No accounts match these filters.'}
        </p>
        {!none && filtered && (
          <button type="button" onClick={onClear}>
            Show all accounts
          </button>
        )}
      </div>
    );
  }
  return (
    <AccountsList
      groups={groups}
      context={context}
      openId={openId}
      filtered={filtered}
      onTest={onTest}
      onOpen={onOpen}
      onToggle={onToggle}
    />
  );
}

/**
 * Where TikTok or YouTube is connected: every account of that platform in the list, with its state
 * and its link to the login. Each account has its own login.
 */
function OwnLoginSetup({
  label,
  intro,
  startUrl,
  isConnected,
  accounts,
  loading,
  canManage,
  canAdd,
  onAdd,
  onClose,
}: {
  readonly label: string;
  readonly intro: string;
  readonly startUrl: (accountId: string) => string;
  readonly isConnected: (account: AccountListItemDto) => 'none' | 'ok' | 'again';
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
      <h2 id={headingId}>Connect {label}</h2>
      <p>{intro}</p>
      {loading && <p role="status">Loading the accounts.</p>}
      {!loading && accounts.length === 0 && (
        <>
          <p>
            No {label} account has been added to the app yet. Add the account first (platform:{' '}
            {label}), then come back here to connect it.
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
            const connection = isConnected(account);
            return (
              <li key={account.id}>
                {name}:{' '}
                {connection === 'none'
                  ? 'not connected.'
                  : connection === 'ok'
                    ? 'connected.'
                    : 'has to be connected again.'}{' '}
                {canManage(account.workspaceId) ? (
                  <a
                    href={startUrl(account.id)}
                    aria-label={`${connection === 'none' ? 'Connect' : 'Reconnect'} ${label} for ${name}`}
                  >
                    {connection === 'none' ? `Connect ${label}` : `Reconnect ${label}`}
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
