import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { BulkAccountRow, BulkAccountsResponse } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { ContentClient } from './content-helpers.js';
import {
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  withDb,
} from './helpers.js';

/**
 * Adding accounts from pasted rows.
 *
 *   Org A: alice (owner); bob (member; admin in Creator Tools, editor in Pet Apps)
 *   Creator Tools has one brand, Gridly. Pet Apps has Paws and Tails. Games has Gamma Games.
 *   Org B: dave (owner); workspace Other with brand Elsewhere
 */
const ids = {
  tools: '',
  pets: '',
  games: '',
  other: '',
  gridly: '',
  paws: '',
  tails: '',
  gamma: '',
};
let alice: ContentClient;
let bob: ContentClient;
let dave: ContentClient;
let counter = 0;

const row = (
  brand: string,
  platform: string,
  handle: string,
  extra: Partial<BulkAccountRow> = {},
): BulkAccountRow => ({
  line: (counter += 1),
  brand,
  platform,
  handle,
  profileUrl: '',
  status: null,
  ...extra,
});

interface Options {
  readonly includeNotCreated?: boolean;
  readonly includeInstagram?: boolean;
  readonly brandChoices?: Record<string, string>;
  readonly expectedIndexes?: number[];
}

async function send(
  client: ContentClient,
  rows: BulkAccountRow[],
  dryRun: boolean,
  options: Options = {},
): Promise<{ status: number; body: BulkAccountsResponse }> {
  const response = await client.post('/api/v1/accounts/bulk', { dryRun, rows, ...options });
  return { status: response.status, body: response.body as BulkAccountsResponse };
}

const accountCount = (): Promise<number> =>
  withDb((db) => db.select().from(schema.socialAccounts).all().length);

beforeAll(async () => {
  const orgA = await createOrganisation('Org A');
  const orgB = await createOrganisation('Org B');
  const aliceUser = await createUser('bulk-alice', { organisationId: orgA, role: 'owner' });
  const bobUser = await createUser('bulk-bob', { organisationId: orgA, role: 'member' });
  const daveUser = await createUser('bulk-dave', { organisationId: orgB, role: 'owner' });
  ids.tools = await createWorkspace(orgA, 'Creator Tools');
  ids.pets = await createWorkspace(orgA, 'Pet Apps');
  ids.games = await createWorkspace(orgA, 'Games');
  ids.other = await createWorkspace(orgB, 'Other');
  ids.gridly = await createBrand(ids.tools, 'Gridly');
  ids.paws = await createBrand(ids.pets, 'Paws');
  ids.tails = await createBrand(ids.pets, 'Tails');
  ids.gamma = await createBrand(ids.games, 'Gamma Games');
  await createBrand(ids.other, 'Elsewhere');
  await addWorkspaceMember(ids.tools, bobUser.id, 'admin');
  await addWorkspaceMember(ids.pets, bobUser.id, 'editor');
  alice = new ContentClient().as(aliceUser.id);
  bob = new ContentClient().as(bobUser.id);
  dave = new ContentClient().as(daveUser.id);
});

