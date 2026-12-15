/**
 * Publishes a video to a TikTok account with the Content Posting API's Direct Post.
 *
 * Upload method: `FILE_UPLOAD` by default. The app reads the video from R2 in chunks and sends
 * each to the `upload_url` TikTok gives, so it needs nothing set up in the TikTok developer
 * portal. `PULL_FROM_URL` (TikTok downloads from `/media/<key>`) is kept behind the
 * `uploadMethod` option, because it needs the address's domain or prefix verified in the portal
 * first (https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide).
 *
 * Steps:
 *   1. query creator info with the account's token (refreshed first if it is about to expire),
 *      and check the chosen settings and the video's length against it
 *   2. save the checkpoint `initialising`, then `POST /v2/post/publish/video/init/`. Nothing is
 *      public after this: a `FILE_UPLOAD` post is made only when every byte has arrived, so a
 *      failure or a restart before the upload is safe to start again
 *   3. save the checkpoint `initialised` with the `publish_id` (the recovery key) and upload URL
 *   4. send the chunks in order (5 MB or more each, the last one takes the rest; the chunk rules
 *      are on https://developers.tiktok.com/doc/content-posting-api-reference-send-video-file),
 *      saving how far it got after each one
 *   5. TikTok processes the video: report `in_progress`, and the engine asks again by calling
 *      `publish` with the checkpoint, which then only asks `POST /v2/post/publish/status/fetch/`
 *
 * Once the last chunk is sent, anything unclear is settled by asking for the status of the
 * `publish_id`. The post is never sent again after that point, and a variant that cannot be
 * settled is `uncertain`.
 *
 * TikTok's API has no way to delete a post or to ask whether one is still there, so there is no
 * `remove` and no `exists` (see decision 243 in docs/DECISIONS.md).
 */
import { eq } from 'drizzle-orm';
import {
  TIKTOK_RECONNECT_MESSAGE,
  TIKTOK_SETTINGS_MISSING_MESSAGE,
  isPlatformUrl,
  tiktokDurationProblem,
  tiktokSettingsProblems,
} from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import type { VideoStorage } from '../media/video-storage.js';
import { markTiktokNeedsAttention } from '../tiktok/access.js';
import type { TiktokAccess } from '../tiktok/access.js';
import type { PostStatus, TiktokClient, TiktokFailure, VideoSource } from '../tiktok/client.js';
import { factsFromCreator } from '../tiktok/dto.js';
import { explainFailReason, explainFailure } from '../tiktok/messages.js';
import type { Explained } from '../tiktok/messages.js';
import type {
  Checkpoint,
  PublishOutcome,
  PublishRequest,
  PublishVideo,
  RecoveryOutcome,
  SocialProvider,
} from './provider.js';

const { tiktokConnections } = schema;

/**
 * Each chunk is 10 MiB: above TikTok's 5 MB minimum, far below its 64 MB maximum, and small
 * enough to be held in memory for one request. The last chunk takes the leftover bytes, so it is
 * under 20 MiB. A video under 20 MiB is sent as one chunk (a video up to 64 MB may be). The
 * count is `video_size` divided by `chunk_size`, rounded down, as TikTok requires.
 */
export const CHUNK_BYTES = 10 * 1024 * 1024;

export interface ChunkPlan {
  readonly chunkSize: number;
  readonly count: number;
}

export function planChunks(videoSize: number): ChunkPlan {
  if (videoSize < 2 * CHUNK_BYTES) return { chunkSize: videoSize, count: 1 };
  return { chunkSize: CHUNK_BYTES, count: Math.floor(videoSize / CHUNK_BYTES) };
}

/** The first and last byte (inclusive) of chunk `index` (from 0). The last chunk takes the rest. */
export function chunkRange(
  videoSize: number,
  plan: ChunkPlan,
  index: number,
): { readonly first: number; readonly last: number } {
  const first = index * plan.chunkSize;
  const last = index === plan.count - 1 ? videoSize - 1 : first + plan.chunkSize - 1;
  return { first, last };
}

