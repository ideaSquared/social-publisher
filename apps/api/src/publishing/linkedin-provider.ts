/**
 * Publishes to a LinkedIn company page or showcase page through LinkedIn's Posts API, as the page
 * (`author: urn:li:organization:N`), with the organisation's LinkedIn login.
 *
 * What it sends (https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api):
 * - text: `commentary` only;
 * - one image: `content.media.id` = `urn:li:image:` (Images API);
 * - two or more images: `content.multiImage.images` (MultiImage API: 2 to 20, organic only), which
 *   is how a carousel goes to LinkedIn (LinkedIn's own "carousel" is for sponsored posts only);
 * - a video: `content.media.id` = `urn:li:video:` (Videos API).
 *
 * Steps. Nothing is public until step 4, so every failure before it is safe to try again.
 *   1. images: for each, `initializeUpload`, PUT the bytes (read from R2), and record the image
 *      URN in the checkpoint at once, so a retry reuses what LinkedIn already has;
 *   2. a video: `initializeUpload` (LinkedIn gives 4 MiB parts, each with its own address), PUT
 *      each part from R2 and keep its ETag in the checkpoint, at most `MAX_PARTS_PER_RUN` parts
 *      per run (then `in_progress`, so a run stays well inside the Worker's limits), then
 *      `finalizeUpload` with the ETags;
 *   3. wait until LinkedIn says every image and the video is AVAILABLE (`in_progress` while it
 *      is PROCESSING, rejected on PROCESSING_FAILED);
 *   4. checkpoint `publishing`, then the one call that makes the post public: `POST /rest/posts`.
 *      The post URN comes back in the `x-restli-id` header and is checkpointed as `created`.
 *
 * After step 4 starts, an unclear result is settled by asking LinkedIn (the post by URN, or the
 * page's recent posts matched on the media URNs or, for text, the text and time), never by
 * sending again. LinkedIn documents no idempotency key for posts, so when it cannot be asked the
 * result is `uncertain` and waits for a person.
 */
import {
  LINKEDIN_MAX_IMAGES,
  LINKEDIN_VIDEO_RULES,
  PLATFORM_RULES,
  isPlatformUrl,
} from '@sp/contracts';
import type { LinkedinCredentials, LinkedinNoAccess } from '../linkedin/access.js';
import { LinkedInError, classifyLinkedInError } from '../linkedin/client.js';
import type {
  LinkedInClient,
  LinkedInPost,
  PostContent,
  VideoPartInstruction,
} from '../linkedin/client.js';
import type { Logger } from '../logger.js';
import type { RangeReader } from '../media/mp4.js';
import type {
  Checkpoint,
  ExistsOutcome,
  PostReference,
  PublishImage,
  PublishOutcome,
  PublishRequest,
  PublishVideo,
  RecoveryOutcome,
  RemoveOutcome,
  SocialProvider,
} from './provider.js';

export type LinkedInProblem = 'token' | 'permission';

export interface LinkedInProviderOptions {
  readonly client: LinkedInClient;
  /** The page and token for an account. Never log what it returns. */
  readonly credentials: (accountId: string) => Promise<LinkedinCredentials | LinkedinNoAccess>;
  /** Reads stored images and videos from R2, by range. */
  readonly media: { reader(key: string, size: number): RangeReader };
  readonly logger: Logger;
  /** Told when LinkedIn refuses the login or the page, so the account can be marked. */
  readonly reportProblem?: (accountId: string, problem: LinkedInProblem) => void | Promise<void>;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Wait before the second look at the page's posts. */
  readonly lookAgainAfterMs?: number;
  /** Wait between checks that uploaded media has been processed, within one run. */
  readonly mediaPollMs?: number;
  readonly mediaPollAttempts?: number;
  /** How long the engine is asked to wait before looking at media being processed again. */
  readonly processingWaitMs?: number;
  /** Video parts sent in one run before it reports `in_progress`. Tests lower it. */
  readonly maxPartsPerRun?: number;
}

