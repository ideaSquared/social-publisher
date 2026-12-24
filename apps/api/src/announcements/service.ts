import { and, eq, gte, inArray, isNotNull, isNull, lte, notExists, sql } from 'drizzle-orm';
import { youtubeReadBackMessage } from '@sp/contracts';
import type { Platform } from '@sp/contracts';
import type { Database, PublicationVariant } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { loadPostContent } from '../media/post-media.js';
import type { PublicMedia } from '../media/public-address.js';
import type { FetchLike } from '../meta/graph.js';
import { announcedVenture } from './config.js';
import type { ConfiguredAnnouncements } from './config.js';

const { brands, postAnnouncements, posts, publicationVariants, socialAccounts, workspaces } =
  schema;

/**
 * Tells the ideaSquared bot about each post that has gone live, once per post, so it can put a copy
 * in Discord. Publishing never waits for this and never fails because of it: a post is picked up
 * from the database after it is published, and the call runs on its own.
 *
 * One row per post in `post_announcements` is what makes it once. The row is claimed (its next try
 * moved ahead) before anything is sent, and the bot ignores a post ID it has already posted, so a
 * try whose answer was lost is safe to repeat.
 */

/** How far back a publication is picked up. The scheduler looks at least hourly. */
export const PICK_UP_WITHIN_MS = 2 * 60 * 60 * 1000;
/** Waits after the first, second and later failed tries. */
export const ANNOUNCE_RETRY_DELAYS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const;
/** After this long the copy is given up: old news is not worth posting. */
export const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
/** How long to wait for the post's other accounts that are being published now, to list them too. */
export const WAIT_FOR_OTHERS_MS = 10 * 60_000;
const LOOK_AGAIN_MS = 60_000;
const BATCH = 5;
const TIMEOUT_MS = 15_000;

/** The bot's limits. */
const MAX_TEXT = 2000;
const MAX_LINKS = 6;
const MAX_URL = 300;

