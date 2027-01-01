import { eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { YOUTUBE_TEST_TITLE } from '@sp/contracts';
import type { SocialAccountDto } from '@sp/contracts';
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
 * "Test this account" for a YouTube account: the real engine, provider, access code and database
 * against the stand-in YouTube. The test uploads the bundled video as private, checks it exists,
 * deletes it and checks it is gone.
 */
const { accountTests, publicationVariants } = schema;

let workspaceId = '';
let alice: Client;
let brandId = '';
let counter = 0;

beforeAll(async () => {
  const orgId = await createOrganisation('YouTube tests org');
  workspaceId = await createWorkspace(orgId, 'YouTube tests ws');
  brandId = await createBrand(workspaceId, 'YouTube tests brand');
  const a = await createUser('ytt-alice', { organisationId: orgId, role: 'owner' });
  alice = await new Client().signIn(a.email);
});

const pathOf = (location: string | null): string => {
  const url = new URL(location ?? '', ORIGIN);
  return `${url.pathname}${url.search}`;
};

async function makeAccount(flags = ''): Promise<string> {
  counter += 1;
  const created = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
    platform: 'youtube',
    handle: `ytt_${counter}`,
  });
  expect(created.status).toBe(201);
  const accountId = (created.body.account as SocialAccountDto).id;
  const person = `mock-code${flags}@p${accountId.replaceAll('-', '').slice(0, 12)}`;
  const start = await alice.getRedirect(
    `/api/v1/oauth/youtube/start?accountId=${accountId}&mockCode=${encodeURIComponent(person)}`,
  );
  const end = await alice.getRedirect(pathOf(start.headers.get('location')));
  expect(end.status).toBe(302);
  return accountId;
}

const read = (testId: string) =>
  withDb((db) => {
    const row = db.select().from(accountTests).where(eq(accountTests.id, testId)).get();
    if (row === undefined) throw new Error('No such test');
    return row;
  });

const skipWait = () =>
  withDb((db) => {
    db.update(publicationVariants)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(publicationVariants.status, 'scheduled'))
      .run();
  });

async function settle(): Promise<void> {
  for (let round = 0; round < 40; round += 1) {
    await skipWait();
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

async function runOne(caption?: string) {
  const accountId = await makeAccount();
  // No tick for deleting by hand and no consent line: the app deletes the video itself.
  const started = await alice.post('/api/v1/account-tests', {
    accountIds: [accountId],
    ...(caption === undefined ? {} : { caption }),
  });
  const queued = (started.body.tests as Array<{ id: string }>)[0];
  if (queued === undefined) throw new Error(`Not started: ${JSON.stringify(started.body)}`);
  await settle();
  return { accountId, test: await read(queued.id) };
}

describe('testing a YouTube account', () => {
  it('uploads a private video, checks it, deletes it, checks it is gone, and passes', async () => {
    const { test } = await runOne();
    expect(test.status, test.message ?? '').toBe('passed');
    expect(test.postState).toBe('deleted');
    expect(Object.values(test.steps).map((step) => step.status)).toEqual([
      'done',
      'done',
      'done',
      'done',
    ]);
    const videos = await inApp((app) => app.mockYoutube?.videos() ?? []);
    const video = videos.find((entry) => entry.title === YOUTUBE_TEST_TITLE);
    expect(video).toMatchObject({
      requestedPrivacy: 'private',
      privacyStatus: 'private',
      madeForKids: false,
      notifySubscribers: false,
      deleted: true,
    });
  });

  it('does not ask for a tick to delete by hand: the app deletes the video itself', async () => {
    const accountId = await makeAccount();
    const started = await alice.post('/api/v1/account-tests', { accountIds: [accountId] });
    expect(started.body.refused).toEqual([]);
    expect(started.body.tests).toHaveLength(1);
    await settle();
  });

  it('fails the posting step with the reason when YouTube refuses the video, and posts nothing', async () => {
    const { test } = await runOne('Bad file [yt-fail:codec]');
    expect(test.status).toBe('failed');
    expect(test.postState).toBe('not_posted');
    expect(test.message).toContain('codec');
  });

  it('refuses an account that is not connected', async () => {
    counter += 1;
    const created = await alice.post(`/api/v1/brands/${brandId}/accounts`, {
      platform: 'youtube',
      handle: `ytt_${counter}`,
    });
    const accountId = (created.body.account as SocialAccountDto).id;
    const started = await alice.post('/api/v1/account-tests', { accountIds: [accountId] });
    expect(started.body.tests).toEqual([]);
    expect(started.body.refused[0].message).toContain('nothing to test');
  });
});