/** How far before the attempt began a post may be dated and still count as this attempt's. */
const CLOCK_SLACK_MS = 2 * 60 * 1000;
const LINKEDIN_ORIGIN = 'https://www.linkedin.com';
/** 16 parts of 4 MiB: 64 MiB, about 35 subrequests (an R2 read and a PUT each) per run. */
export const MAX_PARTS_PER_RUN = 16;
const DEFAULT_PROCESSING_WAIT_MS = 15_000;
/** Images are at most 8 MiB in this app (`MEDIA_MAX_BYTES`); a larger stored file is refused. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const RECONNECT_HINT =
  'Press Reconnect LinkedIn on the LinkedIn page. The person who logs in must be a super admin or content admin of the page.';

type Failure = Extract<PublishOutcome, { kind: 'retry' | 'rejected' | 'not_connected' }>;
type Stop = Failure | Extract<PublishOutcome, { kind: 'in_progress' }>;

type Verdict =
  | { readonly kind: 'published'; readonly externalPostId: string; readonly permalink: string }
  | { readonly kind: 'not_published' }
  | { readonly kind: 'unknown' };

const isCredentials = (
  value: LinkedinCredentials | LinkedinNoAccess,
): value is LinkedinCredentials => !('kind' in value);

/**
 * Characters LinkedIn's `little` text format reserves
 * (https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format).
 * Each is escaped with a backslash so the caption is shown as typed. A `#` is left alone when a
 * letter or digit follows, so hashtags still work, and escaped otherwise. Whether LinkedIn keeps
 * an escaped `_` inside a hashtag (`#my\_tag`) as one hashtag is UNVERIFIED.
 */
export function toLittleText(caption: string): string {
  return caption
    .replace(/[|{}@[\]()<>\\*_~]/g, (character) => `\\${character}`)
    .replace(/#(?![\p{L}\p{N}])/gu, '\\#');
}

/** The reverse of {@link toLittleText}, also reading LinkedIn's hashtag template. */
export function fromLittleText(commentary: string): string {
  return commentary.replace(/\{hashtag\|\\?[#＃]\|([^}]*)\}/g, '#$1').replace(/\\([\s\S])/g, '$1');
}

/**
 * The post's address. Documented as `https://www.linkedin.com/feed/update/urn:li:ugcPost:<id>/`;
 * the same form for a `urn:li:share:` ID is UNVERIFIED.
 */
export function linkedInPermalink(postUrn: string): string {
  return `${LINKEDIN_ORIGIN}/feed/update/${postUrn}/`;
}

/** A permalink only if it passes the platform's address rule. */
function safePermalink(postUrn: string): string {
  const address = linkedInPermalink(postUrn);
  return isPlatformUrl('linkedin', address) ? address : `${LINKEDIN_ORIGIN}/feed/`;
}

function parseList(value: string | undefined): unknown[] {
  if (value === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as unknown[]) : [];
  } catch {
    return [];
  }
}

function stringsOf(value: string | undefined): string[] {
  return parseList(value).filter((item): item is string => typeof item === 'string');
}

interface UploadedImage {
  readonly assetId: string;
  readonly urn: string;
}

function imagesOf(value: string | undefined): UploadedImage[] {
  return parseList(value).flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const assetId = record['assetId'];
    const urn = record['urn'];
    return typeof assetId === 'string' && typeof urn === 'string' ? [{ assetId, urn }] : [];
  });
}

function partsOf(value: string | undefined): VideoPartInstruction[] {
  return parseList(value).flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const record = item as Record<string, unknown>;
    const uploadUrl = record['u'];
    const firstByte = record['f'];
    const lastByte = record['l'];
    return typeof uploadUrl === 'string' &&
      typeof firstByte === 'number' &&
      typeof lastByte === 'number'
      ? [{ uploadUrl, firstByte, lastByte }]
      : [];
  });
}

