import { and, eq, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import { Hono } from 'hono';
import {
  createSocialAccountRequestSchema,
  platformUrlProblem,
  updateSocialAccountRequestSchema,
  workspaceScopeQuerySchema,
} from '@sp/contracts';
import type {
  AccountLastTestDto,
  AccountListDto,
  AccountListItemDto,
  CreateSocialAccountRequest,
  SocialAccountDto,
} from '@sp/contracts';
import { appDeletionOf, lastTestsByAccount } from '../account-tests/service.js';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type {
  Database,
  LinkedinConnection,
  LinkedinPage,
  SocialAccount,
  TiktokConnection,
  YoutubeConnection,
} from '../db/index.js';
import { schema } from '../db/index.js';
import {
  conflict,
  forbidden,
  invalid,
  isForeignKeyViolation,
  isUniqueViolation,
  notFound,
  parse,
  parseBody,
  uuidParam,
} from '../http/errors.js';
import { resolveScope } from '../overview/scope.js';
import { getBrandAccess, getWorkspaceAccess } from '../workspaces/access.js';
import { toTiktokDto } from '../tiktok/dto.js';
import { toYoutubeDto } from '../youtube/dto.js';
import { loginEndsAt } from '../linkedin/access.js';
import { toLinkedinAccountDto } from '../linkedin/pages.js';
import { publishModeOf } from './publish-mode.js';

const {
  socialAccounts,
  brands,
  metaConnections,
  workspaces,
  tiktokConnections,
  youtubeConnections,
  linkedinConnections,
  linkedinPages,
} = schema;

/**
 * A login that has passed its expiry no longer works, so the account shows as needing to be
 * connected again even though nothing has tried to use it yet.
 */
export function effectiveConnectionStatus(
  status: SocialAccount['connectionStatus'],
  expiresAt: Date | null,
  now: Date = new Date(),
): SocialAccount['connectionStatus'] {
  if (status === 'connected' && expiresAt !== null && expiresAt.getTime() <= now.getTime()) {
    return 'needs_attention';
  }
  return status;
}

export function toAccountDto(
  account: SocialAccount,
  brandName: string,
  connectionExpiresAt: Date | null = null,
  extras: {
    readonly instagramDeleteState?: 'unknown' | 'works' | 'refused' | null;
    readonly lastTest?: AccountLastTestDto | null;
    readonly tiktok?: TiktokConnection | undefined;
    readonly youtube?: YoutubeConnection | undefined;
    readonly linkedin?: LinkedinConnection | undefined;
    readonly linkedinPage?: LinkedinPage | undefined;
  } = {},
): SocialAccountDto {
  const connected = account.connectionStatus !== 'not_connected';
  const publishMode = publishModeOf(account);
  // A LinkedIn login ends on a known date (60 days, or the refresh token's year).
  const linkedinLogin =
    account.platform === 'linkedin' && extras.linkedin !== undefined ? extras.linkedin : undefined;
  const expiresAt =
    connectionExpiresAt ?? (linkedinLogin === undefined ? null : loginEndsAt(linkedinLogin));
  return {
    id: account.id,
    workspaceId: account.workspaceId,
    brandId: account.brandId,
    brandName,
    platform: account.platform,
    handle: account.handle,
    profileUrl: account.profileUrl,
    displayName: account.displayName,
    connectionStatus: effectiveConnectionStatus(account.connectionStatus, expiresAt),
    publishMode,
    connectionExpiresAt: connected ? (expiresAt?.toISOString() ?? null) : null,
    // The name and channel only. The address is a secret and has no place in a response.
    discordWebhook:
      account.discordWebhookCiphertext === null
        ? null
        : {
            name: account.discordWebhookName ?? '',
            channelId: account.discordChannelId ?? '',
          },
    tiktok: toTiktokDto(extras.tiktok),
    youtube: toYoutubeDto(extras.youtube),
    linkedin: toLinkedinAccountDto(account, linkedinLogin, extras.linkedinPage, new Date()),
    postiz:
      account.platform === 'tiktok' && account.postizIntegrationId !== null
        ? {
            integrationId: account.postizIntegrationId,
            channelName: account.postizChannelName ?? '',
          }
        : null,
    appDeletion: appDeletionOf(
      account.platform,
      extras.instagramDeleteState ?? null,
      publishMode === 'automatic',
    ),
    lastTest: extras.lastTest ?? null,
  };
}

const accountSelection = {
  account: socialAccounts,
  brandName: brands.name,
  expiresAt: metaConnections.expiresAt,
  instagramState: metaConnections.instagramDeleteState,
  tiktok: tiktokConnections,
  youtube: youtubeConnections,
  linkedin: linkedinConnections,
  linkedinPage: linkedinPages,
};

/** The LinkedIn login an account is linked to, and the page it posts to. */
const linkedinJoin = eq(linkedinConnections.id, socialAccounts.linkedinConnectionId);
const linkedinPageJoin = and(
  eq(linkedinPages.connectionId, socialAccounts.linkedinConnectionId),
  eq(linkedinPages.organizationId, socialAccounts.platformAccountId),
);

/** One account as the API shows it, or undefined when it does not exist. */
export function getAccountDto(db: Database, accountId: string): SocialAccountDto | undefined {
  const row = db
    .select(accountSelection)
    .from(socialAccounts)
    .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
    .leftJoin(metaConnections, eq(metaConnections.id, socialAccounts.metaConnectionId))
    .leftJoin(tiktokConnections, eq(tiktokConnections.socialAccountId, socialAccounts.id))
    .leftJoin(youtubeConnections, eq(youtubeConnections.socialAccountId, socialAccounts.id))
    .leftJoin(linkedinConnections, linkedinJoin)
    .leftJoin(linkedinPages, linkedinPageJoin)
    .where(eq(socialAccounts.id, accountId))
    .get();
  if (row === undefined) return undefined;
  const lastTest = lastTestsByAccount(db, [row.account.id], new Date()).get(row.account.id);
  return toAccountDto(row.account, row.brandName, row.expiresAt, {
    instagramDeleteState: row.instagramState,
    lastTest: lastTest ?? null,
    tiktok: row.tiktok ?? undefined,
    youtube: row.youtube ?? undefined,
    linkedin: row.linkedin ?? undefined,
    linkedinPage: row.linkedinPage ?? undefined,
  });
}

export function listAccountDtos(db: Database, workspaceId: string): SocialAccountDto[] {
  const rows = db
    .select(accountSelection)
    .from(socialAccounts)
    .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
    .leftJoin(metaConnections, eq(metaConnections.id, socialAccounts.metaConnectionId))
    .leftJoin(tiktokConnections, eq(tiktokConnections.socialAccountId, socialAccounts.id))
    .leftJoin(youtubeConnections, eq(youtubeConnections.socialAccountId, socialAccounts.id))
    .leftJoin(linkedinConnections, linkedinJoin)
    .leftJoin(linkedinPages, linkedinPageJoin)
    .where(eq(socialAccounts.workspaceId, workspaceId))
    .orderBy(brands.name, socialAccounts.platform, socialAccounts.handle)
    .all();
  const tests = lastTestsByAccount(
    db,
    rows.map((row) => row.account.id),
    new Date(),
  );
  return rows.map((row) =>
    toAccountDto(row.account, row.brandName, row.expiresAt, {
      instagramDeleteState: row.instagramState,
      lastTest: tests.get(row.account.id) ?? null,
      tiktok: row.tiktok ?? undefined,
      youtube: row.youtube ?? undefined,
      linkedin: row.linkedin ?? undefined,
      linkedinPage: row.linkedinPage ?? undefined,
    }),
  );
}

/** Every account in the given workspaces, with the workspace name, in the order the contract says. */
export function listAccountItems(
  db: Database,
  workspaceIds: readonly string[],
): AccountListItemDto[] {
  if (workspaceIds.length === 0) return [];
  const rows = db
    .select({ ...accountSelection, workspaceName: workspaces.name })
    .from(socialAccounts)
    .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
    .innerJoin(workspaces, eq(workspaces.id, socialAccounts.workspaceId))
    .leftJoin(metaConnections, eq(metaConnections.id, socialAccounts.metaConnectionId))
    .leftJoin(tiktokConnections, eq(tiktokConnections.socialAccountId, socialAccounts.id))
    .leftJoin(youtubeConnections, eq(youtubeConnections.socialAccountId, socialAccounts.id))
    .leftJoin(linkedinConnections, linkedinJoin)
    .leftJoin(linkedinPages, linkedinPageJoin)
    .where(inList(socialAccounts.workspaceId, [...workspaceIds]))
    .orderBy(
      sql`${workspaces.name} collate nocase`,
      sql`${brands.name} collate nocase`,
      socialAccounts.platform,
      socialAccounts.handle,
    )
    .all();
  const tests = lastTestsByAccount(
    db,
    rows.map((row) => row.account.id),
    new Date(),
  );
  return rows.map((row) => ({
    ...toAccountDto(row.account, row.brandName, row.expiresAt, {
      instagramDeleteState: row.instagramState,
      lastTest: tests.get(row.account.id) ?? null,
      tiktok: row.tiktok ?? undefined,
      youtube: row.youtube ?? undefined,
      linkedin: row.linkedin ?? undefined,
      linkedinPage: row.linkedinPage ?? undefined,
    }),
    workspaceName: row.workspaceName,
  }));
}

/**
 * Adds one account to a brand. The workspace comes from the brand, never from the request.
 * Throws a unique violation when the platform and name are already taken, in any brand.
 */
export function insertSocialAccount(
  db: Pick<Database, 'insert'>,
  brand: { readonly id: string; readonly workspaceId: string },
  body: CreateSocialAccountRequest,
): SocialAccount {
  return db
    .insert(socialAccounts)
    .values({
      workspaceId: brand.workspaceId,
      brandId: brand.id,
      platform: body.platform,
      // Already tidied by the schema: lower case for handles, as written for display names.
      handle: body.handle,
      profileUrl: body.profileUrl ?? null,
      displayName: body.displayName ?? '',
    })
    .returning()
    .get();
}

/** Mounted behind `requireUser`. */
export function accountRoutes(db: Database): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  /** Accounts in every workspace the user can see, or one. */
  router.get('/accounts', (c) => {
    const query = parse(workspaceScopeQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    const body: AccountListDto = { accounts: listAccountItems(db, scope.ids) };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.get('/workspaces/:workspaceId/accounts', (c) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    return c.json({ accounts: listAccountDtos(db, access.workspace.id) });
  });

  router.post('/brands/:brandId/accounts', async (c) => {
    const access = getBrandAccess(db, currentUser(c).id, uuidParam(c, 'brandId'));
    if (access === undefined) throw notFound('Brand not found.');
    if (!access.canManage) throw forbidden('You cannot add accounts to this brand.');
    const body = await parseBody(createSocialAccountRequestSchema, c);
    try {
      const account = insertSocialAccount(db, access.brand, body);
      return c.json({ account: toAccountDto(account, access.brand.name) }, 201);
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Deliberately does not say where: it may be in a workspace this user cannot see.
        throw conflict('That account has already been added.');
      }
      throw error;
    }
  });

  router.patch('/accounts/:accountId', async (c) => {
    const accountId = uuidParam(c, 'accountId');
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) throw forbidden('You cannot change this account.');
    const body = await parseBody(updateSocialAccountRequestSchema, c);
    const profileUrl = body.profileUrl ?? null;
    const problem = profileUrl === null ? null : platformUrlProblem(account.platform, profileUrl);
    if (problem !== null) throw invalid([{ path: 'profileUrl', message: problem }]);
    db.update(socialAccounts)
      .set({ profileUrl, updatedAt: new Date() })
      .where(eq(socialAccounts.id, account.id))
      .run();
    const updated = getAccountDto(db, account.id);
    if (updated === undefined) throw notFound('Account not found.');
    return c.json({ account: updated });
  });

  router.delete('/accounts/:accountId', (c) => {
    const accountId = uuidParam(c, 'accountId');
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) throw forbidden('You cannot remove this account.');
    try {
      db.delete(socialAccounts)
        .where(
          and(
            eq(socialAccounts.id, account.id),
            eq(socialAccounts.workspaceId, account.workspaceId),
          ),
        )
        .run();
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw conflict('Posts still target this account. Remove it from those posts first.');
      }
      throw error;
    }
    return c.body(null, 204);
  });

  return router;
}
