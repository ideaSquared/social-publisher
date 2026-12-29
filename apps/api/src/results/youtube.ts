import { and, eq, gte, lte, notExists } from 'drizzle-orm';
import { RESULTS_DUE_DAYS, RESULTS_WINDOW_DAYS, canReadYoutubeResults } from '@sp/contracts';
import { schema } from '../db/index.js';
import type { Database } from '../db/index.js';
import type { Logger } from '../logger.js';
import type { YoutubeAccess } from '../youtube/access.js';
import { MAX_ANALYTICS_VIDEOS } from '../youtube/client.js';
import type { YoutubeClient } from '../youtube/client.js';

const { postResults, publicationVariants, youtubeConnections } = schema;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Housekeeping can run many times an hour. YouTube is asked at most about once an hour. */
const MIN_INTERVAL_MS = 50 * 60 * 1000;

/** The video a YouTube address is for, or null. A post made by hand has only an address. */
export function videoIdOf(address: string | null): string | null {
  const match =
    /^https?:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])/.exec(
      address ?? '',
    );
  return match?.[1] ?? null;
}

const dateOf = (time: number): string => new Date(time).toISOString().slice(0, 10);

/**
 * Reads views and the average share watched from YouTube Analytics, for each post that has been
 * live for a week and has no reading from the last week. So a post gets about one reading a week
 * until it leaves the Results page. Analytics is two to three days behind, and a video it has
 * nothing for yet is asked for again next time.
 */
export function createYoutubeResults(deps: {
  readonly db: Database;
  readonly client: YoutubeClient;
  readonly access: YoutubeAccess;
  readonly logger: Logger;
  readonly now?: () => Date;
}): { collect(): Promise<number> } {
  const { db, client, access, logger } = deps;
  let lastRun = 0;

  async function collectFor(accountId: string, now: number): Promise<number> {
    const weekAgo = new Date(now - RESULTS_DUE_DAYS * DAY_MS);
    const variantOf = new Map<string, string>();
    let first = now;
    for (const row of db
      .select({
        id: publicationVariants.id,
        externalPostId: publicationVariants.externalPostId,
        externalUrl: publicationVariants.externalUrl,
        publishedAt: publicationVariants.publishedAt,
      })
      .from(publicationVariants)
      .where(
        and(
          eq(publicationVariants.socialAccountId, accountId),
          eq(publicationVariants.status, 'published'),
          lte(publicationVariants.publishedAt, weekAgo),
          gte(publicationVariants.publishedAt, new Date(now - RESULTS_WINDOW_DAYS * DAY_MS)),
          notExists(
            db
              .select({ id: postResults.id })
              .from(postResults)
              .where(
                and(
                  eq(postResults.variantId, publicationVariants.id),
                  gte(postResults.readAt, weekAgo),
                ),
              ),
          ),
        ),
      )
      .all()) {
      const videoId = row.externalPostId ?? videoIdOf(row.externalUrl);
      if (videoId === null) continue;
      variantOf.set(videoId, row.id);
      first = Math.min(first, row.publishedAt?.getTime() ?? now);
    }

    const videoIds = [...variantOf.keys()];
    let saved = 0;
    for (let at = 0; at < videoIds.length; at += MAX_ANALYTICS_VIDEOS) {
      const result = await access.withToken(accountId, (token) =>
        client.videoResults(token, {
          videoIds: videoIds.slice(at, at + MAX_ANALYTICS_VIDEOS),
          // A day early, because the page does not say which time zone the dates are in.
          startDate: dateOf(first - DAY_MS),
          endDate: dateOf(now),
        }),
      );
      if (result.kind !== 'reply' || !result.reply.ok) {
        const failure = result.kind === 'reply' && !result.reply.ok ? result.reply.failure : null;
        logger.warn('YouTube did not give the results of an account', {
          accountId,
          reason:
            failure === null ? result.kind : failure.kind === 'api' ? failure.code : 'unreachable',
        });
        return saved;
      }
      const readAt = new Date(now);
      const values = result.reply.data.flatMap((video) => {
        const variantId = variantOf.get(video.videoId);
        return variantId === undefined
          ? []
          : [
              {
                variantId,
                readAt,
                views: video.views,
                watchedPercent: Math.round(video.averageViewPercentage * 10) / 10,
                automatic: true,
              },
            ];
      });
      for (const value of values) {
        // The post may have been deleted while YouTube was answering.
        const exists = db
          .select({ id: publicationVariants.id })
          .from(publicationVariants)
          .where(eq(publicationVariants.id, value.variantId))
          .get();
        if (exists === undefined) continue;
        db.insert(postResults).values(value).run();
        saved += 1;
      }
    }
    return saved;
  }

  return {
    async collect() {
      const now = (deps.now?.() ?? new Date()).getTime();
      if (now - lastRun < MIN_INTERVAL_MS) return 0;
      lastRun = now;
      let saved = 0;
      for (const connection of db
        .select({
          accountId: youtubeConnections.socialAccountId,
          scopes: youtubeConnections.scopes,
        })
        .from(youtubeConnections)
        .where(eq(youtubeConnections.status, 'connected'))
        .all()) {
        if (canReadYoutubeResults(connection.scopes)) {
          saved += await collectFor(connection.accountId, now);
        }
      }
      return saved;
    },
  };
}
