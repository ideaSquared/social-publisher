import { and, eq } from 'drizzle-orm';
import { Router } from 'express';
import { createSocialAccountRequestSchema } from '@sp/contracts';
import type { SocialAccountDto } from '@sp/contracts';
import type { Database, SocialAccount } from '@sp/database';
import { schema } from '@sp/database';
import { currentUser } from '../auth/middleware.js';
import {
  conflict,
  forbidden,
  isForeignKeyViolation,
  isUniqueViolation,
  notFound,
  parseBody,
  uuidParam,
} from '../http/errors.js';
import { getBrandAccess, getWorkspaceAccess } from '../workspaces/access.js';

const { socialAccounts, brands } = schema;

export function toAccountDto(account: SocialAccount, brandName: string): SocialAccountDto {
  return {
    id: account.id,
    workspaceId: account.workspaceId,
    brandId: account.brandId,
    brandName,
    platform: account.platform,
    handle: account.handle,
    displayName: account.displayName,
    connectionStatus: account.connectionStatus,
  };
}

/** Mounted behind `requireUser`. */
export function accountRouter(db: Database): Router {
  const router = Router();

  router.get('/workspaces/:workspaceId/accounts', async (req, res) => {
    const access = await getWorkspaceAccess(db, currentUser(req).id, uuidParam(req, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    const rows = await db
      .select({ account: socialAccounts, brandName: brands.name })
      .from(socialAccounts)
      .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
      .where(eq(socialAccounts.workspaceId, access.workspace.id))
      .orderBy(brands.name, socialAccounts.platform, socialAccounts.handle);
    res.json({ accounts: rows.map((row) => toAccountDto(row.account, row.brandName)) });
  });

  router.post('/brands/:brandId/accounts', async (req, res) => {
    const access = await getBrandAccess(db, currentUser(req).id, uuidParam(req, 'brandId'));
    if (access === undefined) throw notFound('Brand not found.');
    if (!access.canManage) throw forbidden('You cannot add accounts to this brand.');
    const body = parseBody(createSocialAccountRequestSchema, req);
    try {
      const inserted = await db
        .insert(socialAccounts)
        .values({
          // Both IDs come from the access check, never from the request body.
          workspaceId: access.workspace.id,
          brandId: access.brand.id,
          platform: body.platform,
          handle: body.handle.toLowerCase(),
          displayName: body.displayName ?? '',
        })
        .returning();
      const account = inserted[0];
      if (account === undefined) throw new Error('Insert returned no row');
      res.status(201).json({ account: toAccountDto(account, access.brand.name) });
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Deliberately does not say where: it may be in a workspace this user cannot see.
        throw conflict('That account has already been added.');
      }
      throw error;
    }
  });

  router.delete('/accounts/:accountId', async (req, res) => {
    const accountId = uuidParam(req, 'accountId');
    const found = await db
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, accountId))
      .limit(1);
    const account = found[0];
    const access =
      account === undefined
        ? undefined
        : await getWorkspaceAccess(db, currentUser(req).id, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) throw forbidden('You cannot remove this account.');
    try {
      await db
        .delete(socialAccounts)
        .where(
          and(
            eq(socialAccounts.id, account.id),
            eq(socialAccounts.workspaceId, account.workspaceId),
          ),
        );
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw conflict('Posts still target this account. Remove it from those posts first.');
      }
      throw error;
    }
    res.status(204).end();
  });

  return router;
}
