import { runDurableObjectAlarm } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Platform } from '@sp/contracts';
import { youtubeForcedPrivateMessage, youtubeReadBackMessage } from '@sp/contracts';
import { announcedVenture, configuredAnnouncements } from '../src/announcements/config.js';
import {
  ANNOUNCE_RETRY_DELAYS_MS,
  GIVE_UP_AFTER_MS,
  PICK_UP_WITHIN_MS,
  WAIT_FOR_OTHERS_MS,
  createAnnouncer,
} from '../src/announcements/service.js';
import type { PublicationVariant } from '../src/db/index.js';
import { schema } from '../src/db/index.js';
import { silentLogger } from '../src/logger.js';
import { markPosted } from '../src/posts/service.js';
import {
  appStub,
  attachMedia,
  createBrand,
  createOrganisation,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';

/** Copies of published posts in Discord, against a stand-in for the ideaSquared bot. */

const URL_ = 'https://bot.example.test/media';
const SECRET = 'announce-secret-not-real';
const MINUTE = 60_000;

let workspaceId: string;
let brandId: string;
let personalBrandId: string;
let counter = 0;
let clock: Date;
let calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }>;
let answer: () => Response | Promise<Response>;

type Overrides = Partial<PublicationVariant> & { platform?: Platform };

/** A post with one variant per entry, published a moment ago on Instagram unless it says otherwise. */
function post(variants: Overrides[] = [{}], brand = brandId): Promise<string> {
  return withDb((db) => {
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId: brand })
      .returning({ id: schema.posts.id })
      .get().id;
    for (const { platform = 'instagram', ...values } of variants) {
      counter += 1;
      const socialAccountId = db
        .insert(schema.socialAccounts)
        .values({ workspaceId, brandId: brand, platform, handle: `announce_${counter}` })
        .returning({ id: schema.socialAccounts.id })
        .get().id;
      db.insert(schema.publicationVariants)
        .values({
          workspaceId,
          postId,
          socialAccountId,
          caption: 'Hello',
          status: 'published',
          scheduledAt: clock,
          publishedAt: clock,
          externalPostId: `ext_${counter}`,
          externalUrl: `https://example.com/${platform}/${counter}`,
          ...values,
        })
        .run();
    }
    return postId;
  });
}

