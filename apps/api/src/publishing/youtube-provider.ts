/**
 * Uploads a video to a YouTube channel with `videos.insert`, resumable.
 *
 * Protocol (https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol):
 *   1. `POST /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status` with the
 *      metadata and the file's size and type. The answer's `Location` is the session address.
 *   2. `PUT` the bytes to it in chunks, each a multiple of 256 KiB (only the last may be smaller),
 *      with `Content-Range: bytes first-last/total`. A chunk that is not the last answers 308
 *      with `Range: bytes=0-N`. The last answers 200 or 201 with the video.
 *   3. After an interruption, `PUT` with no body and a `Content-Range` whose range is a star and whose total is the file size answers where
 *      the session is (308 and `Range`), or, when it is complete, the video again. A session
 *      that no longer exists answers 404 and the upload starts from the beginning.
 *
 * Nothing exists on YouTube until the last byte has arrived, so everything before that is safe
 * to start again. The steps and what is saved (the checkpoint):
 *   - `initialising`  saved before the session is requested
 *   - `session`       saved with the session address as soon as it is known
 *   - `finalising`    saved just before the LAST chunk is sent: from here a video may exist
 *   - `uploaded`      saved with `videoId` as soon as YouTube names the video
 * After `videoId` is known the video is never sent again: the app only asks `videos.list`
 * (status, processingDetails) until YouTube says it is processed, reads back
 * `status.privacyStatus`, sets the cover with `thumbnails.set` if the post has one (a refusal is
 * a note, not a failure), and reports the video published.
 *
 * An answer that is lost: the status request returns the finished video, so the app settles it
 * by asking. If the session is gone and every byte had been sent (`finalising`), the app looks
 * at the channel's latest uploads (the uploads playlist, `playlistItems.list`, 1 unit; the
 * `search.list` alternative costs 100 units from a bucket of 100 calls a day) for a video with
 * the title it set, made after the attempt began. Found: it is that video. Not found: the
 * variant is `uncertain` and waits for a person. It is never uploaded a second time on an
 * unclear result. If the session is gone before the last chunk, no video can exist (UNVERIFIED
 * beyond the protocol page, which says only that an expired session starts again) and the
 * upload starts again.
 *
 * Limits. Chunks are 8 MiB (32 x 256 KiB). One run sends at most 16 chunks (128 MiB) and then
 * reports `in_progress`, so a run makes at most about 35 subrequests (an R2 read, a YouTube call
 * per chunk) and a restart picks up from YouTube's own count. The largest video the app accepts
 * is 500 MiB: 63 chunks, 4 runs. See docs/setup/youtube-app.md.
 */
import {
  YOUTUBE_SETTINGS_MISSING_MESSAGE,
  YOUTUBE_RECONNECT_MESSAGE,
  youtubeForcedPrivateMessage,
  youtubeReadBackMessage,
  youtubeSettingsProblems,
  isYoutubeVisibility,
  isPlatformUrl,
} from '@sp/contracts';
import type { YoutubePostSettings } from '@sp/contracts';
import type { Database } from '../db/index.js';
import type { Logger } from '../logger.js';
import type { VideoStorage } from '../media/video-storage.js';
import { markYoutubeNeedsAttention, getYoutubeConnectionFor } from '../youtube/access.js';
import type { YoutubeAccess } from '../youtube/access.js';
import type { YoutubeClient, YoutubeFailure, VideoInfo } from '../youtube/client.js';
import { explainFailure, explainRejection, explainUploadFailure } from '../youtube/messages.js';
import type { Explained } from '../youtube/messages.js';
import type {
  Checkpoint,
  ExistsOutcome,
  PostReference,
  PublishOutcome,
  PublishRequest,
  PublishVideo,
  PublishImage,
  RecoveryOutcome,
  RemoveOutcome,
  SocialProvider,
} from './provider.js';

/** 32 x 256 KiB. The protocol wants a multiple of 256 KiB. */
export const CHUNK_BYTES = 32 * 256 * 1024;
/** The most chunks one run sends before it reports `in_progress` and carries on later. */
export const MAX_CHUNKS_PER_RUN = 16;
const DEFAULT_WAIT_MS = 15_000;
/** The largest cover read into memory. */
const COVER_MAX_BYTES = 20 * 1024 * 1024;
/** A video found in the uploads list must be this much newer than the attempt's start, or older by no more than this. */
const START_SLACK_MS = 60_000;

