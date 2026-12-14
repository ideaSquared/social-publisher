import { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useSession } from '../session.js';

export function Shell() {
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
            <NavLink to="/workspaces">Workspaces</NavLink>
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
