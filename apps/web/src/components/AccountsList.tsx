import { useId } from 'react';
import { Link } from 'react-router';
import { PLATFORM_RULES, formatAccountName } from '@sp/contracts';
import type { AccountListItemDto } from '@sp/contracts';
import { tiktokStartUrl, youtubeStartUrl } from '../api/client.js';
import { countAccounts, countsText, describeAccount, lastTestedShort } from '../accountsView.js';
import type { AccountView, NextAction, VentureGroup, ViewContext } from '../accountsView.js';

/** The id of the heading above the connection test results, where "Delete test post" goes. */
export const TEST_RESULTS_HEADING_ID = 'account-tests-heading';

const TONE_CLASS: Readonly<Record<AccountView['tone'], string>> = {
  ok: 'status-published',
  hand: 'status-ready_to_post',
  needs_you: 'status-failed',
};

/** The state as a chip. The word carries the meaning; the shape of the marker helps scanning. */
export function StatusChip({ view }: { readonly view: AccountView }) {
  return (
    <span className={`status-chip ${TONE_CLASS[view.tone]}`}>
      <span className="status-dot" aria-hidden="true" />
      {view.label}
    </span>
  );
}

/** Moves to the connection test results at the top of the page. */
export function goToTestResults(): void {
  const heading = document.getElementById(TEST_RESULTS_HEADING_ID);
  if (heading === null) return;
  if (typeof heading.scrollIntoView === 'function') heading.scrollIntoView({ block: 'start' });
  heading.focus();
}

/**
 * The one next step of an account as a button or link. On a row it is small; in the account's
 * panel it is the main action. `onPanel` and `onResults` say what the step does where it is shown.
 */
export function NextActionButton({
  action,
  account,
  className = 'sm',
  onTest,
  onPanel,
  onResults = goToTestResults,
}: {
  readonly action: NextAction;
  readonly account: AccountListItemDto;
  readonly className?: string;
  readonly onTest: (account: AccountListItemDto) => void;
  readonly onPanel: (id: string) => void;
  readonly onResults?: () => void;
}) {
  const target = `${PLATFORM_RULES[account.platform].label} ${formatAccountName(account.platform, account.handle)}`;
  const name =
    action.kind === 'test' ? `${action.label} ${target}` : `${action.label} for ${target}`;
  const linkClass = `button ${className}`;
  switch (action.kind) {
    case 'meta':
      return (
        <Link className={linkClass} to="/accounts/meta" aria-label={name}>
          {action.label}
        </Link>
      );
    case 'linkedin':
      return (
        <Link className={linkClass} to="/accounts/linkedin" aria-label={name}>
          {action.label}
        </Link>
      );
    case 'tiktok':
      return (
        <a className={linkClass} href={tiktokStartUrl(account.id)} aria-label={name}>
          {action.label}
        </a>
      );
    case 'youtube':
      return (
        <a className={linkClass} href={youtubeStartUrl(account.id)} aria-label={name}>
          {action.label}
        </a>
      );
    case 'panel':
      return (
        <button
          type="button"
          className={className}
          aria-label={name}
          onClick={() => onPanel(account.id)}
        >
          {action.label}
        </button>
      );
    case 'results':
      return (
        <button type="button" className={className} aria-label={name} onClick={onResults}>
          {action.label}
        </button>
      );
    case 'test':
      return (
        <button
          type="button"
          className={className}
          aria-label={name}
          onClick={() => onTest(account)}
        >
          {action.label}
        </button>
      );
  }
}

