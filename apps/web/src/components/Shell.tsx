import { useEffect, useRef } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { AttentionProvider } from '../attention.js';
import { useMediaQuery } from '../hooks.js';
import { VentureProvider, useVenture } from '../venture.js';
import { Icon } from './Icons.js';
import { Logo } from './Logo.js';
import { MainNav, TabBar } from './MainNav.js';
import { SearchLauncher } from './SearchLauncher.js';
import { UserMenu } from './UserMenu.js';
import { VentureSwitcher } from './VentureSwitcher.js';

/** The width from which the sections are a sidebar. Below it they are a tab bar. */
const WIDE_QUERY = '(min-width: 64rem)';

/** The composer pages: /posts/new and /posts/<id>. They have their own main button. */
function isComposerPath(pathname: string): boolean {
  return /^\/posts\/[^/]+\/?$/.test(pathname);
}

/** The one-at-a-time approval view, whose Approve is the one signal-coloured button. */
function isApprovalQueue(pathname: string, search: string): boolean {
  if (!/^\/needs-approval\/?$/.test(pathname)) return false;
  const params = new URLSearchParams(search);
  return params.get('view') !== 'list' && params.get('state') !== 'rejected';
}

export function Shell() {
  return (
    <VentureProvider>
      <AttentionProvider>
        <ShellLayout />
      </AttentionProvider>
    </VentureProvider>
  );
}

function ShellLayout() {
  const location = useLocation();
  const venture = useVenture();
  const wide = useMediaQuery(WIDE_QUERY, true);
  const mainRef = useRef<HTMLElement | null>(null);
  const firstRender = useRef(true);

  // After moving to another page, put keyboard focus at the start of the new content.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // An address with a hash points at something on the page, which the page focuses itself.
    if (location.hash !== '') return;
    mainRef.current?.focus();
  }, [location.pathname, location.hash]);

  const showNewPost =
    !isComposerPath(location.pathname) && !isApprovalQueue(location.pathname, location.search);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <div className="app">
        <header className="top-bar">
          <Link to="/" className="brand-link" aria-label="Social Publisher, home">
            <Logo />
            <span className="brand-name" aria-hidden="true">
              Social Publisher
            </span>
          </Link>
          <VentureSwitcher />
          <div className="top-bar-search">
            <SearchLauncher />
          </div>
          <div className="top-bar-actions">
            {showNewPost && (
              <Link className="button primary new-post-button" to="/posts/new">
                <Icon name="plus" />
                <span className="label">New post</span>
              </Link>
            )}
            <UserMenu />
          </div>
        </header>
        <div className={wide ? 'app-body with-sidebar' : 'app-body'}>
          {wide && (
            <div className="sidebar">
              <MainNav />
            </div>
          )}
          <main id="main" tabIndex={-1} ref={mainRef}>
            {venture.status === 'loading' ? (
              <p role="status">Loading.</p>
            ) : (
              <>
                {venture.status === 'error' && (
                  <p className="form-error" role="alert">
                    <span className="error-prefix">Error: </span>
                    {venture.errorMessage}
                  </p>
                )}
                <Outlet />
              </>
            )}
          </main>
        </div>
        {!wide && <TabBar />}
      </div>
    </>
  );
}
