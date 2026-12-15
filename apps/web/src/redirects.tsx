import type { ReactNode } from 'react';
import { Navigate, useLocation, useParams } from 'react-router';

/**
 * Old addresses that still work. Each one goes to the new address with `replace`, so the old
 * address is not left in the history, and keeps the rest of the query string and the hash.
 * Pages that used to sit inside a workspace now show the venture chosen in the top bar, so
 * those redirects carry the workspace as `?venture=`.
 */

/** Adds or replaces parameters in a query string, keeping every other parameter. */
function searchWith(search: string, changes: Readonly<Record<string, string>>): string {
  const params = new URLSearchParams(search);
  for (const [name, value] of Object.entries(changes)) params.set(name, value);
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/** Goes to a fixed path. */
export function RedirectTo({ to }: { readonly to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${search}${hash}`} replace />;
}

/**
 * Goes to `to` with `:workspaceId`, `:postId` and `:campaignId` filled in from the old address.
 * With `asVenture` the workspace is not part of the new path but the `?venture=` parameter.
 */
export function RedirectWithParams({
  to,
  asVenture = false,
}: {
  readonly to: string;
  readonly asVenture?: boolean;
}) {
  const params = useParams();
  const { search, hash } = useLocation();
  let path = to;
  for (const name of ['workspaceId', 'postId', 'campaignId'] as const) {
    const value = params[name];
    if (value !== undefined) path = path.replace(`:${name}`, encodeURIComponent(value));
  }
  const workspaceId = params['workspaceId'];
  const nextSearch =
    asVenture && workspaceId !== undefined ? searchWith(search, { venture: workspaceId }) : search;
  return <Navigate to={`${path}${nextSearch}${hash}`} replace />;
}

/**
 * An old `/ventures/<id>#account-<accountId>` address goes to that account on the Accounts page.
 * Any other address under a venture shows `children`.
 */
export function OldAccountAddress({ children }: { readonly children: ReactNode }) {
  const { hash } = useLocation();
  if (hash.startsWith('#account-')) {
    return (
      <Navigate
        to={`/accounts?account=${encodeURIComponent(hash.slice('#account-'.length))}`}
        replace
      />
    );
  }
  return children;
}
