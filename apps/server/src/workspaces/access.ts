import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { WorkspaceDto } from '@sp/contracts';
import type { Brand, Database, Workspace } from '@sp/database';
import { schema } from '@sp/database';

/**
 * Every rule about who may see or change a workspace lives in this file.
 *
 * - An organisation owner or admin sees and manages every workspace in that organisation.
 * - Anyone else sees only workspaces they are a member of, and manages only those where
 *   their workspace role is admin.
 * - No access is reported exactly like "does not exist", so IDs cannot be probed.
 */

const { workspaces, organisationMemberships, workspaceMemberships, brands } = schema;

export interface WorkspaceAccess {
  readonly workspace: Workspace;
  readonly canManage: boolean;
}

const ORGANISATION_MANAGER_ROLES = ['owner', 'admin'] as const;

/** Columns and joins shared by every access query, parameterised by the user. */
function accessQuery(db: Database, userId: string) {
  return db
    .select({
      workspace: workspaces,
      organisationRole: organisationMemberships.role,
      workspaceRole: workspaceMemberships.role,
    })
    .from(workspaces)
    .leftJoin(
      organisationMemberships,
      and(
        eq(organisationMemberships.organisationId, workspaces.organisationId),
        eq(organisationMemberships.userId, userId),
      ),
    )
    .leftJoin(
      workspaceMemberships,
      and(
        eq(workspaceMemberships.workspaceId, workspaces.id),
        eq(workspaceMemberships.userId, userId),
      ),
    );
}

/** The SQL form of "this user may see this workspace". */
const visible = or(
  inArray(organisationMemberships.role, ORGANISATION_MANAGER_ROLES),
  sql`${workspaceMemberships.id} is not null`,
);

function toAccess(row: {
  workspace: Workspace;
  organisationRole: 'owner' | 'admin' | 'member' | null;
  workspaceRole: string | null;
}): WorkspaceAccess {
  const organisationManager = row.organisationRole === 'owner' || row.organisationRole === 'admin';
  return {
    workspace: row.workspace,
    canManage: organisationManager || row.workspaceRole === 'admin',
  };
}

export async function listAccessibleWorkspaces(
  db: Database,
  userId: string,
): Promise<WorkspaceAccess[]> {
  const rows = await accessQuery(db, userId).where(visible).orderBy(workspaces.name);
  return rows.map(toAccess);
}

/** Undefined when the workspace does not exist or the user may not see it. */
export async function getWorkspaceAccess(
  db: Database,
  userId: string,
  workspaceId: string,
): Promise<WorkspaceAccess | undefined> {
  const rows = await accessQuery(db, userId)
    .where(and(eq(workspaces.id, workspaceId), visible))
    .limit(1);
  const row = rows[0];
  return row === undefined ? undefined : toAccess(row);
}

export interface BrandAccess extends WorkspaceAccess {
  readonly brand: Brand;
}

/** Undefined when the brand does not exist or the user may not see its workspace. */
export async function getBrandAccess(
  db: Database,
  userId: string,
  brandId: string,
): Promise<BrandAccess | undefined> {
  const found = await db.select().from(brands).where(eq(brands.id, brandId)).limit(1);
  const brand = found[0];
  if (brand === undefined) return undefined;
  const access = await getWorkspaceAccess(db, userId, brand.workspaceId);
  return access === undefined ? undefined : { ...access, brand };
}

/** True when the user is an owner or admin of the organisation. */
export async function canManageOrganisation(
  db: Database,
  userId: string,
  organisationId: string,
): Promise<boolean> {
  const rows = await db
    .select({ role: organisationMemberships.role })
    .from(organisationMemberships)
    .where(
      and(
        eq(organisationMemberships.organisationId, organisationId),
        eq(organisationMemberships.userId, userId),
        inArray(organisationMemberships.role, ORGANISATION_MANAGER_ROLES),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export function toWorkspaceDto({ workspace, canManage }: WorkspaceAccess): WorkspaceDto {
  return {
    id: workspace.id,
    organisationId: workspace.organisationId,
    name: workspace.name,
    slug: workspace.slug,
    description: workspace.description,
    timezone: workspace.timezone,
    status: workspace.status,
    canManage,
  };
}