export type TiktokUploadMethod = 'FILE_UPLOAD' | 'PULL_FROM_URL';

export interface TiktokProviderOptions {
  readonly db: Database;
  readonly client: TiktokClient;
  readonly access: TiktokAccess;
  readonly logger: Logger;
  /** Where the stored videos are read from, for `FILE_UPLOAD`. */
  readonly videoStorage: Pick<VideoStorage, 'reader'>;
  readonly uploadMethod?: TiktokUploadMethod;
  /** How long the engine is asked to wait between two looks at a video being processed. */
  readonly processingWaitMs?: number;
}

const DEFAULT_WAIT_MS = 15_000;
/** TikTok counts the title in UTF-16 units ("runes"): up to 2,200. */
const TITLE_MAX_UNITS = 2200;

const fromNoAccess = (outcome: {
  readonly kind: 'not_connected' | 'retry';
  readonly message: string;
}): PublishOutcome => ({ kind: outcome.kind, message: outcome.message });

const asRequestFailure = (explained: Explained): PublishOutcome =>
  explained.disposition === 'retry'
    ? { kind: 'retry', message: explained.message }
    : explained.disposition === 'not_connected'
      ? { kind: 'not_connected', message: explained.message }
      : { kind: 'rejected', message: explained.message };

function numberOf(checkpoint: Checkpoint | null, key: string): number | undefined {
  const value = checkpoint?.[key];
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

export function createTiktokProvider(options: TiktokProviderOptions): SocialProvider {
  const { db, client, access, logger } = options;
  const wait = options.processingWaitMs ?? DEFAULT_WAIT_MS;
  const method: TiktokUploadMethod = options.uploadMethod ?? 'FILE_UPLOAD';

  function permalinkOf(accountId: string, postId: string | undefined): string | undefined {
    if (postId === undefined) return undefined;
    const username = db
      .select({ username: tiktokConnections.username })
      .from(tiktokConnections)
      .where(eq(tiktokConnections.socialAccountId, accountId))
      .get()?.username;
    if (username === null || username === undefined || username === '') return undefined;
    // UNVERIFIED: TikTok documents no address for a post. This is the public form, which TikTok
    // redirects to the video (from memory, not read on a page of the developer documentation).
    const url = `https://www.tiktok.com/@${username}/video/${postId}`;
    return isPlatformUrl('tiktok', url) ? url : undefined;
  }

  /** The status of a post, with the login kept fresh. */
  async function statusOf(
    accountId: string,
    publishId: string,
  ): Promise<
    | { readonly kind: 'status'; readonly status: PostStatus }
    | { readonly kind: 'no_access'; readonly outcome: PublishOutcome }
    | { readonly kind: 'failed'; readonly failure: TiktokFailure }
  > {
    const result = await access.withToken(accountId, (token) =>
      client.fetchStatus(token, publishId),
    );
    if (result.kind === 'not_connected') {
      return { kind: 'no_access', outcome: { kind: 'not_connected', message: result.message } };
    }
    if (result.kind === 'retry') {
      return { kind: 'no_access', outcome: { kind: 'retry', message: result.message } };
    }
    if (!result.reply.ok) return { kind: 'failed', failure: result.reply.failure };
    return { kind: 'status', status: result.reply.data };
  }

  /** What a status means for the variant, once the video has been handed over. */
  function settle(
    request: Pick<PublishRequest, 'account'>,
    status: PostStatus,
    publishId: string,
  ): PublishOutcome | { readonly kind: 'continue_upload' } {
    switch (status.status) {
      case 'PUBLISH_COMPLETE': {
        const postId = status.postIds[0];
        const permalink = permalinkOf(request.account.id, postId);
        return {
          kind: 'published',
          // TikTok gives the post's own ID only once it is public and has passed review. Until
          // then the publish ID is what identifies the post.
          externalPostId: postId ?? publishId,
          ...(permalink === undefined ? {} : { permalink }),
        };
      }
      case 'FAILED': {
        const explained = explainFailReason(status.failReason ?? 'unknown');
        if (explained.disposition === 'not_connected') {
          const connection = db
            .select()
            .from(tiktokConnections)
            .where(eq(tiktokConnections.socialAccountId, request.account.id))
            .get();
          if (connection !== undefined) {
            markTiktokNeedsAttention(db, connection, TIKTOK_RECONNECT_MESSAGE, new Date());
          }
        }
        return asRequestFailure(explained);
      }
      case 'SEND_TO_USER_INBOX':
        return {
          kind: 'rejected',
          message:
            'TikTok put the video in the account’s drafts instead of posting it, so it is not public. Post it from the TikTok app, or check that Direct Post is switched on for this app in the TikTok developer portal.',
        };
      case 'PROCESSING_UPLOAD':
      case 'PROCESSING_DOWNLOAD':
        return { kind: 'continue_upload' };
    }
  }

  const processing = (message: string): PublishOutcome => ({
    kind: 'in_progress',
    message,
    retryAfterMs: wait,
    // Once TikTok has the whole video it publishes by itself.
    mayPublish: true,
  });

  /** Sends chunks from `fromIndex` to the end. Returns undefined when every chunk was accepted. */
  async function sendChunks(
    request: PublishRequest,
    video: PublishVideo,
    uploadUrl: string,
    plan: ChunkPlan,
    fromIndex: number,
    saved: Readonly<Record<string, string>>,
  ): Promise<PublishOutcome | undefined> {
    const reader = options.videoStorage.reader(video.storageKey, video.fileSize);
    for (let index = fromIndex; index < plan.count; index += 1) {
      const { first, last } = chunkRange(video.fileSize, plan, index);
      let bytes: Uint8Array;
      try {
        bytes = await reader.read(first, last - first + 1);
      } catch {
        // The stored video cannot be read. Nothing is public. Starting again would fail the same.
        return {
          kind: 'rejected',
          message: 'The stored video could not be read, so nothing was sent to TikTok.',
        };
      }
      if (bytes.byteLength !== last - first + 1) {
        return {
          kind: 'rejected',
          message: 'The stored video is shorter than expected, so nothing was sent to TikTok.',
        };
      }
      const reply = await client.uploadChunk(uploadUrl, {
        bytes,
        contentType: video.mimeType,
        first,
        total: video.fileSize,
      });
      if (!reply.ok) {
        const failure = reply.failure;
        if (failure.kind === 'api' && [403, 404, 416].includes(failure.httpStatus)) {
          // The upload address expired or TikTok lost its place. Nothing is public: a new
          // attempt makes a new post from the start.
          return {
            kind: 'retry',
            message:
              failure.httpStatus === 416
                ? 'TikTok lost its place in the upload. It will start the upload again.'
                : 'TikTok no longer accepts this upload. It will start the upload again.',
          };
        }
        // A network error or a TikTok error part-way: the chunk may have arrived. Keep the
        // checkpoint and ask TikTok where it is when the engine comes back.
        return {
          kind: 'retry',
          message: 'The upload to TikTok was interrupted. It will carry on.',
          keepCheckpoint: { ...saved, stage: 'initialised' },
        };
      }
      if (index < plan.count - 1) {
        await request.saveCheckpoint({
          ...saved,
          stage: 'initialised',
          nextChunk: String(index + 1),
        });
      } else {
        await request.saveCheckpoint({ ...saved, stage: 'uploaded' });
      }
    }
    return undefined;
  }

  /** The post exists on TikTok (a `publish_id` is saved): ask where it is and carry on. */
  async function resume(request: PublishRequest, video: PublishVideo): Promise<PublishOutcome> {
    const checkpoint = request.checkpoint;
    const publishId = checkpoint?.['publishId'];
    if (checkpoint === null || publishId === undefined) {
      return {
        kind: 'uncertain',
        message: 'TikTok was handed the video, but no ID was kept for it.',
      };
    }
    const asked = await statusOf(request.account.id, publishId);
    if (asked.kind === 'no_access') return asBeforeResult(asked.outcome, checkpoint);
    if (asked.kind === 'failed') {
      const failure = asked.failure;
      if (failure.kind === 'api' && failure.code === 'invalid_publish_id') {
        return {
          kind: 'uncertain',
          message:
            'TikTok no longer knows the post it was handed. Check the TikTok account to see whether the video is there before trying again.',
        };
      }
      return processing(
        'TikTok could not be asked how the video is getting on. Asking again soon.',
      );
    }
    const status = asked.status;
    const result = settle(request, status, publishId);
    if (result.kind !== 'continue_upload') return result;
    // TikTok is still working. If it has not got every byte, send the rest.
    const uploadUrl = checkpoint['uploadUrl'];
    const chunkSize = numberOf(checkpoint, 'chunkSize');
    const count = numberOf(checkpoint, 'chunkCount');
    const received = status.uploadedBytes;
    if (
      status.status === 'PROCESSING_UPLOAD' &&
      received !== null &&
      received < video.fileSize &&
      uploadUrl !== undefined &&
      chunkSize !== undefined &&
      count !== undefined
    ) {
      const plan: ChunkPlan = { chunkSize, count };
      // Carry on from the last whole chunk TikTok has. A part of a chunk is sent again.
      const fromIndex = Math.min(Math.floor(received / chunkSize), count - 1);
      const sent = await sendChunks(request, video, uploadUrl, plan, fromIndex, {
        publishId,
        uploadUrl,
        chunkSize: String(chunkSize),
        chunkCount: String(count),
      });
      if (sent !== undefined) return sent;
      return processing('The video has been sent to TikTok. TikTok is processing it.');
    }
    return processing('TikTok is processing the video.');
  }

  /** A "retry" that happens while a post exists must keep what it knows. */
  function asBeforeResult(outcome: PublishOutcome, checkpoint: Checkpoint): PublishOutcome {
    return outcome.kind === 'retry' ? { ...outcome, keepCheckpoint: checkpoint } : outcome;
  }

  async function publish(request: PublishRequest): Promise<PublishOutcome> {
    const video = request.video;
    if (video === null) {
      return {
        kind: 'rejected',
        message: 'The app posts only videos to TikTok, and this post has none.',
      };
    }
    if (request.checkpoint?.['publishId'] !== undefined) return resume(request, video);

    const settings = request.tiktok ?? null;
    if (settings === null) return { kind: 'rejected', message: TIKTOK_SETTINGS_MISSING_MESSAGE };
    if (request.caption.length > TITLE_MAX_UNITS) {
      return {
        kind: 'rejected',
        message: `The caption is ${request.caption.length} characters long counted the way TikTok counts them. TikTok allows ${TITLE_MAX_UNITS}. Shorten it.`,
      };
    }

    // 1. Creator info: read every time, as TikTok's guidelines ask, and checked against the post.
    const creator = await access.withToken(request.account.id, (token) =>
      client.creatorInfo(token),
    );
    if (creator.kind !== 'reply') return fromNoAccess(creator);
    if (!creator.reply.ok) return asRequestFailure(explainFailure(creator.reply.failure));
    const facts = factsFromCreator(creator.reply.data);
    db.update(tiktokConnections)
      .set({ creatorFacts: facts, creatorCheckedAt: new Date() })
      .where(eq(tiktokConnections.socialAccountId, request.account.id))
      .run();
    const problems = [
      ...tiktokSettingsProblems(settings, facts),
      ...[tiktokDurationProblem(video.durationMs, facts.maxVideoDurationSec)].filter(
        (problem): problem is string => problem !== null,
      ),
    ];
    if (problems.length > 0) {
      return {
        kind: 'rejected',
        message: `TikTok would not accept this post, so nothing was sent. ${problems.join(' ')}`,
      };
    }

    // 2. Init. Nothing is public until the video has been sent in full.
    const plan = planChunks(video.fileSize);
    const source: VideoSource =
      method === 'FILE_UPLOAD'
        ? {
            kind: 'file_upload',
            videoSize: video.fileSize,
            chunkSize: plan.chunkSize,
            totalChunkCount: plan.count,
          }
        : { kind: 'pull_from_url', videoUrl: video.url };
    if (source.kind === 'pull_from_url' && !video.publiclyReachable) {
      return {
        kind: 'rejected',
        message:
          'TikTok fetches the video from this site, and this site has no public address set (PUBLIC_ORIGIN), so it cannot.',
      };
    }
    await request.saveCheckpoint({ stage: 'initialising' });
    const init = await access.withToken(request.account.id, (token) =>
      client.initVideo(
        token,
        {
          title: request.caption,
          privacyLevel: settings.privacyLevel,
          disableComment: !settings.allowComment,
          disableDuet: !settings.allowDuet,
          disableStitch: !settings.allowStitch,
          brandOrganic: settings.commercial.enabled && settings.commercial.yourBrand,
          brandContent: settings.commercial.enabled && settings.commercial.brandedContent,
        },
        source,
      ),
    );
    if (init.kind !== 'reply') return fromNoAccess(init);
    if (!init.reply.ok) {
      const explained = explainFailure(init.reply.failure);
      logger.warn('TikTok refused the init call', {
        variantId: request.variantId,
        code: init.reply.failure.kind === 'api' ? init.reply.failure.code : 'unreachable',
      });
      return asRequestFailure(explained);
    }
    const { publishId, uploadUrl } = init.reply.data;

    // 3. The publish ID is the recovery key: save it before anything else.
    const saved: Record<string, string> = {
      publishId,
      videoId: video.id,
      videoSize: String(video.fileSize),
    };
    if (source.kind === 'pull_from_url') {
      await request.saveCheckpoint({ ...saved, stage: 'initialised', method: 'PULL_FROM_URL' });
      return processing('TikTok is fetching the video from this site.');
    }
    if (uploadUrl === null) {
      return { kind: 'retry', message: 'TikTok did not give an address to send the video to.' };
    }
    const withUpload = {
      ...saved,
      uploadUrl,
      chunkSize: String(plan.chunkSize),
      chunkCount: String(plan.count),
    };
    await request.saveCheckpoint({ ...withUpload, stage: 'initialised', nextChunk: '0' });

    // 4. The video, in order.
    const sent = await sendChunks(request, video, uploadUrl, plan, 0, withUpload);
    if (sent !== undefined) return sent;
    return processing('The video has been sent to TikTok. TikTok is processing it.');
  }

  async function recover(
    request: Omit<PublishRequest, 'saveCheckpoint'>,
  ): Promise<RecoveryOutcome> {
    const publishId = request.checkpoint?.['publishId'];
    // No ID: the attempt stopped before TikTok made a post, and a post is only made once every
    // byte has been sent. Nothing is public.
    if (publishId === undefined) return { kind: 'not_published' };
    const asked = await statusOf(request.account.id, publishId);
    if (asked.kind === 'no_access') {
      return {
        kind: 'uncertain',
        message:
          asked.outcome.kind === 'retry'
            ? 'TikTok could not be asked what happened to the video.'
            : 'TikTok cannot be asked, because the account is not connected.',
      };
    }
    if (asked.kind === 'failed') {
      return asked.failure.kind === 'api' && asked.failure.code === 'invalid_publish_id'
        ? {
            kind: 'uncertain',
            message: 'TikTok no longer knows the post it was handed.',
          }
        : { kind: 'uncertain', message: 'TikTok could not be asked what happened to the video.' };
    }
    const status = asked.status;
    if (status.status === 'PUBLISH_COMPLETE') {
      const postId = status.postIds[0];
      const permalink = permalinkOf(request.account.id, postId);
      return {
        kind: 'published',
        externalPostId: postId ?? publishId,
        ...(permalink === undefined ? {} : { permalink }),
      };
    }
    // Still being received, being processed or failed: the next `publish` call, which keeps the
    // checkpoint, carries on or reports the failure in words. Nothing is sent again from here.
    return {
      kind: 'in_progress',
      message: 'TikTok is still working on the video.',
      retryAfterMs: wait,
      mayPublish: true,
    };
  }

  return { platform: 'tiktok', publish, recover };
}
