import type { MiddlewareHandler } from 'hono';
import { IMPORT_KEY_SCOPES } from '@sp/contracts';
import type { ImportKeyScope } from '@sp/contracts';
import { HttpError } from '../http/errors.js';
import type { ImportEnv } from './auth.js';

const ALL: readonly ImportKeyScope[] = IMPORT_KEY_SCOPES;
/** Everything that builds posts. A `drafts` key is not one of these. */
const BUILD: readonly ImportKeyScope[] = ['build', 'full'];
/** Everything that writes drafts. A `build` key is not one of these. */
const WRITE_DRAFTS: readonly ImportKeyScope[] = ['drafts', 'full'];
/** Routes only a `full` key may call: campaigns, schedule settings and external posts. */
const FULL_ONLY: readonly ImportKeyScope[] = ['full'];

interface ScopeRule {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Relative to `/api/v1/import`. A segment that starts with `:` matches any one segment. */
  readonly path: string;
  readonly scopes: readonly ImportKeyScope[];
}

/**
 * The one place that says which import routes each scope may call. Every import route has a row
 * here. A request that matches no row (a route added without a row, or one that does not exist)
 * is allowed only for `full` keys, so forgetting a row refuses rather than allows.
 */
export const IMPORT_ROUTE_SCOPES: readonly ScopeRule[] = [
  { method: 'GET', path: '/whoami', scopes: ALL },
  { method: 'GET', path: '/context', scopes: ALL },

  { method: 'PUT', path: '/drafts/:key', scopes: WRITE_DRAFTS },
  { method: 'GET', path: '/drafts/:key', scopes: ALL },
  { method: 'GET', path: '/drafts', scopes: BUILD },
  { method: 'POST', path: '/drafts/claim', scopes: BUILD },
  { method: 'POST', path: '/drafts/:key/extend', scopes: BUILD },
  { method: 'POST', path: '/drafts/:key/result', scopes: BUILD },

  { method: 'PUT', path: '/campaign-suggestions/:key', scopes: WRITE_DRAFTS },
  { method: 'GET', path: '/campaign-suggestions/:key', scopes: WRITE_DRAFTS },

  { method: 'PUT', path: '/campaigns', scopes: FULL_ONLY },

  { method: 'GET', path: '/schedule-settings/:workspaceId', scopes: FULL_ONLY },
  { method: 'PUT', path: '/schedule-settings/:workspaceId', scopes: FULL_ONLY },

  { method: 'PUT', path: '/external-posts/:key', scopes: FULL_ONLY },
  { method: 'DELETE', path: '/external-posts/:key', scopes: FULL_ONLY },
  { method: 'GET', path: '/external-posts', scopes: FULL_ONLY },

  { method: 'POST', path: '/media', scopes: BUILD },
  { method: 'POST', path: '/media/video/start', scopes: BUILD },
  { method: 'PUT', path: '/media/video/:uploadId/parts/:partNumber', scopes: BUILD },
  { method: 'GET', path: '/media/video/:uploadId', scopes: BUILD },
  { method: 'POST', path: '/media/video/:uploadId/complete', scopes: BUILD },
  { method: 'DELETE', path: '/media/video/:uploadId', scopes: BUILD },

  { method: 'PUT', path: '/posts/:key', scopes: BUILD },
  { method: 'GET', path: '/posts', scopes: BUILD },
  { method: 'GET', path: '/posts/:key', scopes: BUILD },
  { method: 'DELETE', path: '/posts/:key', scopes: BUILD },
];

const segmentsOf = (path: string): string[] => path.split('/').filter((s) => s !== '');

function matches(rulePath: string, requestPath: string): boolean {
  const rule = segmentsOf(rulePath);
  const request = segmentsOf(requestPath);
  return (
    rule.length === request.length &&
    rule.every((segment, index) => segment.startsWith(':') || segment === request[index])
  );
}

/** The scopes allowed to make this request. Empty for a request no row covers. */
export function scopesAllowedFor(method: string, path: string): readonly ImportKeyScope[] {
  // A HEAD request is answered by the route for GET, so it needs the same scope.
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return (
    IMPORT_ROUTE_SCOPES.find((rule) => rule.method === verb && matches(rule.path, path))?.scopes ??
    []
  );
}

/** The part of the path after `/import`. */
function importRelativePath(path: string): string {
  const at = path.indexOf('/import/');
  return at === -1 ? path : path.slice(at + '/import'.length);
}

export function isAllowed(scope: ImportKeyScope, method: string, path: string): boolean {
  const allowed = scopesAllowedFor(method, path);
  // No row covers this request: only a `full` key gets through (to the route, or to a 404).
  return allowed.length === 0 ? scope === 'full' : allowed.includes(scope);
}

/**
 * Refuses a request the key's scope does not cover: 403 `key_scope`. Used after `importAuth`, on
 * every import route, so no route has to remember to check.
 */
export function importScope(): MiddlewareHandler<ImportEnv> {
  return async (c, next) => {
    const { scope } = c.get('importKey');
    if (!isAllowed(scope, c.req.method, importRelativePath(c.req.path))) {
      throw new HttpError(
        403,
        'key_scope',
        `This import key has the "${scope}" scope, which cannot do that. Use a key with a wider scope.`,
      );
    }
    await next();
  };
}
