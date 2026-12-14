import type { ConfiguredMeta } from './config.js';
import { GraphError } from './graph.js';
import type { GraphClient } from './graph.js';

/** A token this short-lived is exchanged for a long-lived one. */
const SHORT_LIVED_BELOW_SECONDS = 24 * 60 * 60;

export interface ExchangedToken {
  readonly accessToken: string;
  /** Null when Meta did not say when it stops working. */
  readonly expiresAt: Date | null;
}

export interface DiscoveredAccount {
  readonly instagramUserId: string;
  readonly username: string;
}

export interface DiscoveredPage {
  readonly pageId: string;
  readonly name: string;
  /** The Page's address, when Meta gave one. */
  readonly link: string | null;
  readonly username: string | null;
}

/** The most pages of results read for one listing: 100 per page, so this is 2000 Pages. */
const MAX_PAGES_OF_RESULTS = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readToken(body: unknown, now: Date): ExchangedToken {
  const token = isRecord(body) ? body['access_token'] : undefined;
  if (typeof token !== 'string' || token === '') {
    throw new GraphError('network', 'Meta did not return an access token.');
  }
  const expiresIn = isRecord(body) ? body['expires_in'] : undefined;
  const seconds = typeof expiresIn === 'number' ? expiresIn : Number(expiresIn);
  return {
    accessToken: token,
    expiresAt:
      expiresIn !== undefined && Number.isFinite(seconds) && seconds > 0
        ? new Date(now.getTime() + seconds * 1000)
        : null,
  };
}

/**
 * Trades the one-time code from the login for an access token, and upgrades it to a
 * long-lived one when Meta says it is short-lived.
 *
 * Unverified: Meta's documentation says a configuration can return a token that does not
 * expire, in which case the response has no `expires_in` and no upgrade is attempted. If
 * the upgrade fails, the original token is kept rather than failing the connection.
 */
export async function exchangeCode(
  graph: GraphClient,
  meta: ConfiguredMeta,
  code: string,
  redirectUri: string,
  now: Date,
): Promise<ExchangedToken> {
  const first = readToken(
    await graph.get('oauth/access_token', {
      client_id: meta.appId,
      client_secret: meta.appSecret,
      redirect_uri: redirectUri,
      code,
    }),
    now,
  );
  const remaining =
    first.expiresAt === null ? undefined : first.expiresAt.getTime() - now.getTime();
  if (remaining === undefined || remaining >= SHORT_LIVED_BELOW_SECONDS * 1000) return first;
  try {
    return readToken(
      await graph.get('oauth/access_token', {
        grant_type: 'fb_exchange_token',
        client_id: meta.appId,
        client_secret: meta.appSecret,
        fb_exchange_token: first.accessToken,
      }),
      now,
    );
  } catch {
    return first;
  }
}

function readAccounts(rows: unknown, into: Map<string, DiscoveredAccount>): void {
  if (!Array.isArray(rows)) return;
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) continue;
    const id = row['id'];
    const username = row['username'];
    if (typeof id === 'string' && /^\d{1,32}$/.test(id) && typeof username === 'string') {
      into.set(id, { instagramUserId: id, username: username.toLowerCase() });
    }
  }
}

/**
 * Lists the Instagram professional accounts the login granted.
 *
 * The documented call for Unified login is `/me/assigned_instagram_accounts`. If it fails
 * for a reason other than the token, or returns nothing, the Facebook Login form
 * `/me/accounts?fields=instagram_business_account{id,username}` is tried as well, because
 * a configuration may return a user token instead. This fallback is unverified.
 */
export async function discoverAccounts(
  graph: GraphClient,
  token: string,
): Promise<DiscoveredAccount[]> {
  const found = new Map<string, DiscoveredAccount>();
  try {
    const body = await graph.get(
      'me/assigned_instagram_accounts',
      { fields: 'id,username', limit: '100' },
      token,
    );
    readAccounts(isRecord(body) ? body['data'] : undefined, found);
  } catch (error) {
    if (error instanceof GraphError && error.code === 190) throw error;
  }
  if (found.size === 0) {
    const body = await graph.get(
      'me/accounts',
      { fields: 'name,instagram_business_account{id,username}', limit: '100' },
      token,
    );
    const pages = isRecord(body) ? body['data'] : undefined;
    if (Array.isArray(pages)) {
      for (const page of pages as unknown[]) {
        if (isRecord(page)) readAccounts([page['instagram_business_account']], found);
      }
    }
  }
  return [...found.values()];
}

function readPages(rows: unknown, into: Map<string, DiscoveredPage>): void {
  if (!Array.isArray(rows)) return;
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) continue;
    const id = row['id'];
    const name = row['name'];
    if (typeof id !== 'string' || !/^\d{1,32}$/.test(id)) continue;
    if (typeof name !== 'string' || name.trim() === '') continue;
    const link = row['link'];
    const username = row['username'];
    into.set(id, {
      pageId: id,
      name: name.trim(),
      link: typeof link === 'string' && link !== '' ? link : null,
      username: typeof username === 'string' && username !== '' ? username : null,
    });
  }
}

/**
 * Lists the Facebook Pages the login can see, with `GET /me/accounts`, following Meta's
 * paging cursors. Page access tokens are deliberately not requested: they are fetched at
 * publish time and never stored.
 *
 * Unverified: whether the token this app's login configuration issues (it may be a system-user
 * token) can list Pages this way. A permission error is thrown as a `GraphError` for the
 * caller to turn into a state, and so is any other failure.
 */
export async function discoverFacebookPages(
  graph: GraphClient,
  token: string,
): Promise<DiscoveredPage[]> {
  const found = new Map<string, DiscoveredPage>();
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES_OF_RESULTS; page += 1) {
    const body = await graph.get(
      'me/accounts',
      { fields: 'id,name,link,username', limit: '100', after },
      token,
    );
    readPages(isRecord(body) ? body['data'] : undefined, found);
    const paging = isRecord(body) ? body['paging'] : undefined;
    const cursors = isRecord(paging) ? paging['cursors'] : undefined;
    const next = isRecord(cursors) ? cursors['after'] : undefined;
    // Meta says there is more by giving a `next` address. The cursor is used, not the address,
    // because the address would carry the access token.
    if (!isRecord(paging) || typeof paging['next'] !== 'string' || typeof next !== 'string') break;
    if (next === after) break;
    after = next;
  }
  return [...found.values()];
}