/** Runs the announcer at the test's time. */
const run = (configured = true) =>
  withDb((db) =>
    createAnnouncer({
      db,
      config: () => (configured ? { url: URL_, secret: SECRET } : undefined),
      fetch: async (url, init) => {
        calls.push({
          url,
          auth: new Headers(init?.headers).get('Authorization'),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return answer();
      },
      media: {
        publicUrl: (key) => `https://app.example.test/media/${key}`,
        publiclyReachable: true,
      },
      logger: silentLogger,
      now: () => clock,
    }).run(),
  );
const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};
const rows = () => withDb((db) => db.select().from(schema.postAnnouncements).all());

beforeAll(async () => {
  const organisationId = await createOrganisation('Announcements');
  workspaceId = await createWorkspace(organisationId, 'ideaSquared');
  brandId = await createBrand(workspaceId, 'ideaSquared');
  personalBrandId = await createBrand(workspaceId, 'Personal');
});

beforeEach(async () => {
  clock = new Date();
  calls = [];
  answer = () => Response.json({ ok: true });
  await withDb((db) => {
    db.delete(schema.posts).run();
  });
});

describe('copying a published post to Discord', () => {
  it('sends the caption, links and first image of a post, once', async () => {
    const postId = await post([
      { platform: 'instagram', publishedAt: new Date(clock.getTime() - 1000) },
      { platform: 'linkedin', caption: 'Hello from LinkedIn' },
    ]);
    await withDb((db) => {
      const asset = db
        .insert(schema.mediaAssets)
        .values({
          workspaceId,
          filename: 'a.jpg',
          storageKey: `announce/${postId}.jpg`,
          mimeType: 'image/jpeg',
          fileSize: 1,
          width: 1,
          height: 1,
        })
        .returning({ id: schema.mediaAssets.id })
        .get();
      attachMedia(db, postId, [asset.id]);
    });
    await run();
    await run();
    later(MINUTE * 90);
    await run();
    expect(calls).toEqual([
      {
        url: URL_,
        auth: `Bearer ${SECRET}`,
        body: {
          id: postId,
          brand: 'ideasquared',
          text: 'Hello',
          links: [
            { platform: 'instagram', url: expect.stringContaining('/instagram/') as string },
            { platform: 'linkedin', url: expect.stringContaining('/linkedin/') as string },
          ],
          imageUrl: `https://app.example.test/media/announce/${postId}.jpg`,
        },
      },
    ]);
  });

  it('does not send again when another account of the post goes out later', async () => {
    const postId = await post([
      {},
      {
        status: 'scheduled',
        publishedAt: null,
        externalUrl: null,
        scheduledAt: new Date(clock.getTime() + 60 * MINUTE),
      },
    ]);
    await run();
    expect(calls).toHaveLength(1);
    later(61 * MINUTE);
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'published', publishedAt: clock, externalUrl: 'https://example.com/late' })
        .where(eq(schema.publicationVariants.postId, postId))
        .run();
    });
    await run();
    expect(calls).toHaveLength(1);
  });

  it('waits a little for accounts being published now, but not for ever', async () => {
    await post([{}, { status: 'publishing', publishedAt: null, externalUrl: null }]);
    await run();
    expect(calls).toHaveLength(0);
    later(WAIT_FOR_OTHERS_MS);
    await run();
    expect(calls).toHaveLength(1);
  });

  it('sends nothing for a post that is not published', async () => {
    await post([{ status: 'scheduled', publishedAt: null, externalUrl: null }]);
    await post([{ status: 'failed', publishedAt: null, externalUrl: null }]);
    await run();
    expect(calls).toHaveLength(0);
  });

  it.each<[string, Overrides]>([
    ['has no address', { externalUrl: null }],
    ['is planned on the platform for later', { publishedAt: new Date(Date.now() + 60 * MINUTE) }],
    ['went to Discord', { platform: 'discord' }],
    [
      'is an unlisted YouTube video',
      { platform: 'youtube', publishNote: youtubeReadBackMessage('unlisted') },
    ],
    [
      'was kept private by YouTube',
      { platform: 'youtube', publishNote: youtubeForcedPrivateMessage('public') },
    ],
    ['is a TikTok post not known to be public', { platform: 'tiktok' }],
  ])('leaves out a post that %s', async (_, variant) => {
    await post([variant]);
    await run();
    expect(calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('sends a YouTube video that YouTube reports as public', async () => {
    const note = `${youtubeReadBackMessage('public')} The cover was not set.`;
    await post([{ platform: 'youtube', publishNote: note }]);
    await run();
    expect(calls).toHaveLength(1);
  });

  it('sends a post made by hand when its address was given, and not without one', async () => {
    const byHand: Overrides = {
      platform: 'x',
      status: 'ready_to_post',
      publishedAt: null,
      externalPostId: null,
      externalUrl: null,
    };
    const variantOf = (postId: string) =>
      withDb(
        (db) =>
          db
            .select({ id: schema.publicationVariants.id })
            .from(schema.publicationVariants)
            .where(eq(schema.publicationVariants.postId, postId))
            .get()?.id ?? '',
      );
    const withLink = await variantOf(await post([byHand]));
    const without = await variantOf(await post([byHand]));
    await withDb((db) => {
      markPosted(db, withLink, { postUrl: 'https://x.com/ideasquared/status/1', now: clock });
      markPosted(db, without, { postUrl: null, now: clock });
    });
    await run();
    expect(calls.map((call) => call.body['links'])).toEqual([
      [{ platform: 'x', url: 'https://x.com/ideasquared/status/1' }],
    ]);
  });

  it('never sends a personal brand, even in a venture workspace', async () => {
    await post([{}], personalBrandId);
    await run();
    expect(calls).toHaveLength(0);
  });

  it('does not send old posts when it is switched on', async () => {
    await post([{ publishedAt: new Date(clock.getTime() - PICK_UP_WITHIN_MS - MINUTE) }]);
    await run();
    expect(calls).toHaveLength(0);
  });

  it('records and sends nothing while it is not configured', async () => {
    await post();
    await run(false);
    expect(calls).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it('shortens a long caption without cutting a character in half', async () => {
    await post([{ caption: `${'x'.repeat(1998)}🎉 and more` }]);
    await run();
    expect(calls[0]?.body['text']).toBe(`${'x'.repeat(1998)}…`);
  });
});

describe('when the bot does not answer well', () => {
  it.each<[string, () => Response]>([
    ['refuses', () => new Response('no', { status: 503 })],
    [
      'cannot be reached',
      () => {
        throw new Error('network');
      },
    ],
  ])('tries again later when it %s, with the same post ID', async (_, broken) => {
    const postId = await post();
    answer = broken;
    await run();
    await run();
    expect(calls).toHaveLength(1);
    answer = () => Response.json({ ok: true });
    later(ANNOUNCE_RETRY_DELAYS_MS[0]);
    await run();
    expect(calls.map((call) => call.body['id'])).toEqual([postId, postId]);
    expect((await rows())[0]).toMatchObject({ sentAt: clock, nextAttemptAt: null });
  });

  it('gives up after a day', async () => {
    await post();
    answer = () => new Response('no', { status: 502 });
    await run();
    later(GIVE_UP_AFTER_MS);
    await run();
    expect(calls).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ sentAt: null, nextAttemptAt: null });
  });

  it('forgets a post that was taken back before it was sent', async () => {
    const postId = await post();
    answer = () => new Response('no', { status: 502 });
    await run();
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'deleted' })
        .where(eq(schema.publicationVariants.postId, postId))
        .run();
    });
    later(ANNOUNCE_RETRY_DELAYS_MS[0]);
    await run();
    expect(calls).toHaveLength(1);
    expect(await rows()).toHaveLength(0);
  });
});

