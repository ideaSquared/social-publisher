import { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { ReadyCountProvider, useReadyCount } from '../readyCount.js';
import { useManagedOrganisations, useSession } from '../session.js';

/** The "Ready to post" link, with how many posts are waiting when there are any. */
function ReadyToPostLink() {
  const { count } = useReadyCount();
  return (
    <NavLink to="/ready-to-post">
      Ready to post
      {count > 0 && (
        <>
          {' '}
          <span className="nav-count">
            {count} <span className="visually-hidden">waiting</span>
          </span>
        </>
      )}
    </NavLink>
  );
}

/** The "Needs approval" link, with how many posts are waiting when there are any. */
function NeedsApprovalLink() {
  const { approvalCount } = useReadyCount();
  return (
    <NavLink to="/needs-approval">
      Needs approval
      {approvalCount > 0 && (
        <>
          {' '}
          <span className="nav-count">
            {approvalCount} <span className="visually-hidden">waiting</span>
          </span>
        </>
      )}
    </NavLink>
  );
}

export function Shell() {
  return (
    <ReadyCountProvider>
      <ShellLayout />
    </ReadyCountProvider>
  );
}

function ShellLayout() {
  const { state, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const mainRef = useRef<HTMLElement | null>(null);
  const firstRender = useRef(true);

  // After moving to another page, put keyboard focus at the start of the new content.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    mainRef.current?.focus();
  }, [location.pathname]);

  const managesOrganisation = useManagedOrganisations().length > 0;
  const userName = state.status === 'signed-in' ? state.session.user.name : '';

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <div className="app">
        <header className="app-header">
          <Link to="/workspaces" className="app-name">
            Social Publisher
          </Link>
          <nav aria-label="Main">
            <NavLink to="/calendar">Calendar</NavLink>
            <NeedsApprovalLink />
            <ReadyToPostLink />
            <NavLink to="/workspaces">Workspaces</NavLink>
            {managesOrganisation && <NavLink to="/meta-accounts">Meta accounts</NavLink>}
            <NavLink to="/system">System</NavLink>
          </nav>
          <div className="account">
            <span className="account-name">Signed in as {userName}</span>
            <button
              type="button"
              onClick={() => {
                void signOut().then(() => navigate('/login', { replace: true }));
              }}
            >
              Sign out
            </button>
          </div>
        </header>
        <main id="main" tabIndex={-1} ref={mainRef}>
          <Outlet />
        </main>
      </div>
    </>
  );
}