export interface YoutubeProviderOptions {
  readonly db: Database;
  readonly client: YoutubeClient;
  readonly access: YoutubeAccess;
  readonly logger: Logger;
  readonly videoStorage: Pick<VideoStorage, 'reader'>;
  /** How long the engine is asked to wait between two looks at a video being processed. */
  readonly processingWaitMs?: number;
  /** Chunks sent in one run before it reports `in_progress` and carries on later. Tests lower it. */
  readonly maxChunksPerRun?: number;
  readonly now?: () => Date;
}

/** The first and last byte (inclusive) of the chunk that starts at `offset`. */
export function chunkAt(
  size: number,
  offset: number,
): { readonly first: number; readonly last: number } {
  return { first: offset, last: Math.min(offset + CHUNK_BYTES, size) - 1 };
}

/** How many chunks a file of this size is sent in. */
export function chunkCount(size: number): number {
  return Math.ceil(size / CHUNK_BYTES);
}

const fromNoAccess = (outcome: {
  readonly kind: 'not_connected' | 'retry';
  readonly message: string;
}): PublishOutcome => ({ kind: outcome.kind, message: outcome.message });

const asRequestFailure = (explained: Explained): PublishOutcome =>
  explained.disposition === 'retry'
    ? {
        kind: 'retry',
        message: explained.message,
        ...(explained.retryAfterMs === undefined ? {} : { retryAfterMs: explained.retryAfterMs }),
      }
    : explained.disposition === 'not_connected'
      ? { kind: 'not_connected', message: explained.message }
      : { kind: 'rejected', message: explained.message };

const permalinkOf = (videoId: string): string | undefined => {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  return isPlatformUrl('youtube', url) ? url : undefined;
};

/** `jpeg`, `png`, or undefined, from the first bytes of an image. */
function imageTypeOf(bytes: Uint8Array): 'image/jpeg' | 'image/png' | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  return undefined;
}