describe('POST /accounts/bulk', () => {
  it('creates nothing on a dry run and reports every row', async () => {
    const before = await accountCount();
    const rows = [
      row('Gridly', 'TikTok', '@GridlyApp', { status: 'Created' }),
      row('gridly', 'Twitter', 'GridlyApp', { profileUrl: 'https://x.com/GridlyApp' }),
    ];
    const { status, body } = await send(alice, rows, true);
    expect(status).toBe(200);
    expect(body.added).toBeNull();
    expect(body.refused).toBeNull();
    expect(body.preview.counts.willAdd).toBe(2);
    expect(body.preview.rows[0]).toMatchObject({
      outcome: 'will_add',
      platform: 'tiktok',
      account: 'TikTok @gridlyapp',
      workspaceName: 'Creator Tools',
      brandName: 'Gridly',
    });
    expect(body.preview.rows[1]?.platform).toBe('x');
    expect(await accountCount()).toBe(before);
  });

  it('matches a brand name first, then a workspace with one brand', async () => {
    const { body } = await send(
      alice,
      [row('GAMMA-games', 'tiktok', 'gammaone'), row('creator tools', 'tiktok', 'toolsone')],
      true,
    );
    expect(body.preview.rows.map((r) => [r.outcome, r.brandName])).toEqual([
      ['will_add', 'Gamma Games'],
      ['will_add', 'Gridly'],
    ]);
  });

  it('asks for a choice when a workspace has several brands or nothing matches', async () => {
    const { body } = await send(
      alice,
      [row('Pet Apps', 'tiktok', 'petone'), row('Unknown', 'tiktok', 'unknownone')],
      true,
    );
    const [pets, unknown] = body.preview.rows;
    expect(pets).toMatchObject({ outcome: 'needs_brand', brandKey: 'petapps' });
    expect(pets?.candidateBrandIds.slice().sort()).toEqual([ids.paws, ids.tails].sort());
    expect(unknown).toMatchObject({ outcome: 'needs_brand', candidateBrandIds: [] });
    expect(body.preview.counts.needsBrand).toBe(2);
    expect(body.preview.targets.map((t) => t.workspaceName)).toEqual(
      expect.arrayContaining(['Creator Tools', 'Pet Apps', 'Games']),
    );
    expect(body.preview.targets.map((t) => t.workspaceName)).not.toContain('Other');
  });

  it('uses a chosen brand for every row with the same value', async () => {
    const { body } = await send(
      alice,
      [row('Pet Apps', 'tiktok', 'petchoice1'), row('pet-apps', 'linkedin', 'petchoice2')],
      true,
      { brandChoices: { petapps: ids.tails } },
    );
    expect(body.preview.rows.map((r) => [r.outcome, r.brandName])).toEqual([
      ['will_add', 'Tails'],
      ['will_add', 'Tails'],
    ]);
  });

  it('reports problems with the platform, name, address and missing fields', async () => {
    const { body } = await send(
      alice,
      [
        row('Gridly', 'Myspace', 'one'),
        row('Gridly', 'tiktok', 'bad name!'),
        row('Gridly', 'tiktok', 'okname', { profileUrl: 'https://example.com/okname' }),
        row('Gridly', 'tiktok', ''),
        row('Gridly', '', 'x1'),
      ],
      true,
    );
    const messages = body.preview.rows.map((r) => [r.outcome, r.message]);
    expect(messages.every(([outcome]) => outcome === 'problem')).toBe(true);
    expect(messages[0]?.[1]).toContain('"Myspace" is not a platform');
    expect(messages[1]?.[1]).toContain('not a valid TikTok handle');
    expect(messages[2]?.[1]).toMatch(/^Profile address: Enter an https address on tiktok\.com/);
    expect(messages[3]?.[1]).toBe('The handle is missing.');
    expect(messages[4]?.[1]).toBe('The platform is missing.');
  });

  it('skips accounts not created unless asked, and Instagram unless asked', async () => {
    const rows = [
      row('Gridly', 'tiktok', 'notyet', { status: 'Not created' }),
      row('Gridly', 'instagram', 'gridly_ig', { status: 'Created' }),
    ];
    const skipped = await send(alice, rows, true);
    expect(skipped.body.preview.rows.map((r) => r.outcome)).toEqual(['not_created', 'instagram']);
    expect(skipped.body.preview.rows[0]?.message).toBe('Skipped: account status is Not created.');
    expect(skipped.body.preview.rows[1]?.message).toBe(
      'Instagram accounts are connected on the Meta accounts page, not added here.',
    );
    const included = await send(alice, rows, true, {
      includeNotCreated: true,
      includeInstagram: true,
    });
    expect(included.body.preview.rows.map((r) => r.outcome)).toEqual(['will_add', 'will_add']);
    expect(included.body.preview.rows[1]?.message).toContain('not connected');
  });

  it('adds everything in one request, then shows rows as existing, ignoring case', async () => {
    const rows = [
      row('Gridly', 'facebook', 'Adopt Sample Page', { status: 'Created' }),
      row('Gridly', 'discord', 'Sample Server'),
      row('Paws', 'tiktok', '@PawsOne'),
    ];
    const { body } = await send(alice, rows, false, { expectedIndexes: [0, 1, 2] });
    expect(body.refused).toBeNull();
    expect(body.added?.total).toBe(3);
    expect(body.added?.byWorkspace.map((w) => [w.workspaceName, w.count]).sort()).toEqual([
      ['Creator Tools', 2],
      ['Pet Apps', 1],
    ]);
    const stored = await withDb((db) =>
      db
        .select({ handle: schema.socialAccounts.handle, brand: schema.socialAccounts.brandId })
        .from(schema.socialAccounts)
        .where(eq(schema.socialAccounts.platform, 'facebook'))
        .all(),
    );
    expect(stored).toEqual([{ handle: 'Adopt Sample Page', brand: ids.gridly }]);

    const again = await send(
      alice,
      [row('Paws', 'facebook', 'adopt sample page'), row('Paws', 'tiktok', 'pawsone')],
      true,
    );
    expect(again.body.preview.rows.map((r) => r.outcome)).toEqual(['exists', 'exists']);
    expect(again.body.preview.rows[0]?.message).toBe(
      'Already exists in Creator Tools, brand Gridly.',
    );
  });

  it('flags a duplicate within the paste and keeps the first row', async () => {
    const { body } = await send(
      alice,
      [row('Gridly', 'tiktok', 'dupone'), row('Gridly', 'TikTok', '@DupOne')],
      true,
    );
    expect(body.preview.rows.map((r) => r.outcome)).toEqual(['will_add', 'problem']);
    expect(body.preview.rows[1]?.message).toMatch(/^Duplicate of line \d+ in this list\.$/);
  });

  it('checks permission for each row', async () => {
    const { body } = await send(
      bob,
      [
        row('Gridly', 'tiktok', 'bobgridly'),
        row('Paws', 'tiktok', 'bobpaws'),
        row('Gamma Games', 'tiktok', 'bobgamma'),
      ],
      true,
      { brandChoices: { gammagames: ids.gamma } },
    );
    const [gridly, paws, gamma] = body.preview.rows;
    expect(gridly?.outcome).toBe('will_add');
    expect(paws).toMatchObject({
      outcome: 'problem',
      message: 'You cannot add accounts to Pet Apps.',
    });
    // Bob cannot see Games at all, so it is as if the brand did not exist.
    expect(gamma?.outcome).toBe('needs_brand');
    expect(body.preview.targets.map((t) => t.workspaceName)).toEqual(['Creator Tools']);
  });

  it('refuses a chosen brand the user cannot manage', async () => {
    const { body } = await send(bob, [row('Pet Apps', 'tiktok', 'bobchoice')], true, {
      brandChoices: { petapps: ids.paws },
    });
    expect(body.preview.rows[0]?.outcome).toBe('problem');
    const outsider = await send(dave, [row('Pet Apps', 'tiktok', 'davechoice')], true, {
      brandChoices: { petapps: ids.paws },
    });
    expect(outsider.body.preview.rows[0]?.outcome).toBe('needs_brand');
  });

  it('creates nothing when a promised row can no longer be added', async () => {
    const rows = [row('Gridly', 'tiktok', 'racea'), row('Gridly', 'tiktok', 'raceb')];
    const preview = await send(alice, rows, true);
    expect(preview.body.preview.counts.willAdd).toBe(2);
    // Someone adds the second account between the preview and the confirmation.
    await withDb((db) => {
      db.insert(schema.socialAccounts)
        .values({
          workspaceId: ids.games,
          brandId: ids.gamma,
          platform: 'tiktok',
          handle: 'raceb',
        })
        .run();
    });
    const before = await accountCount();
    const confirmed = await send(alice, rows, false, { expectedIndexes: [0, 1] });
    expect(confirmed.body.added).toBeNull();
    expect(confirmed.body.refused).toContain('Nothing was created');
    expect(confirmed.body.preview.rows.map((r) => r.outcome)).toEqual(['will_add', 'exists']);
    expect(await accountCount()).toBe(before);
  });

  it('does not create a row the preview did not promise', async () => {
    const rows = [row('Gridly', 'tiktok', 'promised'), row('Gridly', 'tiktok', 'unpromised')];
    const confirmed = await send(alice, rows, false, { expectedIndexes: [0] });
    expect(confirmed.body.added?.total).toBe(1);
    const handles = await withDb((db) =>
      db.select({ handle: schema.socialAccounts.handle }).from(schema.socialAccounts).all(),
    );
    expect(handles.map((h) => h.handle)).toContain('promised');
    expect(handles.map((h) => h.handle)).not.toContain('unpromised');
  });

  it('rejects an empty request and an anonymous caller', async () => {
    expect((await send(alice, [], true)).status).toBe(400);
    const anonymous = await new ContentClient().post('/api/v1/accounts/bulk', {
      dryRun: true,
      rows: [row('Gridly', 'tiktok', 'anon')],
    });
    expect(anonymous.status).toBe(401);
  });
});