export function createLinkedInProvider(options: LinkedInProviderOptions): SocialProvider {
  const { client, logger } = options;
  const now = (): Date => options.now?.() ?? new Date();
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const lookAgainAfterMs = options.lookAgainAfterMs ?? 5000;
  const pollMs = options.mediaPollMs ?? 1500;
  const pollAttempts = options.mediaPollAttempts ?? 3;
  const processingWait = options.processingWaitMs ?? DEFAULT_PROCESSING_WAIT_MS;
  const maxParts = options.maxPartsPerRun ?? MAX_PARTS_PER_RUN;
  const captionMax = PLATFORM_RULES.linkedin.captionMaxLength;

  const waiting = (message: string): Stop => ({
    kind: 'in_progress',
    message,
    retryAfterMs: processingWait,
    mayPublish: false,
  });

  async function report(accountId: string, problem: LinkedInProblem): Promise<void> {
    try {
      await options.reportProblem?.(accountId, problem);
    } catch {
      logger.warn('Could not record a LinkedIn connection problem', { accountId });
    }
  }

  /** Turns an error into an outcome. Only call this for a call that cannot have published. */
  async function failureFor(error: unknown, accountId: string): Promise<Failure> {
    if (!(error instanceof LinkedInError)) {
      return { kind: 'retry', message: 'An unexpected error stopped the post to LinkedIn.' };
    }
    switch (classifyLinkedInError(error)) {
      case 'token':
        await report(accountId, 'token');
        return {
          kind: 'not_connected',
          message: `LinkedIn no longer accepts the login: it has expired or been revoked. ${RECONNECT_HINT}`,
        };
      case 'permission':
        await report(accountId, 'permission');
        return {
          kind: 'not_connected',
          message: `LinkedIn refused to let the app post to this page (${error.message}). ${RECONNECT_HINT}`,
        };
      case 'rate_limit':
        return {
          kind: 'retry',
          message: `LinkedIn is limiting requests from this app. It will be tried again later. LinkedIn said: ${error.message}`,
          // LinkedIn's limits are per day and reset at midnight UTC; an hour is a reasonable wait.
          retryAfterMs: 60 * 60 * 1000,
        };
      case 'transient':
        return {
          kind: 'retry',
          message: `LinkedIn had a temporary problem or could not be reached. It will be tried again later. Details: ${error.message}`,
        };
      case 'rejected':
        return { kind: 'rejected', message: `LinkedIn refused this post: ${error.message}` };
    }
  }

  async function readAll(
    key: string | undefined,
    size: number | undefined,
  ): Promise<Uint8Array | null> {
    if (key === undefined || size === undefined || size <= 0 || size > MAX_IMAGE_BYTES) return null;
    try {
      const bytes = await options.media.reader(key, size).read(0, size);
      return bytes.byteLength === size ? bytes : null;
    } catch {
      return null;
    }
  }

  /** Waits until LinkedIn has processed every image. */
  async function imagesReady(
    token: string,
    accountId: string,
    urns: readonly string[],
  ): Promise<true | Stop> {
    const pending = new Set(urns);
    for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
      for (const urn of [...pending]) {
        try {
          const status = await client.imageStatus(token, urn);
          if (status === 'AVAILABLE') pending.delete(urn);
          if (status === 'PROCESSING_FAILED') {
            return {
              kind: 'rejected',
              message: 'LinkedIn could not process one of the images, so nothing was posted.',
            };
          }
        } catch (error) {
          return failureFor(error, accountId);
        }
      }
      if (pending.size === 0) return true;
      if (attempt < pollAttempts - 1) await sleep(pollMs);
    }
    return waiting('LinkedIn is still processing the images. Nothing has been posted yet.');
  }

  /** Uploads every image not already with LinkedIn. Returns their URNs in order. */
  async function prepareImages(
    request: PublishRequest,
    creds: LinkedinCredentials,
  ): Promise<string[] | Stop> {
    const done = imagesOf(request.checkpoint?.['images']);
    const uploaded = new Map(done.map((item) => [item.assetId, item.urn]));
    const kept: UploadedImage[] = [];
    for (const image of request.images) {
      const known = uploaded.get(image.id);
      if (known !== undefined) {
        kept.push({ assetId: image.id, urn: known });
        continue;
      }
      const bytes = await readAll(image.storageKey, image.fileSize);
      if (bytes === null) {
        return {
          kind: 'rejected',
          message: 'An image of this post could not be read from storage, so nothing was posted.',
        };
      }
      try {
        const slot = await client.initializeImageUpload(creds.accessToken, creds.organisationUrn);
        await client.uploadImage(creds.accessToken, slot.uploadUrl, bytes);
        kept.push({ assetId: image.id, urn: slot.imageUrn });
      } catch (error) {
        const failure = await failureFor(error, request.account.id);
        // Images LinkedIn already has are kept for the next attempt.
        return failure.kind === 'retry' && kept.length > 0
          ? { ...failure, keepCheckpoint: { stage: 'images', images: JSON.stringify(kept) } }
          : failure;
      }
      await request.saveCheckpoint({ stage: 'images', images: JSON.stringify(kept) });
    }
    const urns = kept.map((item) => item.urn);
    const ready = await imagesReady(creds.accessToken, request.account.id, urns);
    return ready === true ? urns : ready;
  }

  /** Waits until LinkedIn has processed the video. */
  async function videoReady(
    token: string,
    accountId: string,
    videoUrn: string,
  ): Promise<true | Stop> {
    for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
      try {
        const state = await client.videoStatus(token, videoUrn);
        if (state.status === 'AVAILABLE') return true;
        if (state.status === 'PROCESSING_FAILED') {
          return {
            kind: 'rejected',
            message: `LinkedIn could not process the video${state.failureReason === undefined ? '' : ` (${state.failureReason})`}, so nothing was posted.`,
          };
        }
      } catch (error) {
        return failureFor(error, accountId);
      }
      if (attempt < pollAttempts - 1) await sleep(pollMs);
    }
    return waiting('LinkedIn is processing the video. Nothing has been posted yet.');
  }

  /** Sends the video in parts, carrying on from the checkpoint. Returns its URN once processed. */
  async function prepareVideo(
    request: PublishRequest,
    creds: LinkedinCredentials,
    video: PublishVideo,
  ): Promise<string | Stop> {
    const rules = LINKEDIN_VIDEO_RULES;
    if (video.fileSize < rules.minBytes || video.fileSize > rules.maxBytes) {
      return {
        kind: 'rejected',
        message: 'LinkedIn takes videos from 75 KB to 500 MB, so nothing was sent.',
      };
    }
    if (
      video.durationMs > 0 &&
      (video.durationMs < rules.minDurationMs || video.durationMs > rules.maxDurationMs)
    ) {
      return {
        kind: 'rejected',
        message: 'LinkedIn takes videos from 3 seconds to 30 minutes long, so nothing was sent.',
      };
    }
    const token = creds.accessToken;
    const checkpoint = request.checkpoint;
    const sameVideo = checkpoint?.['videoAsset'] === video.id;
    if (
      sameVideo &&
      checkpoint?.['stage'] === 'video_finalized' &&
      checkpoint['videoUrn'] !== undefined
    ) {
      const ready = await videoReady(token, request.account.id, checkpoint['videoUrn']);
      return ready === true ? checkpoint['videoUrn'] : ready;
    }

    let base: Record<string, string>;
    let parts: VideoPartInstruction[];
    let etags: string[];
    if (
      sameVideo &&
      checkpoint?.['stage'] === 'video_parts' &&
      checkpoint['videoUrn'] !== undefined
    ) {
      base = { ...checkpoint };
      parts = partsOf(checkpoint['parts']);
      etags = stringsOf(checkpoint['etags']);
    } else {
      try {
        const upload = await client.initializeVideoUpload(
          token,
          creds.organisationUrn,
          video.fileSize,
        );
        parts = [...upload.parts];
        etags = [];
        base = {
          stage: 'video_parts',
          videoAsset: video.id,
          videoUrn: upload.videoUrn,
          uploadToken: upload.uploadToken,
          parts: JSON.stringify(
            parts.map((part) => ({ u: part.uploadUrl, f: part.firstByte, l: part.lastByte })),
          ),
          etags: '[]',
        };
      } catch (error) {
        return failureFor(error, request.account.id);
      }
      await request.saveCheckpoint(base);
    }
    const videoUrn = base['videoUrn'] ?? '';
    if (parts.length === 0 || etags.length > parts.length) {
      // The record of the upload is unreadable: start the video again. Nothing is public.
      return {
        kind: 'retry',
        message: 'The record of the video upload was unreadable. It will start again.',
      };
    }

    const reader = options.media.reader(video.storageKey, video.fileSize);
    let sent = 0;
    while (etags.length < parts.length) {
      if (sent >= maxParts) {
        return waiting(
          `Part of the video has been sent to LinkedIn (${etags.length} of ${parts.length} parts). Sending the rest.`,
        );
      }
      const part = parts[etags.length];
      if (part === undefined) break;
      const length = part.lastByte - part.firstByte + 1;
      let bytes: Uint8Array;
      try {
        bytes = await reader.read(part.firstByte, length);
      } catch {
        return {
          kind: 'rejected',
          message: 'The stored video could not be read, so nothing more was sent to LinkedIn.',
        };
      }
      if (bytes.byteLength !== length) {
        return {
          kind: 'rejected',
          message:
            'The stored video is shorter than expected, so nothing more was sent to LinkedIn.',
        };
      }
      try {
        etags.push(await client.uploadVideoPart(part.uploadUrl, bytes));
      } catch (error) {
        if (
          error instanceof LinkedInError &&
          error.kind === 'api' &&
          error.httpStatus !== undefined &&
          error.httpStatus < 500 &&
          error.httpStatus !== 429 &&
          error.httpStatus !== 408
        ) {
          // An expired or refused upload address (LinkedIn answers 401 for an expired one, and
          // EXPIRED_UPLOAD_URL): the upload starts again from the beginning. Nothing is public.
          return {
            kind: 'retry',
            message: `LinkedIn did not take a part of the video (${error.message}). The upload will start again.`,
          };
        }
        return {
          kind: 'retry',
          message: 'The upload of the video to LinkedIn was interrupted. It will carry on.',
          keepCheckpoint: { ...base, etags: JSON.stringify(etags) },
        };
      }
      sent += 1;
      await request.saveCheckpoint({ ...base, etags: JSON.stringify(etags) });
    }

    try {
      await client.finalizeVideoUpload(token, videoUrn, base['uploadToken'] ?? '', etags);
    } catch (error) {
      const failure = await failureFor(error, request.account.id);
      if (failure.kind === 'retry') {
        return { ...failure, keepCheckpoint: { ...base, etags: JSON.stringify(etags) } };
      }
      // LinkedIn refused to put the parts together: start the video again once more.
      return failure.kind === 'rejected'
        ? { kind: 'retry', message: `${failure.message} The video will be uploaded again.` }
        : failure;
    }
    await request.saveCheckpoint({ stage: 'video_finalized', videoAsset: video.id, videoUrn });
    const ready = await videoReady(token, request.account.id, videoUrn);
    return ready === true ? videoUrn : ready;
  }

  function matches(post: LinkedInPost, caption: string, media: readonly string[]): boolean {
    if (media.length > 0) {
      return post.mediaUrns.length > 0 && media.every((urn) => post.mediaUrns.includes(urn));
    }
    return post.mediaUrns.length === 0 && fromLittleText(post.commentary).trim() === caption.trim();
  }

  /** Looks through the page's recent posts for the one an unclear attempt may have made. */
  async function look(
    creds: LinkedinCredentials,
    caption: string,
    media: readonly string[],
    startedAtMs: number,
  ): Promise<Verdict> {
    let found: LinkedInPost[];
    try {
      found = await client.recentPosts(creds.accessToken, creds.organisationUrn, 20);
    } catch {
      return { kind: 'unknown' };
    }
    const hits: Array<{ id: string; at: number }> = [];
    let otherSinceStart = 0;
    for (const post of found) {
      if (post.createdAt === undefined || post.createdAt < startedAtMs - CLOCK_SLACK_MS) continue;
      // A post that failed or never left draft is not public, so it is not this attempt's result.
      if (post.lifecycleState === 'PUBLISH_FAILED' || post.lifecycleState === 'DRAFT') continue;
      if (matches(post, caption, media)) hits.push({ id: post.id, at: post.createdAt });
      else otherSinceStart += 1;
    }
    if (hits.length > 0) {
      const best = hits.reduce((a, b) => (b.at > a.at ? b : a));
      return { kind: 'published', externalPostId: best.id, permalink: safePermalink(best.id) };
    }
    // Posts made since the attempt began that do not match could still be ours if LinkedIn
    // reads text or media back differently from how they were sent (UNVERIFIED).
    return otherSinceStart === 0 ? { kind: 'not_published' } : { kind: 'unknown' };
  }

  /** Asks the page whether an attempt published, looking twice before saying it did not. */
  async function verify(
    creds: LinkedinCredentials,
    caption: string,
    media: readonly string[],
    startedAtMs: number,
  ): Promise<Verdict> {
    let verdict = await look(creds, caption, media, startedAtMs);
    if (verdict.kind === 'not_published') {
      // LinkedIn may still be finishing a request that got no answer, and its listing may lag.
      await sleep(lookAgainAfterMs);
      verdict = await look(creds, caption, media, startedAtMs);
    }
    return verdict;
  }

  /** A post LinkedIn lists as published, or queued to publish, counts as made. */
  async function knownPost(creds: LinkedinCredentials, postId: string): Promise<Verdict> {
    try {
      const post = await client.getPost(creds.accessToken, postId);
      if (
        post !== null &&
        (post.lifecycleState === 'PUBLISHED' || post.lifecycleState === 'PUBLISH_REQUESTED')
      ) {
        return { kind: 'published', externalPostId: post.id, permalink: safePermalink(post.id) };
      }
    } catch {
      // Fall back to the page's list.
    }
    return { kind: 'unknown' };
  }

  /** Settles an attempt that reached `POST /rest/posts`. Never sends it again. */
  async function settleSent(
    creds: LinkedinCredentials,
    caption: string,
    checkpoint: Checkpoint,
  ): Promise<Verdict> {
    const startedAt = Number(checkpoint['startedAt']);
    const postId = checkpoint['postId'];
    if (postId !== undefined) {
      const known = await knownPost(creds, postId);
      if (known.kind === 'published') return known;
    }
    if (!Number.isFinite(startedAt)) return { kind: 'unknown' };
    return verify(creds, caption, stringsOf(checkpoint['media']), startedAt);
  }

  async function publish(request: PublishRequest): Promise<PublishOutcome> {
    const found = await options.credentials(request.account.id);
    if (!isCredentials(found)) return found;
    const creds = found;
    const caption = request.caption;

    const earlier = request.checkpoint;
    const earlierStage = earlier?.['stage'];
    if (earlier !== null && (earlierStage === 'publishing' || earlierStage === 'created')) {
      // An earlier run reached the call that makes the post public. Only ask; never send again.
      const verdict = await settleSent(creds, caption, earlier);
      if (verdict.kind === 'published') return verdict;
      return {
        kind: 'uncertain',
        message:
          'An earlier attempt sent the post to LinkedIn, and it could not be checked whether it went out.',
      };
    }

    if (caption.length > captionMax) {
      return {
        kind: 'rejected',
        message: `The caption is longer than the ${captionMax} characters LinkedIn allows.`,
      };
    }
    const video: PublishVideo | null = request.video;
    const images: readonly PublishImage[] = request.images;
    if (video === null && images.length === 0 && caption.trim() === '') {
      // `commentary` is required and LinkedIn lists a blank field as an error.
      return { kind: 'rejected', message: 'A LinkedIn post with no image or video needs text.' };
    }
    if (images.length > LINKEDIN_MAX_IMAGES) {
      return { kind: 'rejected', message: 'LinkedIn takes at most 20 images in one post.' };
    }

    let content: PostContent = { kind: 'none' };
    let media: string[] = [];
    if (video !== null) {
      const prepared = await prepareVideo(request, creds, video);
      if (typeof prepared !== 'string') return prepared;
      content = { kind: 'media', id: prepared };
      media = [prepared];
    } else if (images.length > 0) {
      const prepared = await prepareImages(request, creds);
      if (!Array.isArray(prepared)) return prepared;
      media = prepared;
      const [only] = prepared;
      content =
        prepared.length === 1 && only !== undefined
          ? { kind: 'media', id: only }
          : { kind: 'multiImage', ids: prepared };
    }

    const base: Record<string, string> = {
      startedAt: String(now().getTime()),
      kind: content.kind,
      media: JSON.stringify(media),
    };
    let postId: string | undefined;
    try {
      // After this checkpoint, the next call may make the post public.
      await request.saveCheckpoint({ ...base, stage: 'publishing' });
      postId = await client.createPost(creds.accessToken, {
        author: creds.organisationUrn,
        commentary: toLittleText(caption),
        content,
      });
    } catch (error) {
      const definite =
        error instanceof LinkedInError &&
        error.kind === 'api' &&
        classifyLinkedInError(error) !== 'transient';
      // A refusal LinkedIn gave in so many words means nothing was published.
      if (definite || !(error instanceof LinkedInError)) {
        return failureFor(error, request.account.id);
      }
      // The request may have gone through. Ask LinkedIn instead of guessing.
      logger.warn('LinkedIn publish result unclear, checking', { variantId: request.variantId });
      const verdict = await verify(creds, caption, media, Number(base['startedAt']));
      if (verdict.kind === 'published') return verdict;
      if (verdict.kind === 'not_published') {
        return {
          kind: 'retry',
          message: 'LinkedIn did not publish the post. It will be tried again.',
          // The media LinkedIn already holds can be used again.
          ...(media.length > 0 && video === null
            ? {
                keepCheckpoint: {
                  stage: 'images',
                  images: JSON.stringify(
                    images.map((image, index) => ({ assetId: image.id, urn: media[index] ?? '' })),
                  ),
                },
              }
            : {}),
        };
      }
      return {
        kind: 'uncertain',
        message:
          'Contact with LinkedIn was lost while publishing, and it could not be checked whether the post went out.',
      };
    }

    if (postId === undefined) {
      // LinkedIn said "created" without saying which post. It exists, so only find it, never retry.
      const verdict = await verify(creds, caption, media, Number(base['startedAt']));
      if (verdict.kind === 'published') return verdict;
      return {
        kind: 'uncertain',
        message:
          'LinkedIn accepted the post but did not say which one it is, and it could not be found on the page.',
      };
    }
    try {
      // If the app stops before the engine records the result, recovery can ask for this post.
      await request.saveCheckpoint({ ...base, stage: 'created', postId });
    } catch {
      logger.warn('Could not record the LinkedIn post ID', { variantId: request.variantId });
    }
    return { kind: 'published', externalPostId: postId, permalink: safePermalink(postId) };
  }

  async function recover(
    request: Omit<PublishRequest, 'saveCheckpoint'>,
  ): Promise<RecoveryOutcome> {
    const checkpoint: Checkpoint | null = request.checkpoint;
    const stage = checkpoint?.['stage'];
    // Nothing was recorded: nothing was public.
    if (checkpoint === null || stage === undefined) return { kind: 'not_published' };
    if (stage === 'images' || stage === 'video_parts' || stage === 'video_finalized') {
      // Media was being sent; nothing is public. Carry on from what LinkedIn already holds.
      return {
        kind: 'in_progress',
        message: 'Sending the media to LinkedIn was interrupted. It will carry on.',
        retryAfterMs: processingWait,
        mayPublish: false,
      };
    }
    if (stage !== 'publishing' && stage !== 'created') {
      return {
        kind: 'uncertain',
        message: 'The record of what was sent to LinkedIn is unreadable.',
      };
    }
    const found = await options.credentials(request.account.id);
    if (!isCredentials(found)) {
      return {
        kind: 'uncertain',
        message: 'LinkedIn could not be asked what happened, because the connection is not usable.',
      };
    }
    const verdict = await settleSent(found, request.caption, checkpoint);
    if (verdict.kind === 'unknown') {
      return { kind: 'uncertain', message: 'LinkedIn could not be asked what happened.' };
    }
    return verdict;
  }

  async function remove(reference: PostReference): Promise<RemoveOutcome> {
    const found = await options.credentials(reference.account.id);
    if (!isCredentials(found)) return found;
    try {
      const result = await client.deletePost(found.accessToken, reference.externalPostId);
      return result === 'deleted' ? { kind: 'removed' } : { kind: 'already_gone' };
    } catch (error) {
      if (!(error instanceof LinkedInError)) {
        return { kind: 'retry', message: 'An unexpected error stopped the delete on LinkedIn.' };
      }
      switch (classifyLinkedInError(error)) {
        case 'token':
          await report(reference.account.id, 'token');
          return {
            kind: 'not_connected',
            message: `LinkedIn no longer accepts the login, so nothing was deleted. ${RECONNECT_HINT}`,
          };
        case 'permission':
          // Which permission deleting needs is not named on the Posts API page (UNVERIFIED:
          // `w_organization_social` is assumed). The login is not marked: posting may still work.
          return {
            kind: 'permission_refused',
            message: `LinkedIn would not let the app delete this post (${error.message}). Delete it on the LinkedIn page, then mark it as deleted here.`,
          };
        case 'rate_limit':
        case 'transient':
          return {
            kind: 'retry',
            message: `LinkedIn could not delete the post just now. Details: ${error.message}`,
          };
        case 'rejected':
          return {
            kind: 'failed',
            message: `LinkedIn refused to delete the post: ${error.message}`,
          };
      }
    }
  }

  async function exists(reference: PostReference): Promise<ExistsOutcome> {
    const found = await options.credentials(reference.account.id);
    if (!isCredentials(found)) return { kind: 'unknown', message: found.message };
    try {
      const post = await client.getPost(found.accessToken, reference.externalPostId);
      return post === null ? { kind: 'gone' } : { kind: 'exists' };
    } catch (error) {
      return {
        kind: 'unknown',
        message: `LinkedIn could not be asked whether the post is there: ${error instanceof LinkedInError ? error.message : 'unknown error'}`,
      };
    }
  }

  return { platform: 'linkedin', publish, recover, remove, exists };
}