export function createYoutubeProvider(options: YoutubeProviderOptions): SocialProvider {
  const { db, client, access, logger } = options;
  const wait = options.processingWaitMs ?? DEFAULT_WAIT_MS;
  const now = (): Date => options.now?.() ?? new Date();
  const maxChunks = options.maxChunksPerRun ?? MAX_CHUNKS_PER_RUN;

  const processing = (
    message: string,
    mayPublish: boolean,
    retryAfterMs = wait,
  ): PublishOutcome => ({
    kind: 'in_progress',
    message,
    retryAfterMs,
    mayPublish,
  });

  function failureText(failure: YoutubeFailure): string {
    return failure.kind === 'api' ? failure.code : 'unreachable';
  }

  /** The video's state, with the login kept fresh. */
  async function infoOf(
    accountId: string,
    videoId: string,
  ): Promise<
    | { readonly kind: 'info'; readonly info: VideoInfo | null }
    | { readonly kind: 'no_access'; readonly outcome: PublishOutcome }
    | { readonly kind: 'failed'; readonly explained: Explained }
  > {
    const result = await access.withToken(accountId, (token) => client.getVideo(token, videoId));
    if (result.kind !== 'reply') return { kind: 'no_access', outcome: fromNoAccess(result) };
    if (!result.reply.ok) {
      return { kind: 'failed', explained: explainFailure(result.reply.failure, now()) };
    }
    return { kind: 'info', info: result.reply.data };
  }

  /** Sets the cover. Never fails the post: the result is a sentence to add to the note, or nothing. */
  async function setCover(
    request: Pick<PublishRequest, 'account' | 'variantId'>,
    video: PublishVideo | null,
    videoId: string,
  ): Promise<string | undefined> {
    const cover: PublishImage | null = video?.cover ?? null;
    if (cover === null) return undefined;
    if (cover.storageKey === undefined || cover.fileSize === undefined) return undefined;
    if (cover.fileSize > COVER_MAX_BYTES) {
      return 'The cover image was not sent: it is too large for the app to send to YouTube.';
    }
    let bytes: Uint8Array;
    try {
      bytes = await options.videoStorage
        .reader(cover.storageKey, cover.fileSize)
        .read(0, cover.fileSize);
    } catch {
      return 'The cover image could not be read, so YouTube chose its own.';
    }
    const mimeType = imageTypeOf(bytes);
    if (mimeType === undefined) {
      return 'The cover image is not a JPEG or PNG, so YouTube chose its own.';
    }
    const result = await access.withToken(request.account.id, (token) =>
      client.setThumbnail(token, videoId, { bytes, mimeType }),
    );
    if (result.kind === 'reply' && result.reply.ok) return undefined;
    const reason =
      result.kind === 'reply' && !result.reply.ok ? failureText(result.reply.failure) : 'no access';
    logger.warn('YouTube did not take a cover image', { variantId: request.variantId, reason });
    return `YouTube did not accept the cover image (${reason}), so it chose its own. Custom thumbnails can be refused for a channel that is not verified (UNVERIFIED), and a channel can set one in YouTube Studio.`;
  }

  /**
   * The video exists on YouTube: ask how it is getting on. `published` only when YouTube says it
   * is processed, and then what it reports for `privacyStatus` is read back and written down.
   */
  async function settleVideo(
    request: Pick<PublishRequest, 'account' | 'variantId' | 'youtube'>,
    video: PublishVideo | null,
    videoId: string,
    afterwards: 'publish' | 'recover',
  ): Promise<PublishOutcome> {
    const asked = await infoOf(request.account.id, videoId);
    if (asked.kind === 'no_access') {
      return asked.outcome.kind === 'not_connected'
        ? {
            kind: 'uncertain',
            message: `The video was uploaded to YouTube (${videoId}), but the login stopped working before YouTube could be asked about it. ${YOUTUBE_RECONNECT_MESSAGE}`,
          }
        : processing(
            'YouTube could not be asked how the video is getting on. Asking again soon.',
            true,
          );
    }
    if (asked.kind === 'failed') {
      // The video is there; only the question failed. Ask again, and the engine gives up as
      // uncertain if it never works.
      return processing(asked.explained.message, true, asked.explained.retryAfterMs ?? wait);
    }
    const info = asked.info;
    if (info === null) {
      return processing('YouTube does not list the video yet. Asking again soon.', true);
    }
    if (info.uploadStatus === 'failed') {
      return { kind: 'rejected', message: explainUploadFailure(info.failureReason) };
    }
    if (info.uploadStatus === 'rejected') {
      return { kind: 'rejected', message: explainRejection(info.rejectionReason) };
    }
    if (info.uploadStatus === 'deleted') {
      return {
        kind: 'rejected',
        message: 'YouTube deleted the video after it was uploaded, so nothing is published.',
      };
    }
    if (info.processingStatus === 'failed' || info.processingStatus === 'terminated') {
      return {
        kind: 'rejected',
        message: `YouTube could not process the video (${info.processingStatus}), so nothing is published.`,
      };
    }
    const done = info.uploadStatus === 'processed' || info.processingStatus === 'succeeded';
    if (!done) return processing('YouTube is processing the video.', true);

    const requested = request.youtube?.visibility;
    const actual = info.privacyStatus;
    const notes: string[] = [];
    if (actual === null) {
      notes.push('YouTube did not say whether the video is public, unlisted or private.');
    } else if (requested !== undefined && actual === requested) {
      notes.push(youtubeReadBackMessage(actual));
    } else if (requested !== undefined && actual === 'private' && isYoutubeVisibility(requested)) {
      notes.push(youtubeForcedPrivateMessage(requested));
    } else {
      notes.push(
        `${youtubeReadBackMessage(actual)}${requested === undefined ? '' : ` It was set to ${requested}.`}`,
      );
    }
    if (afterwards === 'publish') {
      const cover = await setCover(request, video, videoId);
      if (cover !== undefined) notes.push(cover);
    }
    const permalink = permalinkOf(videoId);
    return {
      kind: 'published',
      externalPostId: videoId,
      ...(permalink === undefined ? {} : { permalink }),
      note: notes.join(' '),
    };
  }

  /**
   * The upload session is gone. Before the last chunk nothing can exist, so the upload starts
   * again. After it, the channel's latest uploads are searched for the video by title; if it is
   * not there the variant is uncertain: it is never uploaded again on an unclear result.
   */
  async function sessionGone(
    request: PublishRequest,
    checkpoint: Checkpoint,
  ): Promise<PublishOutcome> {
    if (checkpoint['stage'] !== 'finalising') {
      return {
        kind: 'retry',
        message:
          'YouTube no longer has the upload session, and no video was made. It will upload again from the start.',
      };
    }
    const settings = request.youtube;
    const startedAt = Number(checkpoint['startedAt'] ?? '0');
    const recent = await access.withToken(request.account.id, (token) =>
      client.recentUploads(token),
    );
    if (recent.kind === 'reply' && recent.reply.ok && settings !== null && settings !== undefined) {
      const found = recent.reply.data.find(
        (upload) =>
          upload.title === settings.title &&
          upload.publishedAt !== null &&
          upload.publishedAt.getTime() >= startedAt - START_SLACK_MS,
      );
      if (found !== undefined) {
        await request.saveCheckpoint({ ...checkpoint, stage: 'uploaded', videoId: found.videoId });
        return processing(
          'The video was found on the channel. Checking how it is getting on.',
          true,
          1000,
        );
      }
    }
    return {
      kind: 'uncertain',
      message:
        'The last part of the video was sent to YouTube, but YouTube no longer knows the upload and no video with this title was found among the channel’s latest uploads. Open YouTube Studio to see whether the video is there before trying again.',
    };
  }

  /** Sends the file from `offset`, at most `MAX_CHUNKS_PER_RUN` chunks. */
  async function sendFrom(
    request: PublishRequest,
    video: PublishVideo,
    checkpoint: Checkpoint,
    sessionUri: string,
    startOffset: number,
  ): Promise<PublishOutcome> {
    const reader = options.videoStorage.reader(video.storageKey, video.fileSize);
    let offset = startOffset;
    let sent = 0;
    while (offset < video.fileSize) {
      if (sent >= maxChunks) {
        await request.saveCheckpoint({ ...checkpoint, stage: 'session', received: String(offset) });
        return processing('Part of the video has been sent to YouTube. Sending the rest.', false);
      }
      const { first, last } = chunkAt(video.fileSize, offset);
      const isLast = last + 1 === video.fileSize;
      let bytes: Uint8Array;
      try {
        bytes = await reader.read(first, last - first + 1);
      } catch {
        return {
          kind: 'rejected',
          message: 'The stored video could not be read, so nothing more was sent to YouTube.',
        };
      }
      if (bytes.byteLength !== last - first + 1) {
        return {
          kind: 'rejected',
          message:
            'The stored video is shorter than expected, so nothing more was sent to YouTube.',
        };
      }
      if (isLast) {
        // From here on a video may exist, so an unclear result is settled by asking.
        await request.saveCheckpoint({ ...checkpoint, stage: 'finalising' });
      }
      const result = await access.withToken(request.account.id, (token) =>
        client.uploadChunk(token, sessionUri, {
          bytes,
          first,
          total: video.fileSize,
          mimeType: video.mimeType,
        }),
      );
      if (result.kind !== 'reply') {
        return result.kind === 'retry'
          ? {
              kind: 'retry',
              message: result.message,
              keepCheckpoint: { ...checkpoint, stage: isLast ? 'finalising' : 'session' },
            }
          : fromNoAccess(result);
      }
      const reply = result.reply;
      if (!reply.ok) {
        const failure = reply.failure;
        if (failure.kind === 'api' && failure.code === 'session_gone') {
          return sessionGone(request, isLast ? { ...checkpoint, stage: 'finalising' } : checkpoint);
        }
        const temporary = failure.kind === 'unreachable' || failure.httpStatus >= 500;
        if (isLast && temporary) {
          // The video may have been made and only the answer lost: ask the session next time.
          return processing(
            'The last part was sent to YouTube but no answer came back. Asking YouTube what it has.',
            true,
          );
        }
        const explained = explainFailure(failure, now());
        if (explained.disposition === 'retry') {
          return {
            kind: 'retry',
            message: temporary
              ? 'The upload to YouTube was interrupted. It will carry on.'
              : explained.message,
            keepCheckpoint: { ...checkpoint, stage: 'session' },
            ...(explained.retryAfterMs === undefined
              ? {}
              : { retryAfterMs: explained.retryAfterMs }),
          };
        }
        return asRequestFailure(explained);
      }
      if (reply.data.kind === 'done') {
        const videoCheckpoint: Checkpoint = {
          ...checkpoint,
          stage: 'uploaded',
          videoId: reply.data.videoId,
        };
        await request.saveCheckpoint(videoCheckpoint);
        return settleVideo(request, video, reply.data.videoId, 'publish');
      }
      const received = reply.data.received;
      if (received <= offset) {
        return {
          kind: 'retry',
          message: 'YouTube did not accept the video data. It will try again.',
          keepCheckpoint: { ...checkpoint, stage: 'session' },
        };
      }
      offset = received;
      sent += 1;
      if (!isLast || offset < video.fileSize) {
        await request.saveCheckpoint({ ...checkpoint, stage: 'session', received: String(offset) });
      }
    }
    // Every byte is sent but YouTube has not said it holds a video: ask the session.
    return processing('The video has been sent to YouTube. Asking YouTube what it has.', true);
  }

  /** A session address is saved: ask where it is and carry on. */
  async function resumeUpload(
    request: PublishRequest,
    video: PublishVideo,
    checkpoint: Checkpoint,
    sessionUri: string,
  ): Promise<PublishOutcome> {
    const result = await access.withToken(request.account.id, (token) =>
      client.uploadStatus(token, sessionUri, video.fileSize),
    );
    if (result.kind !== 'reply') {
      return result.kind === 'retry'
        ? { kind: 'retry', message: result.message, keepCheckpoint: checkpoint }
        : fromNoAccess(result);
    }
    const reply = result.reply;
    if (!reply.ok) {
      const failure = reply.failure;
      if (failure.kind === 'api' && failure.code === 'session_gone') {
        return sessionGone(request, checkpoint);
      }
      const explained = explainFailure(failure, now());
      return explained.disposition === 'retry'
        ? {
            ...(asRequestFailure(explained) as Extract<PublishOutcome, { kind: 'retry' }>),
            keepCheckpoint: checkpoint,
          }
        : asRequestFailure(explained);
    }
    if (reply.data.kind === 'done') {
      await request.saveCheckpoint({
        ...checkpoint,
        stage: 'uploaded',
        videoId: reply.data.videoId,
      });
      return settleVideo(request, video, reply.data.videoId, 'publish');
    }
    return sendFrom(request, video, checkpoint, sessionUri, reply.data.received);
  }

  async function publish(request: PublishRequest): Promise<PublishOutcome> {
    const video = request.video;
    if (video === null) {
      return {
        kind: 'rejected',
        message: 'The app uploads only videos to YouTube, and this post has none.',
      };
    }
    const checkpoint = request.checkpoint;
    const videoId = checkpoint?.['videoId'];
    if (checkpoint !== null && videoId !== undefined) {
      return settleVideo(request, video, videoId, 'publish');
    }
    const sessionUri = checkpoint?.['sessionUri'];
    if (checkpoint !== null && sessionUri !== undefined) {
      return resumeUpload(request, video, checkpoint, sessionUri);
    }

    const settings: YoutubePostSettings | null = request.youtube ?? null;
    if (settings === null) return { kind: 'rejected', message: YOUTUBE_SETTINGS_MISSING_MESSAGE };
    const problems = youtubeSettingsProblems(settings, request.caption);
    if (problems.length > 0) {
      return {
        kind: 'rejected',
        message: `YouTube would not accept this post, so nothing was sent. ${problems.join(' ')}`,
      };
    }

    const base: Record<string, string> = {
      stage: 'initialising',
      videoSize: String(video.fileSize),
      startedAt: String(now().getTime()),
    };
    await request.saveCheckpoint(base);
    const init = await access.withToken(request.account.id, (token) =>
      client.initUpload(
        token,
        {
          title: settings.title,
          description: request.caption,
          tags: settings.tags,
          categoryId: settings.categoryId,
          privacyStatus: settings.visibility,
          madeForKids: settings.madeForKids,
        },
        { size: video.fileSize, mimeType: video.mimeType },
        settings.notifySubscribers,
      ),
    );
    if (init.kind !== 'reply') return fromNoAccess(init);
    if (!init.reply.ok) {
      logger.warn('YouTube refused to start an upload', {
        variantId: request.variantId,
        code: failureText(init.reply.failure),
      });
      return asRequestFailure(explainFailure(init.reply.failure, now()));
    }
    // The session address is the recovery key: save it before anything else.
    const withSession: Record<string, string> = {
      ...base,
      stage: 'session',
      sessionUri: init.reply.data.sessionUri,
      received: '0',
    };
    await request.saveCheckpoint(withSession);
    return sendFrom(request, video, withSession, init.reply.data.sessionUri, 0);
  }

  async function recover(
    request: Omit<PublishRequest, 'saveCheckpoint'>,
  ): Promise<RecoveryOutcome> {
    const checkpoint = request.checkpoint;
    const videoId = checkpoint?.['videoId'];
    if (checkpoint !== null && videoId !== undefined) {
      const settled = await settleVideo(request, request.video, videoId, 'recover');
      if (settled.kind === 'published') {
        return {
          kind: 'published',
          externalPostId: settled.externalPostId,
          ...(settled.permalink === undefined ? {} : { permalink: settled.permalink }),
          ...(settled.note === undefined ? {} : { note: settled.note }),
        };
      }
      if (settled.kind === 'in_progress') return settled;
      return {
        kind: 'uncertain',
        message: 'message' in settled ? settled.message : 'YouTube could not be asked.',
      };
    }
    const sessionUri = checkpoint?.['sessionUri'];
    // No session: the attempt stopped before YouTube had a video. Nothing is public.
    if (checkpoint === null || sessionUri === undefined) return { kind: 'not_published' };
    // A session: the next `publish` call asks it where it is and carries on (or finds the
    // finished video). Nothing is sent again from here.
    return {
      kind: 'in_progress',
      message: 'The upload to YouTube was interrupted. It will carry on.',
      retryAfterMs: wait,
      mayPublish: checkpoint['stage'] === 'finalising',
    };
  }

  async function remove(reference: PostReference): Promise<RemoveOutcome> {
    const result = await access.withToken(reference.account.id, (token) =>
      client.deleteVideo(token, reference.externalPostId),
    );
    if (result.kind === 'not_connected') return { kind: 'not_connected', message: result.message };
    if (result.kind === 'retry') return { kind: 'retry', message: result.message };
    if (result.reply.ok) {
      return result.reply.data === 'deleted' ? { kind: 'removed' } : { kind: 'already_gone' };
    }
    const failure = result.reply.failure;
    if (failure.kind === 'api' && failure.code === 'forbidden') {
      return {
        kind: 'permission_refused',
        message: `YouTube would not let the app delete this video. Delete it in YouTube Studio, then mark it as deleted here. ${failure.message}`,
      };
    }
    const explained = explainFailure(failure, now());
    if (explained.disposition === 'not_connected') {
      const connection = getYoutubeConnectionFor(db, reference.account.id);
      if (connection !== undefined) {
        markYoutubeNeedsAttention(db, connection, explained.message, now());
      }
      return { kind: 'not_connected', message: explained.message };
    }
    return explained.disposition === 'retry'
      ? { kind: 'retry', message: explained.message }
      : { kind: 'failed', message: explained.message };
  }

  async function exists(reference: PostReference): Promise<ExistsOutcome> {
    const asked = await infoOf(reference.account.id, reference.externalPostId);
    if (asked.kind === 'no_access') {
      return {
        kind: 'unknown',
        message: 'message' in asked.outcome ? asked.outcome.message : 'YouTube could not be asked.',
      };
    }
    if (asked.kind === 'failed') return { kind: 'unknown', message: asked.explained.message };
    if (asked.info === null || asked.info.uploadStatus === 'deleted') return { kind: 'gone' };
    return { kind: 'exists' };
  }

  return { platform: 'youtube', publish, recover, remove, exists };
}