function AccountRow({
  account,
  view,
  showBrand,
  isOpen,
  onTest,
  onOpen,
  onToggle,
  now,
}: {
  readonly account: AccountListItemDto;
  readonly view: AccountView;
  readonly showBrand: boolean;
  readonly isOpen: boolean;
  readonly onTest: (account: AccountListItemDto) => void;
  readonly onOpen: (id: string) => void;
  readonly onToggle: (id: string) => void;
  readonly now: Date;
}) {
  const platform = PLATFORM_RULES[account.platform].label;
  const name = formatAccountName(account.platform, account.handle);
  return (
    <tr role="row" className={view.needsYou ? 'account-row needs-you' : 'account-row'}>
      <th scope="row" role="rowheader" className="account-cell">
        <span className="account-platform">{platform}</span>
        <span className="account-name">
          {account.profileUrl === null ? (
            name
          ) : (
            <a href={account.profileUrl} target="_blank" rel="noreferrer noopener">
              {name}
              <span className="visually-hidden"> (opens the profile in a new tab)</span>
            </a>
          )}
        </span>
        {showBrand && <span className="account-brand">Brand: {account.brandName}</span>}
      </th>
      <td role="cell" data-label="How it posts">
        {account.publishMode === 'automatic' ? 'The app posts' : 'You post by hand'}
      </td>
      <td role="cell" className="status-cell">
        <StatusChip view={view} />
        {view.detail !== undefined && <span className="status-detail">{view.detail}</span>}
      </td>
      <td role="cell" data-label="Last tested">
        {lastTestedShort(account, now)}
      </td>
      <td role="cell" className="row-actions">
        {view.action !== undefined && (
          <NextActionButton
            action={view.action}
            account={account}
            onTest={onTest}
            onPanel={onOpen}
          />
        )}
        <button
          type="button"
          className="sm"
          id={`manage-${account.id}`}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label={`Manage ${platform} ${name}`}
          onClick={() => onToggle(account.id)}
        >
          Manage
        </button>
      </td>
    </tr>
  );
}

function GroupTable({
  group,
  context,
  openId,
  filtered,
  onTest,
  onOpen,
  onToggle,
}: {
  readonly group: VentureGroup;
  readonly context: (account: AccountListItemDto) => ViewContext;
  readonly openId: string | undefined;
  readonly filtered: boolean;
  readonly onTest: (account: AccountListItemDto) => void;
  readonly onOpen: (id: string) => void;
  readonly onToggle: (id: string) => void;
}) {
  const headingId = useId();
  const views = new Map(
    group.all.map((account) => [account.id, describeAccount(account, context(account))]),
  );
  const counts = countAccounts(group.all, (account) => views.get(account.id) as AccountView);
  const now = group.all[0] === undefined ? new Date() : context(group.all[0]).now;
  return (
    <section className="account-group" aria-labelledby={headingId}>
      <h2 id={headingId}>
        {`${group.workspaceName} `}
        <span className="account-group-counts">
          — {countsText(counts)}
          {filtered ? `, showing ${group.shown.length}` : ''}
        </span>
      </h2>
      <table className="accounts-table" role="table" aria-labelledby={headingId}>
        <thead role="rowgroup">
          <tr role="row">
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
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {group.shown.map((account) => (
            <AccountRow
              key={account.id}
              account={account}
              view={views.get(account.id) as AccountView}
              showBrand={group.showBrand}
              isOpen={account.id === openId}
              onTest={onTest}
              onOpen={onOpen}
              onToggle={onToggle}
              now={now}
            />
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The accounts, one table per venture, each under a heading with its counts. */
export function AccountsList({
  groups,
  context,
  openId,
  filtered,
  onTest,
  onOpen,
  onToggle,
}: {
  readonly groups: readonly VentureGroup[];
  readonly context: (account: AccountListItemDto) => ViewContext;
  readonly openId: string | undefined;
  readonly filtered: boolean;
  readonly onTest: (account: AccountListItemDto) => void;
  readonly onOpen: (id: string) => void;
  readonly onToggle: (id: string) => void;
}) {
  return (
    <div className="accounts-groups">
      {groups.map((group) => (
        <GroupTable
          key={group.workspaceId}
          group={group}
          context={context}
          openId={openId}
          filtered={filtered}
          onTest={onTest}
          onOpen={onOpen}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
}
