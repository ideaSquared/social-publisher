import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import { buildWorld } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';
import { importCall } from './import-helpers.js';
import { testTimes } from './schedule-helpers.js';

/** `GET` and `PUT /import/schedule-settings/:workspaceId`: a full key saves a venture's schedule. */
let world: DraftWorld;

beforeAll(async () => {
  world = await buildWorld('isched');
});

const settings = {
  week1Start: '2099-01-05',
  breakStart: null,
  breakWeeks: 0,
  times: testTimes,
};

const path = (workspaceId: string) => `/schedule-settings/${workspaceId}`;

describe('schedule settings through the import API', () => {
  it('saves them as the settings page does, and the owner sees the same', async () => {
    const before = await importCall('GET', path(world.ids.studio), { key: world.keys.full });
    expect(before.status, JSON.stringify(before.body)).toBe(200);

    const saved = await importCall('PUT', path(world.ids.studio), {
      key: world.keys.full,
      body: settings,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.settings).toMatchObject({ saved: true, week1Start: '2099-01-05' });

    const owner = await world.owner.get(`/api/v1/workspaces/${world.ids.studio}/schedule-settings`);
    expect(owner.body.settings).toEqual(saved.body.settings);
  });

  it('refuses settings the page would refuse', async () => {
    const response = await importCall('PUT', path(world.ids.other), {
      key: world.keys.full,
      body: { ...settings, week1Start: '2099-01-06' },
    });
    expect(response.status).toBe(400);
  });

  it("does not find another organisation's venture", async () => {
    const workspaceB = await withDb((db) =>
      db
        .select({ id: schema.brands.workspaceId })
        .from(schema.brands)
        .where(eq(schema.brands.id, world.ids.orgBBrand))
        .get(),
    );
    const response = await importCall('PUT', path(workspaceB?.id ?? ''), {
      key: world.keys.full,
      body: settings,
    });
    expect(response.status).toBe(404);
  });

  it('is refused for a drafts key', async () => {
    const response = await importCall('PUT', path(world.ids.studio), {
      key: world.keys.drafts,
      body: settings,
    });
    expect(response.status).toBe(403);
  });
});
