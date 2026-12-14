import { and, eq } from 'drizzle-orm';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@sp/contracts';
import type { Database } from '@sp/database';
import { schema } from '@sp/database';
import { hashPassword } from './auth/passwords.js';
import { deleteUserSessions } from './auth/sessions.js';

const { organisations, workspaces, brands, users, organisationMemberships } = schema;

/** The studio's structure at the start of Slice 0. Each workspace starts with one brand. */
export const INITIAL_ORGANISATION = { name: 'ideaSquared', slug: 'ideasquared' } as const;
export const INITIAL_WORKSPACES = [
  { name: 'ideaSquared', slug: 'ideasquared', description: 'Parent company marketing.' },
  { name: 'AdoptDontShop', slug: 'adoptdontshop', description: 'Pet adoption platform.' },
  { name: 'CreatrGrid', slug: 'creatrgrid', description: 'Creator platform.' },
  {
    name: 'Wellyboot Games',
    slug: 'wellyboot-games',
    description: 'Games studio. Add a brand for each game.',
  },
] as const;

export interface SeedResult {
  readonly organisationId: string;
  readonly createdWorkspaces: readonly string[];
}

/**
 * Creates the organisation, its workspaces and one brand per workspace. Safe to run
 * again: it adds what is missing and never changes or removes what exists.
 */
export async function seedInitialStructure(db: Database): Promise<SeedResult> {
  return db.transaction(async (tx) => {
    await tx.insert(organisations).values(INITIAL_ORGANISATION).onConflictDoNothing();
    const found = await tx
      .select({ id: organisations.id })
      .from(organisations)
      .where(eq(organisations.slug, INITIAL_ORGANISATION.slug))
      .limit(1);
    const organisationId = found[0]?.id;
    if (organisationId === undefined) throw new Error('Organisation missing after insert');

    const createdWorkspaces: string[] = [];
    for (const workspace of INITIAL_WORKSPACES) {
      const inserted = await tx
        .insert(workspaces)
        .values({ organisationId, ...workspace })
        .onConflictDoNothing()
        .returning({ id: workspaces.id });
      const workspaceId = inserted[0]?.id;
      // A workspace that already existed keeps whatever brands it has now.
      if (workspaceId === undefined) continue;
      createdWorkspaces.push(workspace.name);
      await tx.insert(brands).values({ workspaceId, name: workspace.name, slug: workspace.slug });
    }
    return { organisationId, createdWorkspaces };
  });
}

export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupError';
  }
}

export function assertPasswordAcceptable(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new SetupError(`The password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new SetupError(`The password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
  }
}

export interface AdminInput {
  readonly email: string;
  readonly name: string;
  readonly password: string;
}

/**
 * Creates the user and makes them an owner of the organisation. Refuses if the email
 * already has an account, so it can never silently replace a password.
 */
export async function createOwner(
  db: Database,
  organisationId: string,
  input: AdminInput,
): Promise<{ userId: string }> {
  assertPasswordAcceptable(input.password);
  const email = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(users)
      .values({ email, name: input.name.trim(), passwordHash })
      .onConflictDoNothing()
      .returning({ id: users.id });
    const userId = inserted[0]?.id;
    if (userId === undefined) {
      throw new SetupError(
        `An account for ${email} already exists. Use set-password to change its password.`,
      );
    }
    await tx.insert(organisationMemberships).values({ organisationId, userId, role: 'owner' });
    return { userId };
  });
}

/** Sets a new password and signs the user out everywhere. */
export async function setPassword(db: Database, emailInput: string, password: string) {
  assertPasswordAcceptable(password);
  const email = emailInput.trim().toLowerCase();
  const passwordHash = await hashPassword(password);
  const updated = await db
    .update(users)
    .set({ passwordHash, updatedAt: new Date() })
    .where(and(eq(users.email, email)))
    .returning({ id: users.id });
  const userId = updated[0]?.id;
  if (userId === undefined) throw new SetupError(`No account exists for ${email}.`);
  await deleteUserSessions(db, userId);
}
