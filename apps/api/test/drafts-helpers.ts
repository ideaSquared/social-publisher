import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import type { CreatedImportKeyDto, ImportKeyScope } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import {
  Client,
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';
import { importCall } from './import-helpers.js';
import { testTimes } from './schedule-helpers.js';

/**
 * A small world for the drafts tests. Each test file builds its own, with its own label so the
 * emails do not clash.
 *
 *   Org A: owner (owner), adam (admin of the workspace "Studio"), vic (viewer in "Studio"),
 *          lone (owner of nothing: a member with no workspace)
 *     Workspace "Studio" (week 1 starts Monday 5 Jan 2099)
 *       Brand "Alpha Brand": Instagram alpha_ig, LinkedIn alpha-co, X alpha_x
 *         Campaigns: "Launch" (no dates), "Past Push" (ended in 2020), "Future Push" (2099)
 *       Brand "Beta Brand": Instagram beta_ig
 *     Workspace "Other": brand "Gamma Brand" with X gamma_x
 *   Org B: olly (owner), brand "Alpha Brand" with a campaign "Launch" and a draft
 */
export interface DraftWorld {
  readonly ids: {
    orgA: string;
    orgB: string;
    studio: string;
    other: string;
    alpha: string;
    beta: string;
    gamma: string;
    orgBBrand: string;
    launch: string;
  };
  readonly owner: Client;
  readonly adam: Client;
  readonly vic: Client;
  readonly lone: Client;
  readonly olly: Client;
  readonly keys: Record<ImportKeyScope, string>;
  readonly keyIds: Record<ImportKeyScope, string>;
  readonly orgBKey: string;
}

export const VIDEO_CONTENT = `Hook: Three things nobody tells you about moving in.
Beats:
- Show the empty room
- Quick cut to the keys
Caption:
Moving in? Start here.`;

export const CARD_CONTENT = `Your deposit is protected.
Caption: Know your rights.`;

export const CAROUSEL_CONTENT = `Slides:
1. Check the meter reading
2. Take photos of every room
Caption: Your first week, sorted.`;

export const TEXT_CONTENT = 'A short thought about tenancy.';

type Body = Record<string, unknown>;

/** A valid text draft for the "Alpha Brand", for LinkedIn. */
export function draftBody(overrides: Body = {}): Body {
  return {
    brand: 'Alpha Brand',
    title: 'A title',
    format: 'text',
    platform: 'LinkedIn',
    content: TEXT_CONTENT,
    plannedWeek: 1,
    plannedWeekday: 2,
    ...overrides,
  };
}

export async function buildWorld(label: string): Promise<DraftWorld> {
  const orgA = await createOrganisation(`${label} org a`);
  const orgB = await createOrganisation(`${label} org b`);
  const ownerUser = await createUser(`${label}_owner`, { organisationId: orgA, role: 'owner' });
  void ownerUser;
  const adamUser = await createUser(`${label}_adam`, { organisationId: orgA, role: 'member' });
  const vicUser = await createUser(`${label}_vic`, { organisationId: orgA, role: 'member' });
  await createUser(`${label}_lone`, { organisationId: orgA, role: 'member' });
  await createUser(`${label}_olly`, { organisationId: orgB, role: 'owner' });
  const studio = await createWorkspace(orgA, 'Studio');
  const other = await createWorkspace(orgA, 'Other');
  const workspaceB = await createWorkspace(orgB, 'Org B Studio');
  await addWorkspaceMember(studio, adamUser.id, 'admin');
  await addWorkspaceMember(studio, vicUser.id, 'viewer');
  const alpha = await createBrand(studio, 'Alpha Brand');
  const beta = await createBrand(studio, 'Beta Brand');
  const gamma = await createBrand(other, 'Gamma Brand');
  const orgBBrand = await createBrand(workspaceB, 'Alpha Brand');

  const launch = await withDb((db) => {
    const account = (
      workspaceId: string,
      brandId: string,
      platform: 'instagram' | 'x' | 'linkedin',
      handle: string,
    ) => db.insert(schema.socialAccounts).values({ workspaceId, brandId, platform, handle }).run();
    account(studio, alpha, 'instagram', 'alpha_ig');
    account(studio, alpha, 'linkedin', 'alpha-co');
    account(studio, alpha, 'x', 'alpha_x');
    account(studio, beta, 'instagram', 'beta_ig');
    account(other, gamma, 'x', 'gamma_x');
    account(workspaceB, orgBBrand, 'instagram', 'orgb_ig');
    const campaign = (
      workspaceId: string,
      brandId: string,
      name: string,
      extra: Partial<typeof schema.campaigns.$inferInsert> = {},
    ) =>
      db
        .insert(schema.campaigns)
        .values({ workspaceId, brandId, name, ...extra })
        .returning({ id: schema.campaigns.id })
        .get().id;
    const id = campaign(studio, alpha, 'Launch', {
      goal: 'Get sign-ups',
      audience: 'Landlords',
      callToAction: 'Join the waiting list',
      watchFor: 'No promises about dates',
      stage: 'awareness',
      type: 'Always-on',
    });
    campaign(studio, alpha, 'Past Push', { startDate: '2020-01-01', endDate: '2020-02-01' });
    campaign(studio, alpha, 'Future Push', { startDate: '2099-03-01', endDate: '2099-03-31' });
    campaign(workspaceB, orgBBrand, 'Launch');
    return id;
  });

  const owner = await new Client().signIn(`${label}_owner@example.test`);
  const adam = await new Client().signIn(`${label}_adam@example.test`);
  const vic = await new Client().signIn(`${label}_vic@example.test`);
  const lone = await new Client().signIn(`${label}_lone@example.test`);
  const olly = await new Client().signIn(`${label}_olly@example.test`);

  const settings = await owner.put(`/api/v1/workspaces/${studio}/schedule-settings`, {
    week1Start: '2099-01-05',
    breakStart: null,
    breakWeeks: 0,
    times: testTimes,
  });
  expect(settings.status).toBe(200);

  const keys = {} as Record<ImportKeyScope, string>;
  const keyIds = {} as Record<ImportKeyScope, string>;
  for (const scope of ['drafts', 'build', 'full'] as const) {
    const made = await owner.post(`/api/v1/organisations/${orgA}/import-keys`, {
      name: `Key ${scope}`,
      scope,
    });
    expect(made.status).toBe(201);
    keys[scope] = (made.body as CreatedImportKeyDto).secret;
    keyIds[scope] = (made.body as CreatedImportKeyDto).key.id;
  }
  const madeB = await olly.post(`/api/v1/organisations/${orgB}/import-keys`, {
    name: 'B',
    scope: 'full',
  });
  expect(madeB.status).toBe(201);

  return {
    ids: { orgA, orgB, studio, other, alpha, beta, gamma, orgBBrand, launch },
    owner,
    adam,
    vic,
    lone,
    olly,
    keys,
    keyIds,
    orgBKey: (madeB.body as CreatedImportKeyDto).secret,
  };
}

export const putDraft = (key: string, draftKey: string, body: unknown) =>
  importCall('PUT', `/drafts/${draftKey}`, { key, body });
export const getDraft = (key: string, draftKey: string) =>
  importCall('GET', `/drafts/${draftKey}`, { key });

export const dbDraft = (draftKey: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.drafts)
      .all()
      .find((draft) => draft.key.toLowerCase() === draftKey.toLowerCase()),
  );

export const setDraft = (draftKey: string, values: Partial<typeof schema.drafts.$inferInsert>) =>
  withDb((db) => {
    db.update(schema.drafts).set(values).where(eq(schema.drafts.key, draftKey)).run();
  });

export const countCampaigns = () => withDb((db) => db.select().from(schema.campaigns).all().length);

/** A new key for the organisation, so a test has its own allowance of new drafts. */
export async function makeKey(
  world: DraftWorld,
  scope: ImportKeyScope,
): Promise<{ secret: string; id: string }> {
  const made = await world.owner.post(`/api/v1/organisations/${world.ids.orgA}/import-keys`, {
    name: `Extra ${scope}`,
    scope,
  });
  expect(made.status).toBe(201);
  const created = made.body as CreatedImportKeyDto;
  return { secret: created.secret, id: created.key.id };
}
