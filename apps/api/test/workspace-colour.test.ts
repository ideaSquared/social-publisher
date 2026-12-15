import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { WorkspaceDto } from '@sp/contracts';
import migrations from '../migrations/migrations.js';
import { schema } from '../src/db/index.js';
import { seedInitialStructure } from '../src/setup.js';
import {
  Client,
  addWorkspaceMember,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Venture colours: stored on the workspace, shown in the workspace DTO, changed only by an
 * organisation owner or admin, and seeded for the four ventures by name.
 *
 *   Org: owen (owner)   ada (admin)   wanda (member; admin of venture only)   mel (member)
 */
const ids = { org: '', venture: '' };
const emails = { owner: '', admin: '', workspaceAdmin: '', member: '' };

beforeAll(async () => {
  ids.org = await createOrganisation('Colour org');
  const owner = await createUser('owen', { organisationId: ids.org, role: 'owner' });
  const admin = await createUser('ada', { organisationId: ids.org, role: 'admin' });
  const workspaceAdmin = await createUser('wanda', { organisationId: ids.org, role: 'member' });
  const member = await createUser('mel', { organisationId: ids.org, role: 'member' });
  ids.venture = await createWorkspace(ids.org, 'Some venture');
  await addWorkspaceMember(ids.venture, workspaceAdmin.id, 'admin');
  await addWorkspaceMember(ids.venture, member.id, 'editor');
  Object.assign(emails, {
    owner: owner.email,
    admin: admin.email,
    workspaceAdmin: workspaceAdmin.email,
    member: member.email,
  });
});

const signIn = (email: string): Promise<Client> => new Client().signIn(email);

function workspaceOf(body: unknown): WorkspaceDto {
  return (body as { workspace: WorkspaceDto }).workspace;
}

describe('the colour in the workspace DTO', () => {
  it('is null for a venture without one, in the list and on its own', async () => {
    const owner = await signIn(emails.owner);
    const list = await owner.get('/api/v1/workspaces');
    const listed = (list.body as { workspaces: WorkspaceDto[] }).workspaces.find(
      (workspace) => workspace.id === ids.venture,
    );
    expect(listed?.colour).toBeNull();
    const one = await owner.get(`/api/v1/workspaces/${ids.venture}`);
    expect(workspaceOf(one.body).colour).toBeNull();
  });
});

describe('changing the colour', () => {
  it('lets an organisation owner set it, stored in lower case', async () => {
    const owner = await signIn(emails.owner);
    const response = await owner.patch(`/api/v1/workspaces/${ids.venture}`, {
      colour: '#7C3AED',
    });
    expect(response.status).toBe(200);
    expect(workspaceOf(response.body).colour).toBe('#7c3aed');
    const stored = await withDb(
      (db) =>
        db
          .select({ colour: schema.workspaces.colour })
          .from(schema.workspaces)
          .where(eq(schema.workspaces.id, ids.venture))
          .get()?.colour,
    );
    expect(stored).toBe('#7c3aed');
  });

  it('lets an organisation admin set it', async () => {
    const admin = await signIn(emails.admin);
    const response = await admin.patch(`/api/v1/workspaces/${ids.venture}`, {
      colour: '#dc1a45',
    });
    expect(response.status).toBe(200);
    expect(workspaceOf(response.body).colour).toBe('#dc1a45');
  });

  it('refuses a colour that is not #rrggbb, and changes nothing', async () => {
    const owner = await signIn(emails.owner);
    for (const colour of ['red', '#fff', '#12345g', 'dc1a45', '#dc1a4500', 42]) {
      const response = await owner.patch(`/api/v1/workspaces/${ids.venture}`, { colour });
      expect(response.status).toBe(400);
    }
    const one = await owner.get(`/api/v1/workspaces/${ids.venture}`);
    expect(workspaceOf(one.body).colour).toBe('#dc1a45');
  });

  it('refuses a venture admin who is not an organisation owner or admin', async () => {
    const workspaceAdmin = await signIn(emails.workspaceAdmin);
    const response = await workspaceAdmin.patch(`/api/v1/workspaces/${ids.venture}`, {
      colour: '#000000',
    });
    expect(response.status).toBe(403);
    // The same person can still change what a venture admin may change.
    const renamed = await workspaceAdmin.patch(`/api/v1/workspaces/${ids.venture}`, {
      description: 'Changed by the venture admin.',
    });
    expect(renamed.status).toBe(200);
    expect(workspaceOf(renamed.body).colour).toBe('#dc1a45');
  });

  it('refuses a member who cannot manage the venture', async () => {
    const member = await signIn(emails.member);
    const response = await member.patch(`/api/v1/workspaces/${ids.venture}`, {
      colour: '#000000',
    });
    expect(response.status).toBe(403);
  });
});

describe('seeding the four ventures', () => {
  it('gives a new venture named like one of the four its brand colour', async () => {
    const owner = await signIn(emails.owner);
    const created = await owner.post(`/api/v1/organisations/${ids.org}/workspaces`, {
      name: 'CreatrGrid',
    });
    expect(created.status).toBe(201);
    expect(workspaceOf(created.body).colour).toBe('#7c3aed');
    const other = await owner.post(`/api/v1/organisations/${ids.org}/workspaces`, {
      name: 'Another venture',
    });
    expect(workspaceOf(other.body).colour).toBeNull();
  });

  it('sets the colours when the organisation is first set up', async () => {
    const colours = await withDb((db) => {
      const { organisationId } = seedInitialStructure(db);
      return db
        .select({ name: schema.workspaces.name, colour: schema.workspaces.colour })
        .from(schema.workspaces)
        .where(eq(schema.workspaces.organisationId, organisationId))
        .orderBy(schema.workspaces.name)
        .all();
    });
    expect(colours).toEqual([
      { name: 'AdoptDontShop', colour: '#dc1a45' },
      { name: 'CreatrGrid', colour: '#7c3aed' },
      { name: 'Wellyboot Games', colour: '#2f7d32' },
      { name: 'ideaSquared', colour: '#e8911a' },
    ]);
  });

  it('fills in existing ventures by exact name in the migration, once, and keeps chosen colours', async () => {
    const statements = (migrations.migrations['m0021'] ?? '')
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => statement.startsWith('UPDATE'));
    expect(statements).toHaveLength(4);
    const org = await createOrganisation('Migrated org');
    const result = await withDb((db) => {
      const insert = (name: string, colour: string | null) =>
        db
          .insert(schema.workspaces)
          .values({ organisationId: org, name, slug: crypto.randomUUID(), colour })
          .returning({ id: schema.workspaces.id })
          .get().id;
      const made = {
        isq: insert('ideaSquared', null),
        ads: insert('AdoptDontShop', null),
        wg: insert('Wellyboot Games', null),
        // Already chosen by the owner: the migration leaves it alone.
        cg: insert('CreatrGrid', '#123456'),
        // Not one of the four, or not the exact name.
        other: insert('Something else', null),
        lower: insert('creatrgrid', null),
      };
      // Twice: the second run changes nothing.
      for (let run = 0; run < 2; run += 1) {
        for (const statement of statements) db.run(sql.raw(statement));
      }
      const colourOf = (id: string) =>
        db
          .select({ colour: schema.workspaces.colour })
          .from(schema.workspaces)
          .where(eq(schema.workspaces.id, id))
          .get()?.colour;
      return Object.fromEntries(Object.entries(made).map(([key, id]) => [key, colourOf(id)]));
    });
    expect(result).toEqual({
      isq: '#e8911a',
      ads: '#dc1a45',
      wg: '#2f7d32',
      cg: '#123456',
      other: null,
      lower: null,
    });
  });
});
