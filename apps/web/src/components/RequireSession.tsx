import { Navigate, Outlet, useLocation } from 'react-router';
import { useSession } from '../session.js';

export function RequireSession() {
  const { state } = useSession();
  const location = useLocation();

  if (state.status === 'loading') {
    return (
      <main>
        <p role="status">Loading.</p>
      </main>
    );
  }
  if (state.status === 'signed-out') {
    const from = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }
  return <Outlet />;
}
