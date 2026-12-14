import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  bulkAccountsRequestSchema,
  createSocialAccountRequestSchema,
  formatPlatformAccount,
  isCreatedStatus,
  matchKey,
  matchPlatform,
} from '@sp/contracts';
import type {
  BulkAccountRow,
  BulkAccountsResponse,
  BulkCountsDto,
  BulkRowResultDto,
  BulkTargetDto,
  CreateSocialAccountRequest,
  Platform,
} from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Brand, Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { isUniqueViolation, parseBody } from '../http/errors.js';
import { listAccessibleWorkspaces } from '../workspaces/access.js';
import type { WorkspaceAccess } from '../workspaces/access.js';
import { insertSocialAccount } from './routes.js';

const { socialAccounts, brands, workspaces } = schema;

type Settings = ReturnType<typeof bulkAccountsRequestSchema.parse>;

interface Planned {
  readonly index: number;
  readonly brand: Brand;
  readonly values: CreateSocialAccountRequest;
}

interface Plan {
  readonly rows: BulkRowResultDto[];
  readonly planned: Planned[];
  readonly targets: BulkTargetDto[];
}

type BrandMatch =
  | { readonly kind: 'brand'; readonly brand: Brand }
  | { readonly kind: 'candidates'; readonly brands: readonly Brand[] };

const accountKey = (platform: Platform, name: string): string =>
  `${platform}\n${name.toLowerCase()}`;

/**
 * Works out what each row would do, from the real rules and the current data. It writes nothing.
 * Creating uses the same plan, so a preview and the creation cannot disagree.
 */
