import { beforeAll, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import { buildWorld } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';
import { importCall } from './import-helpers.js';

/** External post keys and the owner composer. */
let world: DraftWorld;

beforeAll(async () => {
  world = await buildWorld('fix');
});

describe('the owner composer and external post keys', () => {
  const composer = (extra: Record<string, unknown>) =>
    world.owner.post(`/api/v1/workspaces/${world.ids.studio}/posts`, {
      brandId: world.ids.alpha,
      title: 'Composer post',
      mediaAssetId: null,
      variants: [],
      ...extra,
    });
  const external = (key: string) =>
    importCall('PUT', `/external-posts/${key}`, {
      key: world.keys.full,
      body: {
        brand: 'Alpha Brand',
        title: 'By hand',
        format: 'text',
        platforms: ['Instagram'],
      },
    });

  it('refuses a new post whose code is an external post key, ignoring case', async () => {
    expect((await external('CMP-EXT')).status).toBe(201);
    const response = await composer({ postCode: 'cmp-ext' });
    expect(response.status).toBe(400);
    expect(response.body.error.fields[0].path).toBe('postCode');
    expect(response.body.error.fields[0].message).toContain('external post');
    const posts = await withDb((db) => db.select().from(schema.posts).all());
    expect(posts.find((post) => post.postCode?.toLowerCase() === 'cmp-ext')).toBeUndefined();
  });

  it('refuses renaming a post to an external post key, and keeps its own code', async () => {
    const made = await composer({ postCode: 'CMP-OWN' });
    expect(made.status).toBe(201);
    const id = made.body.post.id as string;
    const rename = await world.owner.put(`/api/v1/posts/${id}`, {
      brandId: world.ids.alpha,
      title: 'Composer post',
      mediaAssetId: null,
      variants: [],
      postCode: 'CMP-EXT',
    });
    expect(rename.status).toBe(400);
    expect(rename.body.error.fields[0].path).toBe('postCode');
    const again = await world.owner.put(`/api/v1/posts/${id}`, {
      brandId: world.ids.alpha,
      title: 'Composer post',
      mediaAssetId: null,
      variants: [],
      postCode: 'cmp-own',
    });
    expect(again.status).toBe(200);
  });

  it('still allows a code no external post has', async () => {
    expect((await composer({ postCode: 'CMP-FREE' })).status).toBe(201);
  });

  it('is not blocked by an external post of another organisation', async () => {
    const response = await importCall('PUT', '/external-posts/CMP-ORGB', {
      key: world.orgBKey,
      body: { brand: 'Alpha Brand', title: 'B', format: 'text', platforms: ['Instagram'] },
    });
    expect(response.status).toBe(201);
    expect((await composer({ postCode: 'CMP-ORGB' })).status).toBe(201);
  });

  it('refuses an external post whose key a composer post already has, with code_taken', async () => {
    const response = await external('cmp-free');
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('code_taken');
  });
});
