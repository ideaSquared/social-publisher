import type { Database, Workspace } from '../db/index.js';
import { notFound } from '../http/errors.js';
import { listAccessibleWorkspaces } from '../workspaces/access.js';

/** The workspaces one read may cover. */
export interface WorkspaceScope {
  readonly workspaces: readonly Workspace[];
  readonly ids: readonly string[];
  /** Workspace names by ID, for the DTOs. */
  readonly names: ReadonlyMap<string, string>;
}

/**
 * The workspaces the user can see, narrowed to one when `workspaceId` is given. The filter can
 * only narrow: a workspace the user cannot see is a 404, the same as one that does not exist.
 */
export function resolveScope(
  db: Database,
  userId: string,
  workspaceId: string | undefined,
): WorkspaceScope {
  let workspaces = listAccessibleWorkspaces(db, userId).map(({ workspace }) => workspace);
  if (workspaceId !== undefined) {
    workspaces = workspaces.filter((workspace) => workspace.id === workspaceId);
    if (workspaces.length === 0) throw notFound('Workspace not found.');
  }
  return {
    workspaces,
    ids: workspaces.map((workspace) => workspace.id),
    names: new Map(workspaces.map((workspace) => [workspace.id, workspace.name])),
  };
}