function planRows(db: Database, userId: string, request: Settings): Plan {
  const accessible = listAccessibleWorkspaces(db, userId);
  const accessById = new Map<string, WorkspaceAccess>(
    accessible.map((access) => [access.workspace.id, access]),
  );
  const visibleBrands = db
    .select()
    .from(brands)
    .orderBy(brands.name)
    .all()
    .filter((brand) => accessById.has(brand.workspaceId));
  const brandById = new Map(visibleBrands.map((brand) => [brand.id, brand]));

  const existing = new Map(
    db
      .select({
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
        workspaceId: socialAccounts.workspaceId,
        workspaceName: workspaces.name,
        brandName: brands.name,
      })
      .from(socialAccounts)
      .innerJoin(brands, eq(brands.id, socialAccounts.brandId))
      .innerJoin(workspaces, eq(workspaces.id, socialAccounts.workspaceId))
      .all()
      .map((row) => [accountKey(row.platform, row.handle), row] as const),
  );

  const targets: BulkTargetDto[] = accessible
    .filter((access) => access.canManage)
    .map((access) => ({
      workspaceId: access.workspace.id,
      workspaceName: access.workspace.name,
      brands: visibleBrands
        .filter((brand) => brand.workspaceId === access.workspace.id)
        .map((brand) => ({ id: brand.id, name: brand.name })),
    }))
    .filter((target) => target.brands.length > 0);

  /** The brand a Brand cell names: a brand name first, then a workspace name. */
  function matchBrand(key: string): BrandMatch | undefined {
    if (key === '') return undefined;
    const byBrand = visibleBrands.filter((brand) => matchKey(brand.name) === key);
    if (byBrand.length === 1 && byBrand[0] !== undefined) {
      return { kind: 'brand', brand: byBrand[0] };
    }
    if (byBrand.length > 1) return { kind: 'candidates', brands: byBrand };
    const byWorkspace = accessible.filter((access) => matchKey(access.workspace.name) === key);
    const inWorkspaces = visibleBrands.filter((brand) =>
      byWorkspace.some((access) => access.workspace.id === brand.workspaceId),
    );
    if (inWorkspaces.length === 1 && inWorkspaces[0] !== undefined) {
      return { kind: 'brand', brand: inWorkspaces[0] };
    }
    return inWorkspaces.length > 1 ? { kind: 'candidates', brands: inWorkspaces } : undefined;
  }

  const rows: BulkRowResultDto[] = [];
  const planned: Planned[] = [];
  const claimed = new Map<string, number>();

  request.rows.forEach((row: BulkAccountRow, index) => {
    const brandKey = matchKey(row.brand);
    const platform = matchPlatform(row.platform);
    const base = {
      index,
      line: row.line,
      platform,
      account: row.handle,
      brandValue: row.brand,
      brandKey,
      workspaceName: null,
      brandName: null,
      candidateBrandIds: [] as readonly string[],
    };
    const done = (
      outcome: BulkRowResultDto['outcome'],
      message: string,
      extra: Partial<BulkRowResultDto> = {},
    ): void => {
      rows.push({ ...base, outcome, message, ...extra });
    };

    if (platform === null) {
      done(
        'problem',
        row.platform === ''
          ? 'The platform is missing.'
          : `"${row.platform}" is not a platform this app supports.`,
      );
      return;
    }
    if (!isCreatedStatus(row.status) && !request.includeNotCreated) {
      done('not_created', 'Skipped: account status is Not created.');
      return;
    }
    if (row.handle === '') {
      done('problem', 'The handle is missing.');
      return;
    }

    // The single-account schema decides what a valid name and profile address are.
    const parsed = createSocialAccountRequestSchema.safeParse({
      platform,
      handle: row.handle,
      ...(row.profileUrl === '' ? {} : { profileUrl: row.profileUrl }),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue?.path[0];
      const message = issue?.message ?? 'This row is not valid.';
      done('problem', field === 'profileUrl' ? `Profile address: ${message}` : message);
      return;
    }
    const values = parsed.data;
    const account = formatPlatformAccount(platform, values.handle);
    const key = accountKey(platform, values.handle);

    const found = existing.get(key);
    if (found !== undefined) {
      const visible = accessById.has(found.workspaceId);
      done(
        'exists',
        visible
          ? `Already exists in ${found.workspaceName}, brand ${found.brandName}.`
          : 'Already exists in a workspace you cannot see.',
        {
          account,
          workspaceName: visible ? found.workspaceName : null,
          brandName: visible ? found.brandName : null,
        },
      );
      return;
    }
    const earlier = claimed.get(key);
    if (earlier !== undefined) {
      done('problem', `Duplicate of line ${earlier} in this list.`, { account });
      return;
    }
    claimed.set(key, row.line);

    if (platform === 'instagram' && !request.includeInstagram) {
      done(
        'instagram',
        'Instagram accounts are connected on the Meta accounts page, not added here.',
        { account },
      );
      return;
    }

    let match = matchBrand(brandKey);
    if (match === undefined || match.kind === 'candidates') {
      const chosen = brandById.get(request.brandChoices[brandKey] ?? '');
      if (chosen !== undefined) {
        match = { kind: 'brand', brand: chosen };
      } else {
        const candidates = match?.brands ?? [];
        done(
          'needs_brand',
          candidates.length > 0
            ? `"${row.brand}" matches more than one brand. Choose one.`
            : row.brand === ''
              ? 'No brand given. Choose one.'
              : `No brand or workspace matches "${row.brand}". Choose one.`,
          { account, candidateBrandIds: candidates.map((brand) => brand.id) },
        );
        return;
      }
    }

    const brand = match.brand;
    const access = accessById.get(brand.workspaceId);
    if (access === undefined || !access.canManage) {
      done('problem', `You cannot add accounts to ${access?.workspace.name ?? 'that workspace'}.`, {
        account,
      });
      return;
    }
    const note = platform === 'instagram' ? ' as an account that is not connected' : '';
    done('will_add', `Will be added${note} to ${access.workspace.name}, brand ${brand.name}.`, {
      account,
      workspaceName: access.workspace.name,
      brandName: brand.name,
    });
    planned.push({ index, brand, values });
  });

  return { rows, planned, targets };
}

function countRows(rows: readonly BulkRowResultDto[]): BulkCountsDto {
  const count = (outcome: BulkRowResultDto['outcome']): number =>
    rows.filter((row) => row.outcome === outcome).length;
  return {
    willAdd: count('will_add'),
    exists: count('exists'),
    notCreated: count('not_created'),
    instagram: count('instagram'),
    needsBrand: count('needs_brand'),
    problems: count('problem'),
  };
}

const previewOf = (plan: Plan): BulkAccountsResponse['preview'] => ({
  rows: plan.rows,
  counts: countRows(plan.rows),
  targets: plan.targets,
});

/**
 * Checks every row, and when `dryRun` is false creates all rows that will be added, in one
 * transaction. If any row that the preview promised can no longer be added, nothing is created.
 */
export function runBulkAccounts(
  db: Database,
  userId: string,
  request: Settings,
): BulkAccountsResponse {
  const plan = planRows(db, userId, request);
  if (request.dryRun) return { preview: previewOf(plan), added: null, refused: null };

  const expected = request.expectedIndexes ?? plan.planned.map((item) => item.index);
  const chosen = plan.planned.filter((item) => expected.includes(item.index));
  const refuse = (message: string): BulkAccountsResponse => ({
    preview: previewOf(planRows(db, userId, request)),
    added: null,
    refused: message,
  });
  const stale = 'Some rows can no longer be added. Nothing was created. Check the list again.';
  if (chosen.length !== new Set(expected).size) return refuse(stale);
  if (chosen.length === 0) return refuse('There is nothing to add.');

  try {
    db.transaction((tx) => {
      for (const item of chosen) insertSocialAccount(tx, item.brand, item.values);
    });
  } catch (error) {
    if (isUniqueViolation(error)) return refuse(stale);
    throw error;
  }

  const byWorkspace = new Map<string, { workspaceName: string; count: number }>();
  for (const item of chosen) {
    const row = plan.rows[item.index];
    const entry = byWorkspace.get(item.brand.workspaceId) ?? {
      workspaceName: row?.workspaceName ?? '',
      count: 0,
    };
    byWorkspace.set(item.brand.workspaceId, { ...entry, count: entry.count + 1 });
  }
  const added = {
    total: chosen.length,
    byWorkspace: [...byWorkspace].map(([workspaceId, entry]) => ({ workspaceId, ...entry })),
  };
  // The rows now show as existing, which is what the result screen lists.
  return { preview: previewOf(planRows(db, userId, request)), added, refused: null };
}

/** Mounted behind `requireUser`. */
export function bulkAccountRoutes(db: Database): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  router.post('/accounts/bulk', async (c) => {
    const body = await parseBody(bulkAccountsRequestSchema, c);
    return c.json(runBulkAccounts(db, currentUser(c).id, body));
  });
  return router;
}
