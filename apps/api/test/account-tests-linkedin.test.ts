import { eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { LinkedinOverviewDto, SocialAccountDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import {
  Client,
  ORIGIN,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  turnOffRealAlarm,
  withDb,
} from './helpers.js';

turnOffRealAlarm();

/**
 * "Test this account" for a LinkedIn page: the real engine, provider, access code and database
 * against the stand-in LinkedIn. The test posts the bundled test image to the page, checks it
 * exists, deletes it and checks it is gone. The app can delete, so nothing is left for the person.
 */
const { accountTests, publicationVariants } = schema;

let alice: Client;
let orgId = '';
let brandId = '';

beforeAll(async () => {
  orgId = await createOrganisation('LinkedIn tests org');
  const workspaceId = await createWorkspace(orgId, 'LinkedIn tests ws');
  brandId = await createBrand(workspaceId, 'LinkedIn tests brand');
  const a = await createUser('lit-alice', { organisationId: orgId, role: 'owner' });
  alice = await new Client().signIn(a.email);
});

const pathOf = (location: string | null): string => {
  const url = new URL(location ?? '', ORIGIN);
  return `${url.pathname}${url.search}`;
};

/** An account linked to the page with this vanity name (linked by name on the first login). */
async function linkedAccount(vanity: string): Promise<string> {
  const created = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
    platform: 'linkedin',
    handle: vanity,
  });
  expect(created.status).toBe(201);
  const accountId = (created.body.account as SocialAccountDto).id;
  const start = await alice.getRedirect(`/api/v1/oauth/linkedin/start?organisationId=${orgId}`);
  await alice.getRedirect(pathOf(start.headers.get('location')));
  const view = (await alice.get(`/api/v1/organisations/${orgId}/linkedin`)).body
    .overview as LinkedinOverviewDto;
  const page = view.pages.find((item) => item.vanityName === vanity);
  if (page?.assignment?.accountId !== accountId) {
    const linked = await alice.put(`/api/v1/organisations/${orgId}/linkedin/pages/${page?.id}`, {
      accountId,
    });
    expect(linked.status).toBe(200);
  }
  return accountId;
}

const read = (testId: string) =>
  withDb((db) => {
    const row = db.select().from(accountTests).where(eq(accountTests.id, testId)).get();
    if (row === undefined) throw new Error('No such test');
    return row;
  });

async function settle(): Promise<void> {
  for (let round = 0; round < 40; round += 1) {
    await withDb((db) => {
      db.update(publicationVariants)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(publicationVariants.status, 'scheduled'))
        .run();
    });
    await inApp((app) => app.scheduler.wake());
    const active = await withDb(
      (db) =>
        db
          .select({ id: accountTests.id })
          .from(accountTests)
          .where(inArray(accountTests.status, ['queued', 'running']))
          .all().length,
    );
    if (active === 0) return;
  }
  throw new Error('The tests did not finish');
}

describe('testing a LinkedIn page', () => {
  it('posts the test image, checks it, deletes it, checks it is gone, and passes', async () => {
    const accountId = await linkedAccount('creatrgrid');
    const listed = (await alice.get('/api/v1/accounts')).body.accounts as SocialAccountDto[];
    // The app can delete on LinkedIn, so "Test all" ticks the account without asking.
    expect(listed.find((account) => account.id === accountId)?.appDeletion).toBe('app');
    const started = await alice.post('/api/v1/account-tests', { accountIds: [accountId] });
    expect(started.body.refused).toEqual([]);
    const queued = (started.body.tests as Array<{ id: string }>)[0];
    if (queued === undefined) throw new Error(JSON.stringify(started.body));
    await settle();
    const test = await read(queued.id);
    expect(test.status, test.message ?? '').toBe('passed');
    expect(test.postState).toBe('deleted');
    expect(Object.values(test.steps).map((step) => step.status)).toEqual([
      'done',
      'done',
      'done',
      'done',
    ]);
    const posts = await inApp((app) => app.mockLinkedin?.posts() ?? []);
    const made = posts.find((post) => post.author === 'urn:li:organization:1002');
    expect(made?.mediaUrns[0]).toMatch(/^urn:li:image:/);
    expect(made?.deleted).toBe(true);
  });

  it('refuses a LinkedIn account that is not linked to a page', async () => {
    const created = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
      platform: 'linkedin',
      handle: 'notlinked',
    });
    const accountId = (created.body.account as SocialAccountDto).id;
    const started = await alice.post('/api/v1/account-tests', { accountIds: [accountId] });
    expect(started.body.tests).toEqual([]);
    expect(started.body.refused[0].message).toContain('nothing to test');
  });
});