export interface AnnouncerDeps {
  readonly db: Database;
  /** Undefined switches everything off. */
  readonly config: () => ConfiguredAnnouncements | undefined;
  readonly fetch: FetchLike;
  readonly media: PublicMedia;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface Announcer {
  /** Records newly published posts and says when the next copy is due. */
  nextWake(): Date | null;
  /** Sends what is due. Claims it all before the first call goes out. */
  run(): Promise<void>;
}

interface LiveVariant {
  readonly variant: PublicationVariant;
  readonly platform: Exclude<Platform, 'discord'>;
  readonly url: string;
}

/**
 * Whether everyone can see the published post. An address is not enough: YouTube gives one for a
 * private or unlisted video, and may keep a video private that was meant to be public, so what
 * YouTube reported is read. TikTok's direct posts are public only when that was chosen. A post made
 * by hand has no platform ID, and is taken at the word of the person who gave its address.
 */
function isPublic(
  variant: PublicationVariant,
  platform: Platform,
  throughPostiz: boolean,
): boolean {
  if (variant.externalPostId === null) return true;
  if (platform === 'youtube') {
    return variant.publishNote?.startsWith(youtubeReadBackMessage('public')) ?? false;
  }
  if (platform === 'tiktok' && !throughPostiz) {
    return variant.tiktokSettings?.privacyLevel === 'PUBLIC_TO_EVERYONE';
  }
  return true;
}

/** The accounts these posts are live on with a public address, first published first. */
function liveVariants(db: Database, postIds: readonly string[], now: Date) {
  const live = new Map<string, LiveVariant[]>();
  const rows = db
    .select({
      variant: publicationVariants,
      platform: socialAccounts.platform,
      postiz: socialAccounts.postizIntegrationId,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(
      and(
        inArray(publicationVariants.postId, [...postIds]),
        eq(publicationVariants.status, 'published'),
        lte(publicationVariants.publishedAt, now),
        isNotNull(publicationVariants.externalUrl),
      ),
    )
    .orderBy(publicationVariants.publishedAt, socialAccounts.platform)
    .all();
  for (const { variant, platform, postiz } of rows) {
    const url = variant.externalUrl;
    // A message in Discord is already in Discord, and its channel may be private.
    if (platform === 'discord' || url === null) continue;
    if (!url.startsWith('https://') || url.length > MAX_URL) continue;
    if (!isPublic(variant, platform, postiz !== null)) continue;
    live.set(variant.postId, [...(live.get(variant.postId) ?? []), { variant, platform, url }]);
  }
  return live;
}

const shorten = (text: string): string =>
  text.length <= MAX_TEXT
    ? text
    : // Never cut a character in half.
      `${text.slice(0, MAX_TEXT - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;

export function createAnnouncer(deps: AnnouncerDeps): Announcer {
  const { db, logger } = deps;
  const clock = (): Date => deps.now?.() ?? new Date();

  const ventureOf = (postId: string): string | undefined => {
    const row = db
      .select({ brand: brands.slug, workspace: workspaces.slug, internal: workspaces.isInternal })
      .from(posts)
      .innerJoin(brands, eq(brands.id, posts.brandId))
      .innerJoin(workspaces, eq(workspaces.id, posts.workspaceId))
      .where(eq(posts.id, postId))
      .get();
    // The internal workspace holds connection tests, which are deleted again.
    return row === undefined || row.internal
      ? undefined
      : announcedVenture(row.brand, row.workspace);
  };

  /** Adds a row for each post that went live lately and has none. */
  function record(now: Date): void {
    const recent = db
      .selectDistinct({ postId: publicationVariants.postId })
      .from(publicationVariants)
      .where(
        and(
          eq(publicationVariants.status, 'published'),
          gte(publicationVariants.publishedAt, new Date(now.getTime() - PICK_UP_WITHIN_MS)),
          lte(publicationVariants.publishedAt, now),
          isNotNull(publicationVariants.externalUrl),
          notExists(
            db
              .select({ one: sql`1` })
              .from(postAnnouncements)
              .where(eq(postAnnouncements.postId, publicationVariants.postId)),
          ),
        ),
      )
      .limit(50)
      .all()
      .map((row) => row.postId);
    if (recent.length === 0) return;
    for (const postId of liveVariants(db, recent, now).keys()) {
      if (ventureOf(postId) === undefined) continue;
      db.insert(postAnnouncements)
        .values({ postId, nextAttemptAt: now, createdAt: now })
        .onConflictDoNothing()
        .run();
    }
  }

  /** True while another account of the post is being published at this moment. */
  const othersAreGoingOut = (postId: string, now: Date): boolean =>
    db
      .select({ id: publicationVariants.id })
      .from(publicationVariants)
      .where(
        and(
          eq(publicationVariants.postId, postId),
          inArray(publicationVariants.status, ['scheduled', 'publishing']),
          lte(publicationVariants.scheduledAt, now),
        ),
      )
      .get() !== undefined;

  /** Takes the copies that are due, with what to send for each. */
  function claim(now: Date) {
    const due = db
      .select()
      .from(postAnnouncements)
      .where(and(isNull(postAnnouncements.sentAt), lte(postAnnouncements.nextAttemptAt, now)))
      .orderBy(postAnnouncements.nextAttemptAt)
      .limit(BATCH)
      .all();
    const live = liveVariants(
      db,
      due.map((row) => row.postId),
      now,
    );
    const claimed: Array<{ readonly postId: string; readonly body: string }> = [];
    for (const { postId, attemptCount, createdAt } of due) {
      const age = now.getTime() - createdAt.getTime();
      const variants = live.get(postId);
      const brand = ventureOf(postId);
      const row = eq(postAnnouncements.postId, postId);
      const first = variants?.[0];
      if (first === undefined || variants === undefined || brand === undefined) {
        // Taken back or deleted since. If it goes live again it is recorded again.
        db.delete(postAnnouncements).where(row).run();
        continue;
      }
      if (age >= GIVE_UP_AFTER_MS) {
        db.update(postAnnouncements).set({ nextAttemptAt: null }).where(row).run();
        logger.warn('Gave up copying a post to Discord', { postId, attempts: attemptCount });
        continue;
      }
      if (attemptCount === 0 && age < WAIT_FOR_OTHERS_MS && othersAreGoingOut(postId, now)) {
        db.update(postAnnouncements)
          .set({ nextAttemptAt: new Date(now.getTime() + LOOK_AGAIN_MS) })
          .where(row)
          .run();
        continue;
      }
      const delay =
        ANNOUNCE_RETRY_DELAYS_MS[Math.min(attemptCount, ANNOUNCE_RETRY_DELAYS_MS.length - 1)] ??
        ANNOUNCE_RETRY_DELAYS_MS[0];
      db.update(postAnnouncements)
        .set({
          attemptCount: attemptCount + 1,
          nextAttemptAt: new Date(now.getTime() + delay),
        })
        .where(row)
        .run();
      const content = loadPostContent(db, [postId]).get(postId);
      const image = content?.images[0] ?? content?.video?.cover;
      claimed.push({
        postId,
        body: JSON.stringify({
          id: postId,
          brand,
          text: shorten(first.variant.caption.trim()),
          links: variants.slice(0, MAX_LINKS).map(({ platform, url }) => ({ platform, url })),
          ...(image != null && deps.media.publiclyReachable
            ? { imageUrl: deps.media.publicUrl(image.storageKey) }
            : {}),
        }),
      });
    }
    return claimed;
  }

  return {
    nextWake() {
      if (deps.config() === undefined) return null;
      record(clock());
      const next = db
        .select({ at: postAnnouncements.nextAttemptAt })
        .from(postAnnouncements)
        .where(and(isNull(postAnnouncements.sentAt), isNotNull(postAnnouncements.nextAttemptAt)))
        .orderBy(postAnnouncements.nextAttemptAt)
        .limit(1)
        .get();
      return next?.at ?? null;
    },

    async run() {
      const config = deps.config();
      if (config === undefined) return;
      record(clock());
      for (const { postId, body } of claim(clock())) {
        let status: number | undefined;
        try {
          const response = await deps.fetch(config.url, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${config.secret}`,
              'Content-Type': 'application/json',
            },
            body,
            redirect: 'manual',
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          status = response.status;
          await response.body?.cancel();
        } catch {
          status = undefined;
        }
        if (status === undefined || status < 200 || status > 299) {
          // Only the status: the answer and the request are not logged. The rest of the batch
          // would most likely fail the same way, and is already set to be tried again.
          logger.warn('Could not copy a post to Discord; it will be tried again', {
            postId,
            status: status ?? 'no answer',
          });
          return;
        }
        db.update(postAnnouncements)
          .set({ sentAt: clock(), nextAttemptAt: null })
          .where(eq(postAnnouncements.postId, postId))
          .run();
        logger.info('Copied a post to Discord', { postId });
      }
    },
  };
}
