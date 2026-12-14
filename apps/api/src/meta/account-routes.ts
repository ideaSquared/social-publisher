import { and, eq, gt, isNotNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { PLATFORM_RULES, linkMetaAccountsRequestSchema } from '@sp/contracts';
import type { MetaPendingConnectionDto } from '@sp/contracts';
import { getAccountDto, listAccountDtos } from '../accounts/routes.js';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import {
  HttpError,
  conflict,
  forbidden,
  invalid,
  isUniqueViolation,
  notFound,
  parseBody,
  uuidParam,
} from '../http/errors.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { PENDING_LIFETIME_MS, removeConnectionIfUnused } from './connections.js';

const { metaConnections, socialAccounts, brands } = schema;

/** Thrown inside a transaction to roll it back with a message for the user. */
class LinkProblem extends Error {}

function requireManage(db: Database, userId: string, workspaceId: string) {
  const access = getWorkspaceAccess(db, userId, workspaceId);
  if (access === undefined) throw notFound('Workspace not found.');
  if (!access.canManage) throw forbidden('You cannot connect accounts in this workspace.');
  return access;
}

/** Routes behind sign-in: choosing which discovered accounts belong to a workspace, and disconnecting. */
export function metaAccountRoutes(db: Database, now: () => Date = () => new Date()): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/workspaces/:workspaceId/meta/pending', (c) => {
    const access = requireManage(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    const workspaceId = access.workspace.id;
    const cutoff = new Date(now().getTime() - PENDING_LIFETIME_MS);
    const pending = db
      .select()
      .from(metaConnections)
      .where(
        and(
          eq(metaConnections.workspaceId, workspaceId),
          isNotNull(metaConnections.discovered),
          gt(metaConnections.createdAt, cutoff),
        ),
      )
      .orderBy(metaConnections.createdAt)
      .all();
    const accounts = db
      .select()
      .from(socialAccounts)
      .where(
        and(eq(socialAccounts.workspaceId, workspaceId), eq(socialAccounts.platform, 'instagram')),
      )
      .all();
    const connections: MetaPendingConnectionDto[] = pending.map((connection) => ({
      id: connection.id,
      createdAt: connection.createdAt.toISOString(),
      expiresAt: connection.expiresAt?.toISOString() ?? null,
      accounts: (connection.discovered ?? []).map((found) => ({
        instagramUserId: found.instagramUserId,
        username: found.username,
        linkedAccountId:
          accounts.find((account) => account.instagramUserId === found.instagramUserId)?.id ?? null,
        matchingAccountId:
          accounts.find(
            (account) =>
              account.instagramUserId === null && account.handle === found.username.toLowerCase(),
          )?.id ?? null,
      })),
    }));
    c.header('Cache-Control', 'no-store');
    return c.json({ connections });
  });

  router.post('/workspaces/:workspaceId/meta/link', async (c) => {
    const user = currentUser(c);
    const access = requireManage(db, user.id, uuidParam(c, 'workspaceId'));
    const workspaceId = access.workspace.id;
    const body = await parseBody(linkMetaAccountsRequestSchema, c);

    const connection = db
      .select()
      .from(metaConnections)
      .where(
        and(
          eq(metaConnections.id, body.connectionId),
          eq(metaConnections.workspaceId, workspaceId),
        ),
      )
      .get();
    if (connection === undefined || connection.discovered === null) {
      throw notFound('That Instagram login is no longer available. Connect Instagram again.');
    }
    const offered = new Map(connection.discovered.map((found) => [found.instagramUserId, found]));
    const seen = new Set<string>();
    for (const link of body.links) {
      if (!offered.has(link.instagramUserId)) {
        throw invalid([
          { path: 'links', message: 'That Instagram account was not part of this login.' },
        ]);
      }
      if (seen.has(link.instagramUserId)) {
        throw invalid([{ path: 'links', message: 'Each Instagram account can be chosen once.' }]);
      }
      seen.add(link.instagramUserId);
    }

    try {
      db.transaction((tx) => {
        const replaced = new Set<string>();
        for (const link of body.links) {
          const found = offered.get(link.instagramUserId);
          if (found === undefined) continue;
          let accountId: string;
          let previousConnection: string | null = null;
          if ('accountId' in link) {
            const existing = tx
              .select()
              .from(socialAccounts)
              .where(
                and(
                  eq(socialAccounts.id, link.accountId),
                  eq(socialAccounts.workspaceId, workspaceId),
                ),
              )
              .get();
            if (existing === undefined || existing.platform !== 'instagram') {
              throw new LinkProblem('One of the chosen accounts does not exist in this workspace.');
            }
            if (
              existing.instagramUserId !== null &&
              existing.instagramUserId !== found.instagramUserId
            ) {
              throw new LinkProblem(
                `@${existing.handle} is already connected to a different Instagram account. Disconnect it first.`,
              );
            }
            accountId = existing.id;
            previousConnection = existing.metaConnectionId;
          } else {
            const brand = tx
              .select()
              .from(brands)
              .where(and(eq(brands.id, link.brandId), eq(brands.workspaceId, workspaceId)))
              .get();
            if (brand === undefined)
              throw new LinkProblem('One of the chosen brands does not exist.');
            if (!PLATFORM_RULES.instagram.handlePattern.test(found.username)) {
              throw new LinkProblem(`@${found.username} is not a handle this app can store.`);
            }
            accountId = tx
              .insert(socialAccounts)
              .values({
                workspaceId,
                brandId: brand.id,
                platform: 'instagram',
                handle: found.username.toLowerCase(),
              })
              .returning({ id: socialAccounts.id })
              .get().id;
          }
          tx.update(socialAccounts)
            .set({
              instagramUserId: found.instagramUserId,
              metaConnectionId: connection.id,
              connectionStatus: 'connected',
              updatedAt: now(),
            })
            .where(eq(socialAccounts.id, accountId))
            .run();
          if (previousConnection !== null && previousConnection !== connection.id) {
            replaced.add(previousConnection);
          }
        }
        // The choice is made: the unchosen accounts are forgotten.
        tx.update(metaConnections)
          .set({ discovered: null })
          .where(eq(metaConnections.id, connection.id))
          .run();
        for (const id of replaced) removeConnectionIfUnused(tx, id);
      });
    } catch (error) {
      if (error instanceof LinkProblem) throw conflict(error.message);
      if (isUniqueViolation(error)) {
        throw conflict(
          'One of those accounts, or its handle, is already in use. Link it to the existing account instead.',
        );
      }
      throw error;
    }
    return c.json({ accounts: listAccountDtos(db, workspaceId) });
  });

  router.delete('/workspaces/:workspaceId/meta/pending/:connectionId', (c) => {
    const access = requireManage(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    const connectionId = uuidParam(c, 'connectionId');
    const connection = db
      .select()
      .from(metaConnections)
      .where(
        and(
          eq(metaConnections.id, connectionId),
          eq(metaConnections.workspaceId, access.workspace.id),
        ),
      )
      .get();
    if (connection === undefined) throw notFound('That Instagram login is no longer available.');
    db.update(metaConnections)
      .set({ discovered: null })
      .where(eq(metaConnections.id, connection.id))
      .run();
    removeConnectionIfUnused(db, connection.id);
    return c.body(null, 204);
  });

  router.post('/accounts/:accountId/disconnect', (c) => {
    const accountId = uuidParam(c, 'accountId');
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) throw forbidden('You cannot disconnect this account.');
    db.transaction((tx) => {
      tx.update(socialAccounts)
        .set({
          instagramUserId: null,
          metaConnectionId: null,
          connectionStatus: 'not_connected',
          updatedAt: now(),
        })
        .where(eq(socialAccounts.id, account.id))
        .run();
      if (account.metaConnectionId !== null) removeConnectionIfUnused(tx, account.metaConnectionId);
    });
    const dto = getAccountDto(db, account.id);
    if (dto === undefined) throw new HttpError(500, 'internal_error', 'Something went wrong.');
    return c.json({ account: dto });
  });

  return router;
}
