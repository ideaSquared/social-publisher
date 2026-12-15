import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import {
  LINKEDIN_NOT_CONFIGURED_MESSAGE,
  formatAccountName,
  linkedinLoginState,
} from '@sp/contracts';
import type { LinkedinOverviewDto, LinkedinPageDto } from '@sp/contracts';
import {
  disconnectLinkedin,
  getLinkedinOverview,
  linkLinkedinPage,
  linkedinStartUrl,
  refreshLinkedinPages,
  toApiError,
} from '../api/client.js';
import { ConnectionChip } from '../components/AccountControls.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { LinkedinResultNotice } from '../components/LinkedinResultNotice.js';
import { formatUtcDate } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';

/**
 * The organisation's LinkedIn login and its pages. One login, by a LinkedIn member who is an admin
 * of every page, covers the company page and the showcase pages; each page is linked to one
 * LinkedIn account in the app. Until LinkedIn approves the app, nothing can be connected here and
 * every LinkedIn account stays posted by hand.
 */
export function LinkedinAccountsPage() {
  useDocumentTitle('LinkedIn connection');
  const organisation = useManagedOrganisations()[0];
  return (
    <>
      <h1>LinkedIn connection</h1>
      <LinkedinResultNotice />
      {organisation === undefined ? (
        <p>
          Only an organisation owner or admin can connect LinkedIn and link its pages to accounts.
        </p>
      ) : (
        <LinkedinAccounts key={organisation.id} organisationId={organisation.id} />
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

function LinkedinAccounts({ organisationId }: { readonly organisationId: string }) {
  const { state, update } = useResource(
    useCallback(
      (signal: AbortSignal) => getLinkedinOverview(organisationId, signal),
      [organisationId],
    ),
  );
  if (state.status === 'loading') return <p role="status">Loading the LinkedIn connection.</p>;
  if (state.status === 'error') return <ErrorLine>{state.error.message}</ErrorLine>;
  const replace = (next: LinkedinOverviewDto) => update(() => next);
  return (
    <>
      <LoginPanel organisationId={organisationId} overview={state.data} onChange={replace} />
      <PagesPanel organisationId={organisationId} overview={state.data} onChange={replace} />
    </>
  );
}

function LoginPanel({
  organisationId,
  overview,
  onChange,
}: {
  readonly organisationId: string;
  readonly overview: LinkedinOverviewDto;
  readonly onChange: (overview: LinkedinOverviewDto) => void;
}) {
  const { connection } = overview;
  const now = new Date();
  const ending = connection === null ? 'ok' : linkedinLoginState(connection.loginEndsAt, now);
  const state =
    connection === null
      ? 'not_connected'
      : ending === 'expired'
        ? 'needs_attention'
        : connection.state;
  const [pending, setPending] = useState<'refresh' | 'disconnect' | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const disconnectButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const linked = overview.pages.filter((page) => page.assignment !== null).length;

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
      onChange(
        kind === 'refresh'
          ? await refreshLinkedinPages(organisationId)
          : await disconnectLinkedin(organisationId),
      );
      setConfirming(false);
    } catch (failure) {
      setError(toApiError(failure).message);
      try {
        onChange(await getLinkedinOverview(organisationId));
      } catch {
        // Keep the error above. The page is read again on the next visit.
      }
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className="panel" aria-labelledby="linkedin-login-heading">
      <h2 id="linkedin-login-heading">LinkedIn login</h2>
      {overview.mock && (
        <p className="meta">
          This is a stand-in LinkedIn (MOCK_PUBLISHING is on). Nothing is sent to LinkedIn.
        </p>
      )}
      <p>
        One LinkedIn login covers the company page and every showcase page below. Log in as a
        LinkedIn member who is a super admin of all of them.
      </p>
      {!overview.configured && (
        <ErrorLine>
          {LINKEDIN_NOT_CONFIGURED_MESSAGE} Nothing changes until then: LinkedIn posts appear under
          Ready to post as now.
        </ErrorLine>
      )}
      <dl className="details">
        <dt>Status</dt>
        <dd>
          <ConnectionChip status={state} />
        </dd>
        {connection !== null && connection.loginEndsAt !== null && (
          <>
            <dt>{ending === 'expired' ? 'Login ended' : 'Login ends'}</dt>
            <dd>
              {formatUtcDate(connection.loginEndsAt)}
              {connection.refreshable
                ? '. LinkedIn gave a refresh token, so the app renews the login itself until then.'
                : '. LinkedIn gives no refresh token to this app, so reconnect before then.'}
            </dd>
          </>
        )}
        {connection !== null && connection.pagesCheckedAt !== null && (
          <>
            <dt>Pages read from LinkedIn</dt>
            <dd>{formatUtcDate(connection.pagesCheckedAt)}</dd>
          </>
        )}
      </dl>
      {connection !== null && ending === 'soon' && connection.loginEndsAt !== null && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Reconnect soon: </span>
          The LinkedIn login ends on {formatUtcDate(connection.loginEndsAt)}. Press Reconnect
          LinkedIn before then, or posts to LinkedIn will fail.
        </p>
      )}
      {connection !== null && state === 'needs_attention' && (
        <ErrorLine>
          {connection.message ??
            'The LinkedIn login has ended. Press Reconnect LinkedIn and log in as an admin of the pages.'}
        </ErrorLine>
      )}
      {error !== undefined && <ErrorLine>{error}</ErrorLine>}
      {overview.configured && !confirming && (
        <div className="actions">
          <a className="button" href={linkedinStartUrl(organisationId)}>
            {connection === null ? 'Connect LinkedIn' : 'Reconnect LinkedIn'}
          </a>
          {connection !== null && state === 'connected' && (
            <button
              type="button"
              className="secondary"
              disabled={pending !== undefined}
              onClick={() => {
                void run('refresh');
              }}
            >
              Refresh pages
            </button>
          )}
          {connection !== null && (
            <button
              type="button"
              ref={disconnectButton}
              disabled={pending !== undefined}
              onClick={() => setConfirming(true)}
            >
              Disconnect LinkedIn
            </button>
          )}
        </div>
      )}
      {confirming && (
        <ConfirmAction
          groupLabel="Confirm disconnecting LinkedIn"
          question={`Disconnect LinkedIn? This deletes the stored login and unlinks ${linked === 1 ? '1 page' : `${linked} pages`}. Their posts will be posted by hand. Nothing is deleted on LinkedIn.`}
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

function PagesPanel({
  organisationId,
  overview,
  onChange,
}: {
  readonly organisationId: string;
  readonly overview: LinkedinOverviewDto;
  readonly onChange: (overview: LinkedinOverviewDto) => void;
}) {
  return (
    <section className="panel" aria-labelledby="linkedin-pages-heading">
      <h2 id="linkedin-pages-heading">LinkedIn pages</h2>
      {overview.connection === null ? (
        <p>No pages yet. Connect LinkedIn to list the pages the login administers.</p>
      ) : overview.pages.length === 0 ? (
        <p>LinkedIn did not list any page for this login.</p>
      ) : (
        <>
          <p className="hint">
            A linked page is posted to by the app: text, one image, several images (as one
            multi-image post) and videos. Choose the LinkedIn account each page is for, then save.
            Pages whose address matched an account were linked when LinkedIn was first connected. An
            account that is not linked is posted to by hand.
          </p>
          {overview.accounts.length === 0 && (
            <p>
              There are no LinkedIn accounts in the app yet.{' '}
              <Link to="/accounts?add=1">Add one</Link> first, with the page name as its handle.
            </p>
          )}
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">LinkedIn page</th>
                  <th scope="col">Linked to</th>
                  <th scope="col">Link to</th>
                </tr>
              </thead>
              <tbody>
                {overview.pages.map((page) => (
                  <PageRow
                    key={page.id}
                    organisationId={organisationId}
                    overview={overview}
                    page={page}
                    onChange={onChange}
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

const ROLE_WORDS: Readonly<Record<string, string>> = {
  ADMINISTRATOR: 'super admin',
  CONTENT_ADMINISTRATOR: 'content admin',
  CONTENT_ADMIN: 'content admin',
};

function PageRow({
  organisationId,
  overview,
  page,
  onChange,
}: {
  readonly organisationId: string;
  readonly overview: LinkedinOverviewDto;
  readonly page: LinkedinPageDto;
  readonly onChange: (overview: LinkedinOverviewDto) => void;
}) {
  const [choice, setChoice] = useState(page.assignment?.accountId ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const unchanged = (page.assignment?.accountId ?? '') === choice;
  const options = overview.accounts.filter(
    (account) => account.pageId === null || account.pageId === page.id,
  );

  async function save(accountId: string | null) {
    setPending(true);
    setError(undefined);
    setSaved(undefined);
    try {
      const next = await linkLinkedinPage(organisationId, page.id, accountId);
      onChange(next);
      setSaved(accountId === null ? `${page.name} is unlinked.` : `${page.name} is linked.`);
    } catch (failure) {
      setError(toApiError(failure).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <tr>
      <th scope="row">
        <span className="item-name">{page.name}</span>{' '}
        <span className="hint">
          {page.kind === 'showcase' ? 'Showcase page' : 'Company page'}, you are{' '}
          {ROLE_WORDS[page.role] ?? page.role.toLowerCase()}
        </span>
        {page.address !== null && (
          <>
            {' '}
            <a href={page.address} target="_blank" rel="noreferrer noopener">
              Open on LinkedIn
              <span className="visually-hidden"> (opens {page.name} in a new tab)</span>
            </a>
          </>
        )}
        {!page.available && (
          <span className="hint"> LinkedIn no longer lists this page for the login.</span>
        )}
      </th>
      <td>
        {page.assignment === null ? (
          'Not linked'
        ) : (
          <>
            {formatAccountName('linkedin', page.assignment.handle)} ({page.assignment.workspaceName}
            , {page.assignment.brandName})
          </>
        )}
      </td>
      <td>
        <div className="assign-controls">
          <label>
            <span className="visually-hidden">LinkedIn account for {page.name}</span>
            <select
              value={choice}
              disabled={pending || !page.available}
              onChange={(event) => {
                setChoice(event.target.value);
                setSaved(undefined);
              }}
            >
              <option value="">Not linked</option>
              {options.map((account) => (
                <option key={account.accountId} value={account.accountId}>
                  {formatAccountName('linkedin', account.handle)} ({account.workspaceName})
                </option>
              ))}
            </select>
          </label>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              aria-label={`Save the link for ${page.name}`}
              disabled={pending || unchanged}
              onClick={() => {
                void save(choice === '' ? null : choice);
              }}
            >
              Save
            </button>
          </div>
          {error !== undefined && <ErrorLine>{error}</ErrorLine>}
          {saved !== undefined && <p role="status">{saved}</p>}
        </div>
      </td>
    </tr>
  );
}
