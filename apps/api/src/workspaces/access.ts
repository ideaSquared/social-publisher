import { and, eq, or, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import type { WorkspaceDto } from '@sp/contracts';
import type { Brand, Database, Workspace } from '../db/index.js';
import { schema } from '../db/index.js';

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
const visible = and(
  or(
    inList(organisationMemberships.role, ORGANISATION_MANAGER_ROLES),
    sql`${workspaceMemberships.id} is not null`,
  ),
  // The hidden workspace that holds connection-test posts is never visible to anyone.
  eq(workspaces.isInternal, false),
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

export function listAccessibleWorkspaces(db: Database, userId: string): WorkspaceAccess[] {
  return accessQuery(db, userId).where(visible).orderBy(workspaces.name).all().map(toAccess);
}

/** Undefined when the workspace does not exist or the user may not see it. */
export function getWorkspaceAccess(
  db: Database,
  userId: string,
  workspaceId: string,
): WorkspaceAccess | undefined {
  const row = accessQuery(db, userId)
    .where(and(eq(workspaces.id, workspaceId), visible))
    .get();
  return row === undefined ? undefined : toAccess(row);
}

export interface BrandAccess extends WorkspaceAccess {
  readonly brand: Brand;
}

/** Undefined when the brand does not exist or the user may not see its workspace. */
export function getBrandAccess(
  db: Database,
  userId: string,
  brandId: string,
): BrandAccess | undefined {
  const brand = db.select().from(brands).where(eq(brands.id, brandId)).get();
  if (brand === undefined) return undefined;
  const access = getWorkspaceAccess(db, userId, brand.workspaceId);
  return access === undefined ? undefined : { ...access, brand };
}

/** True when the user is an owner or admin of the organisation. */
export function canManageOrganisation(
  db: Database,
  userId: string,
  organisationId: string,
): boolean {
  return (
    db
      .select({ role: organisationMemberships.role })
      .from(organisationMemberships)
      .where(
        and(
          eq(organisationMemberships.organisationId, organisationId),
          eq(organisationMemberships.userId, userId),
          inList(organisationMemberships.role, ORGANISATION_MANAGER_ROLES),
        ),
      )
      .get() !== undefined
  );
}

/** The organisations the user is an owner or admin of. */
export function listManagedOrganisationIds(db: Database, userId: string): string[] {
  return db
    .select({ organisationId: organisationMemberships.organisationId })
    .from(organisationMemberships)
    .where(
      and(
        eq(organisationMemberships.userId, userId),
        inList(organisationMemberships.role, ORGANISATION_MANAGER_ROLES),
      ),
    )
    .orderBy(organisationMemberships.organisationId)
    .all()
    .map((row) => row.organisationId);
}

/** True when the user belongs to the organisation in any role. */
export function isOrganisationMember(
  db: Database,
  userId: string,
  organisationId: string,
): boolean {
  return (
    db
      .select({ id: organisationMemberships.id })
      .from(organisationMemberships)
      .where(
        and(
          eq(organisationMemberships.organisationId, organisationId),
          eq(organisationMemberships.userId, userId),
        ),
      )
      .get() !== undefined
  );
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
    colour: workspace.colour,
    canManage,
  };
}