describe('in the app', () => {
  afterEach(async () => {
    await inApp((app) => {
      app.announcementConfig = { url: undefined, secret: undefined };
    });
  });

  it('is off with the stand-in platform, so test posts never reach the real Discord', async () => {
    expect(await inApp((app) => app.announcementConfig)).toEqual({
      url: undefined,
      secret: undefined,
    });
  });

  it('publishes and plans the next wake-up without waiting for the bot', async () => {
    const lines: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((line: string) => lines.push(line));
    const postId = await post([
      {
        status: 'scheduled',
        publishedAt: null,
        externalPostId: null,
        externalUrl: null,
        scheduledAt: new Date(Date.now() - 1000),
      },
      {},
    ]);
    await inApp(async (app) => {
      app.announcementConfig = { url: URL_, secret: SECRET };
      let release: (response: Response) => void = () => undefined;
      app.announceFetch = () =>
        new Promise((resolve) => {
          release = resolve;
        });
      // The bot has not answered yet, and the run still ends.
      await app.scheduler.wake();
      const statuses = app.db
        .select({ status: schema.publicationVariants.status })
        .from(schema.publicationVariants)
        .where(eq(schema.publicationVariants.postId, postId))
        .all();
      expect(statuses.map((row) => row.status)).toEqual(['published', 'published']);
      release(new Response('secret answer', { status: 500 }));
      await vi.waitFor(() => expect(lines.join()).toContain('Could not copy a post to Discord'));
    });
    warn.mockRestore();
    expect(lines.join()).not.toContain(SECRET);
    expect(lines.join()).not.toContain('secret answer');
    const alarm = await inApp((_app, state) => state.storage.getAlarm());
    expect(alarm ?? 0).toBeGreaterThan(Date.now());
    expect(alarm ?? 0).toBeLessThanOrEqual(Date.now() + ANNOUNCE_RETRY_DELAYS_MS[0]);
  });

  it('sends a post marked as posted by hand at the next wake-up, which is soon', async () => {
    await post();
    const sent: string[] = [];
    await inApp(async (app) => {
      app.announcementConfig = { url: URL_, secret: SECRET };
      app.announceFetch = async (url) => {
        sent.push(url);
        return Response.json({ ok: true });
      };
      await app.scheduler.plan();
    });
    const alarm = await inApp((_app, state) => state.storage.getAlarm());
    expect(alarm ?? Infinity).toBeLessThanOrEqual(Date.now() + 10_000);
    await runDurableObjectAlarm(appStub());
    await vi.waitFor(() => expect(sent).toEqual([URL_]));
  });
});

describe('settings', () => {
  it('needs both the address and the secret, and an https address', () => {
    expect(configuredAnnouncements({ url: URL_, secret: SECRET })).toEqual({
      url: URL_,
      secret: SECRET,
    });
    expect(configuredAnnouncements({ url: URL_, secret: undefined })).toBeUndefined();
    expect(configuredAnnouncements({ url: undefined, secret: SECRET })).toBeUndefined();
    expect(configuredAnnouncements({ url: 'http://bot.test', secret: SECRET })).toBeUndefined();
  });

  it.each([
    ['ideasquared', 'ideasquared', 'ideasquared'],
    ['adopt-dont-shop', 'adoptdontshop', 'adoptdontshop'],
    ['creatrgrid', 'creatrgrid', 'creatrgrid'],
    ['wellyboot-games', 'wellyboot-games', 'wellyboot'],
    ['muck-in', 'wellyboot-games', 'wellyboot'],
    ['personal', 'ideasquared', undefined],
    ['personal', 'personal', undefined],
    ['pairflix', 'pairflix', undefined],
  ])('sends the brand %s of the workspace %s to %s', (brand, workspace, venture) => {
    expect(announcedVenture(brand, workspace)).toBe(venture);
  });
});
