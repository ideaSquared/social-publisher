import { eq } from 'drizzle-orm';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, knownVentureColour } from '@sp/contracts';
import { hashPassword } from './auth/passwords.js';
import { deleteUserSessions } from './auth/sessions.js';
import type { Database } from './db/index.js';
import { schema } from './db/index.js';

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
export function seedInitialStructure(db: Database): SeedResult {
  return db.transaction((tx) => {
    tx.insert(organisations).values(INITIAL_ORGANISATION).onConflictDoNothing().run();
    const organisationId = tx
      .select({ id: organisations.id })
      .from(organisations)
      .where(eq(organisations.slug, INITIAL_ORGANISATION.slug))
      .get()?.id;
    if (organisationId === undefined) throw new Error('Organisation missing after insert');

    const createdWorkspaces: string[] = [];
    for (const workspace of INITIAL_WORKSPACES) {
      const workspaceId = tx
        .insert(workspaces)
        .values({ organisationId, ...workspace, colour: knownVentureColour(workspace.name) })
        .onConflictDoNothing()
        .returning({ id: workspaces.id })
        .get()?.id;
      // A workspace that already existed keeps whatever brands it has now.
      if (workspaceId === undefined) continue;
      createdWorkspaces.push(workspace.name);
      tx.insert(brands).values({ workspaceId, name: workspace.name, slug: workspace.slug }).run();
    }
    return { organisationId, createdWorkspaces };
  });
}

/** A problem with what the person setting up the app supplied. The message is for them. */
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

export interface OwnerInput {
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
  input: OwnerInput,
): Promise<{ userId: string }> {
  assertPasswordAcceptable(input.password);
  const email = input.email.trim().toLowerCase();
  // Hashing is the only slow step, so it happens before the transaction, which is synchronous.
  const passwordHash = await hashPassword(input.password);
  return db.transaction((tx) => {
    const userId = tx
      .insert(users)
      .values({ email, name: input.name.trim(), passwordHash })
      .onConflictDoNothing()
      .returning({ id: users.id })
      .get()?.id;
    if (userId === undefined) {
      throw new SetupError(
        `An account for ${email} already exists. Use the set-password step to change its password.`,
      );
    }
    tx.insert(organisationMemberships).values({ organisationId, userId, role: 'owner' }).run();
    return { userId };
  });
}

/** Sets a new password and signs the user out everywhere. */
export async function setPassword(
  db: Database,
  emailInput: string,
  password: string,
): Promise<void> {
  assertPasswordAcceptable(password);
  const email = emailInput.trim().toLowerCase();
  const passwordHash = await hashPassword(password);
  const userId = db
    .update(users)
    .set({ passwordHash, updatedAt: new Date() })
    .where(eq(users.email, email))
    .returning({ id: users.id })
    .get()?.id;
  if (userId === undefined) throw new SetupError(`No account exists for ${email}.`);
  deleteUserSessions(db, userId);
}
