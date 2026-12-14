import { and, asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { assignInstagramAccountRequestSchema } from '@sp/contracts';
import type {
  InstagramAccountDto,
  InstagramOverviewDto,
  InstagramWorkspaceOptionDto,
} from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database, MetaConnection, MetaInstagramAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import { conflict, forbidden, notFound, parseBody, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { canManageOrganisation, isOrganisationMember } from '../workspaces/access.js';
import {
  AssignmentRefused,
  assignInstagramAccount,
  unassignInstagramAccount,
} from './assignment.js';
import {
  applyDiscovery,
  connectionState,
  getOrganisationConnection,
  markConnectionNeedsAttention,
} from './connections.js';
import { discoverAccounts } from './discovery.js';
import { GraphError, classifyGraphError } from './graph.js';
import type { GraphClient } from './graph.js';
import { decryptToken } from './token-crypto.js';

const { metaConnections, metaInstagramAccounts, socialAccounts, workspaces, brands } = schema;

export interface InstagramRoutesDeps {
  readonly db: Database;
  readonly logger: Logger;
  /** Undefined when the app secret is not set: the stored token cannot be read then. */
  readonly appSecret: string | undefined;
  readonly graph: GraphClient;
  readonly now?: () => Date;
}

/** An organisation owner or admin. A member who is not one is told so; a stranger is told nothing. */
function requireOrganisationManager(db: Database, userId: string, organisationId: string): void {
  if (!isOrganisationMember(db, userId, organisationId)) throw notFound('Organisation not found.');
  if (!canManageOrganisation(db, userId, organisationId)) {
    throw forbidden('Only an organisation owner or admin can manage Instagram accounts.');
  }
}

function accountDtos(db: Database, connection: MetaConnection, now: Date): InstagramAccountDto[] {
  const state = connectionState(connection, now);
  const rows = db
    .select({
      discovered: metaInstagramAccounts,
      account: socialAccounts,
      workspaceName: workspaces.name,
      brandName: brands.name,
    })
    .from(metaInstagramAccounts)
    .leftJoin(
      socialAccounts,
      eq(socialAccounts.instagramUserId, metaInstagramAccounts.instagramUserId),
    )
    .leftJoin(workspaces, eq(workspaces.id, socialAccounts.workspaceId))
    .leftJoin(brands, eq(brands.id, socialAccounts.brandId))
    .where(eq(metaInstagramAccounts.connectionId, connection.id))
    .orderBy(asc(metaInstagramAccounts.username))
    .all();
  return rows.map(({ discovered, account, workspaceName, brandName }) => ({
    id: discovered.id,
    username: discovered.username,
    available: discovered.unavailableSince === null,
    unavailableSince: discovered.unavailableSince?.toISOString() ?? null,
    assignment:
      account === null || workspaceName === null || brandName === null
        ? null
        : {
            accountId: account.id,
            workspaceId: account.workspaceId,
            workspaceName,
            brandId: account.brandId,
            brandName,
            connectionStatus:
              account.connectionStatus === 'connected' ? state : account.connectionStatus,
          },
  }));
}

function workspaceOptions(db: Database, organisationId: string): InstagramWorkspaceOptionDto[] {
  const rows = db
    .select({ workspace: workspaces, brand: brands })
    .from(workspaces)
    .leftJoin(brands, eq(brands.workspaceId, workspaces.id))
    .where(eq(workspaces.organisationId, organisationId))
    .orderBy(asc(workspaces.name), asc(brands.name))
    .all();
  const byWorkspace = new Map<
    string,
    InstagramWorkspaceOptionDto & { brands: { id: string; name: string }[] }
  >();
  for (const { workspace, brand } of rows) {
    let entry = byWorkspace.get(workspace.id);
    if (entry === undefined) {
      entry = { id: workspace.id, name: workspace.name, brands: [] };
      byWorkspace.set(workspace.id, entry);
    }
    if (brand !== null) entry.brands.push({ id: brand.id, name: brand.name });
  }
  return [...byWorkspace.values()];
}

/** What the "Instagram accounts" page shows. Never contains the token or an Instagram ID. */
export function getInstagramOverview(
  db: Database,
  organisationId: string,
  now: Date,
): InstagramOverviewDto {
  const connection = getOrganisationConnection(db, organisationId);
  return {
    organisationId,
    connection:
      connection === undefined
        ? null
        : {
            id: connection.id,
            state: connectionState(connection, now),
            expiresAt:
              connection.tokenCiphertext === null
                ? null
                : (connection.expiresAt?.toISOString() ?? null),
            refreshedAt: connection.refreshedAt?.toISOString() ?? null,
          },
    accounts: connection === undefined ? [] : accountDtos(db, connection, now),
    workspaces: workspaceOptions(db, organisationId),
  };
}

/**
 * Routes behind sign-in for the organisation's Instagram accounts. Only an organisation owner
 * or admin may use any of them. The login itself starts in `oauth-routes.ts`.
 */
export function instagramRoutes(deps: InstagramRoutesDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  /** The organisation's connection, or a 404 when there is none. */
  function connectionOf(organisationId: string): MetaConnection {
    const connection = getOrganisationConnection(db, organisationId);
    if (connection === undefined) throw notFound('Instagram has not been connected yet.');
    return connection;
  }

  function discoveredOf(connection: MetaConnection, id: string): MetaInstagramAccount {
    const row = db
      .select()
      .from(metaInstagramAccounts)
      .where(
        and(
          eq(metaInstagramAccounts.id, id),
          eq(metaInstagramAccounts.connectionId, connection.id),
        ),
      )
      .get();
    if (row === undefined) throw notFound('Instagram account not found.');
    return row;
  }

  function accountDto(connection: MetaConnection, id: string): InstagramAccountDto {
    const dto = accountDtos(db, connection, now()).find((item) => item.id === id);
    if (dto === undefined) throw notFound('Instagram account not found.');
    return dto;
  }

  router.get('/organisations/:organisationId/instagram', (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireOrganisationManager(db, currentUser(c).id, organisationId);
    c.header('Cache-Control', 'no-store');
    return c.json({ overview: getInstagramOverview(db, organisationId, now()) });
  });

  router.put('/organisations/:organisationId/instagram/accounts/:id/assignment', async (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireOrganisationManager(db, currentUser(c).id, organisationId);
    const connection = connectionOf(organisationId);
    const discovered = discoveredOf(connection, uuidParam(c, 'id'));
    const body = await parseBody(assignInstagramAccountRequestSchema, c);
    try {
      assignInstagramAccount(db, connection, discovered, {
        organisationId,
        workspaceId: body.workspaceId.toLowerCase(),
        brandId: body.brandId.toLowerCase(),
        now: now(),
      });
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    return c.json({ account: accountDto(connection, discovered.id) });
  });

  router.delete('/organisations/:organisationId/instagram/accounts/:id/assignment', (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireOrganisationManager(db, currentUser(c).id, organisationId);
    const connection = connectionOf(organisationId);
    const discovered = discoveredOf(connection, uuidParam(c, 'id'));
    try {
      unassignInstagramAccount(db, discovered, now());
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    return c.json({ account: accountDto(connection, discovered.id) });
  });

  router.post('/organisations/:organisationId/instagram/refresh', async (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireOrganisationManager(db, currentUser(c).id, organisationId);
    const connection = connectionOf(organisationId);
    const state = connectionState(connection, now());
    if (state === 'not_connected' || connection.tokenCiphertext === null) {
      throw conflict('Instagram is not connected. Connect it first.');
    }
    if (state === 'needs_attention') {
      throw conflict('The Instagram login needs to be made again. Reconnect Instagram first.');
    }
    if (deps.appSecret === undefined || deps.appSecret === '') {
      throw conflict('Meta app secret is not configured, so the accounts cannot be refreshed.');
    }

    let token: string;
    try {
      token = await decryptToken(connection.tokenCiphertext, deps.appSecret, connection.id);
    } catch {
      markConnectionNeedsAttention(db, connection.id, now());
      throw conflict(
        'The stored Instagram login could not be read. This happens after the Meta app secret changes. Reconnect Instagram.',
      );
    }

    try {
      const accounts = await discoverAccounts(deps.graph, token);
      const refreshedAt = now();
      db.transaction((tx) => {
        applyDiscovery(tx, connection, accounts, refreshedAt);
        tx.update(metaConnections)
          .set({ refreshedAt, updatedAt: refreshedAt })
          .where(eq(metaConnections.id, connection.id))
          .run();
      });
    } catch (error) {
      if (error instanceof GraphError) {
        logger.error('Instagram account refresh failed', { organisationId, error });
        if (classifyGraphError(error) === 'token') {
          markConnectionNeedsAttention(db, connection.id, now());
          throw conflict('Meta no longer accepts the Instagram login. Reconnect Instagram.');
        }
        throw conflict(
          'Meta did not answer as expected, so the accounts were not refreshed. Try again.',
        );
      }
      throw error;
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ overview: getInstagramOverview(db, organisationId, now()) });
  });

  router.delete('/organisations/:organisationId/instagram/connection', (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireOrganisationManager(db, currentUser(c).id, organisationId);
    const connection = connectionOf(organisationId);
    const at = now();
    db.transaction((tx) => {
      // The token is deleted. Accounts, assignments and history stay, so connecting again restores them.
      tx.update(metaConnections)
        .set({ tokenCiphertext: null, expiresAt: null, status: 'not_connected', updatedAt: at })
        .where(eq(metaConnections.id, connection.id))
        .run();
      tx.update(socialAccounts)
        .set({ connectionStatus: 'not_connected', updatedAt: at })
        .where(eq(socialAccounts.metaConnectionId, connection.id))
        .run();
    });
    return c.json({ overview: getInstagramOverview(db, organisationId, at) });
  });

  return router;
}
