import { beforeAll, describe, expect, it } from 'vitest';
import { ContentClient } from './content-helpers.js';
import { createBrand, createOrganisation, createUser, createWorkspace } from './helpers.js';

/**
 * Durable Object SQLite allows at most 100 bound variables per statement. Lists of posts used to
 * be passed as one variable per id, so every page broke once a venture held a few hundred posts
 * (seen in production after the sheet was imported). These pages must work with more than that.
 */
const COUNT = 150;
let alice: ContentClient;
const ids = { ws: '', brand: '', account: '' };

beforeAll(async () => {
  const org = await createOrganisation('Many posts');
  const user = await createUser('many_alice', { organisationId: org, role: 'owner' });
  alice = new ContentClient().as(user.id);
  ids.ws = await createWorkspace(org, 'Many posts venture');
  ids.brand = await createBrand(ids.ws, 'Many posts brand');
  const account = await alice.post(`/api/v1/brands/${ids.brand}/accounts`, {
    platform: 'x',
    handle: 'manyposts',
  });
  expect(account.status).toBe(201);
  ids.account = account.body.account.id as string;
  for (let i = 0; i < COUNT; i += 1) {
    const response = await alice.post(`/api/v1/workspaces/${ids.ws}/posts`, {
      brandId: ids.brand,
      title: `Post ${i}`,
      mediaAssetId: null,
      variants: [
        {
          socialAccountId: ids.account,
          caption: `Caption ${i}`,
          scheduledAt: `2099-06-${String((i % 28) + 1).padStart(2, '0')}T09:00:00.000Z`,
        },
      ],
    });
    expect(response.status).toBe(201);
  }
});

describe(`with ${COUNT} posts in one venture`, () => {
  it('lists the posts', async () => {
    const response = await alice.get(`/api/v1/posts?workspaceId=${ids.ws}`);
    expect(response.status).toBe(200);
    expect((response.body.posts as unknown[]).length).toBe(COUNT);
  });

  it('shows the calendar for the month', async () => {
    const response = await alice.get(
      `/api/v1/calendar?from=2099-06-01T00:00:00.000Z&to=2099-07-01T00:00:00.000Z&workspaceId=${ids.ws}`,
    );
    expect(response.status).toBe(200);
  });

  it('lists the posts waiting for approval', async () => {
    const response = await alice.get('/api/v1/approvals?state=awaiting_approval');
    expect(response.status).toBe(200);
  });

  it('shows what needs attention', async () => {
    const response = await alice.get(`/api/v1/attention?workspaceId=${ids.ws}`);
    expect(response.status).toBe(200);
  });
});
