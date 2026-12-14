import { PLATFORM_RULES, isPlatformUrl } from '@sp/contracts';
import type { Logger } from '../logger.js';
import { LinkedInError, classifyLinkedInError } from '../linkedin/client.js';
import type { FetchLike, LinkedInClient, LinkedInPost } from '../linkedin/client.js';
import type {
  Checkpoint,
  PublishOutcome,
  PublishRequest,
  RecoveryOutcome,
  SocialProvider,
} from './provider.js';

/** What publishing needs for one account. Supplied by whatever wires this provider in. */
export interface LinkedInCredentials {
  /** `urn:li:organization:123`: a company page or a showcase page. */
  readonly organisationUrn: string;
  /** A member access token that holds `w_organization_social` and `r_organization_social`. */
  readonly accessToken: string;
  /** When the token stops working, if known. An expired token is not sent. */
  readonly expiresAt?: Date | undefined;
}

export interface LinkedInNotConnected {
  readonly kind: 'not_connected';
  readonly message: string;
}

export type LinkedInProblem = 'token' | 'permission';

export interface LinkedInProviderOptions {
  readonly client: LinkedInClient;
  /** Looks up the page and token for an account. Never log what it returns. */
  readonly credentials: (accountId: string) => Promise<LinkedInCredentials | LinkedInNotConnected>;
  /** Used only to download the image from the address the engine gives. */
  readonly fetch: FetchLike;
  readonly logger: Logger;
  /** Told when LinkedIn refuses the connection, so the wiring can mark the account. */
  readonly reportProblem?: (accountId: string, problem: LinkedInProblem) => void | Promise<void>;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Wait before the second look at the page's posts. */
  readonly lookAgainAfterMs?: number;
  /** Wait between checks that an uploaded image has been processed. */
  readonly imagePollMs?: number;
  readonly imagePollAttempts?: number;
  readonly maxImageBytes?: number;
}

/** How far before the attempt began a post may be dated and still count as this attempt's. */
const CLOCK_SLACK_MS = 2 * 60 * 1000;
const LINKEDIN_ORIGIN = 'https://www.linkedin.com';
/** Same ceiling as the other adapters. LinkedIn's own byte limit is UNVERIFIED. */
const DEFAULT_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 20_000;
const RECONNECT_HINT =
  'Connect LinkedIn again on the LinkedIn accounts page. The login must be by a super admin or content admin of the page, with the w_organization_social and r_organization_social permissions.';

type Failure = Extract<PublishOutcome, { kind: 'retry' | 'rejected' | 'not_connected' }>;

type Verdict =
  | { readonly kind: 'published'; readonly externalPostId: string; readonly permalink: string }
  | { readonly kind: 'not_published' }
  | { readonly kind: 'unknown' };

const isFailure = (value: unknown): value is Failure | LinkedInNotConnected =>
  typeof value === 'object' && value !== null && 'kind' in value;

/**
 * Characters LinkedIn's `little` text format reserves. Each is escaped with a backslash so the
 * caption is shown as typed. A `#` is left alone when a word follows, so hashtags still work, and
 * escaped otherwise. Whether LinkedIn accepts `#` followed by `_` or an escaped `_` inside a
 * hashtag is UNVERIFIED.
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

export function linkedInPermalink(postUrn: string): string {
  return `${LINKEDIN_ORIGIN}/feed/update/${postUrn}/`;
}

/** A permalink only if it passes the platform's address rule. */
function safePermalink(postUrn: string): string {
  const address = linkedInPermalink(postUrn);
  return isPlatformUrl('linkedin', address) ? address : `${LINKEDIN_ORIGIN}/feed/`;
}

/**
 * Publishes to a LinkedIn company page or showcase page through LinkedIn's Posts API.
 *
 * Steps:
 *   1. ask `credentials` for the page and token
 *   2. for an image, download it from the engine's address, register an upload, send the bytes,
 *      then wait until LinkedIn has processed it. The image address is recorded as a checkpoint
 *      straight after the bytes are accepted, so a retry reuses it. Nothing is public yet, so
 *      every failure up to here is safe to retry
 *   3. checkpoint "publishing", then make the one call that makes the post public:
 *      `POST /rest/posts`
 *   4. read the post's address from the `x-restli-id` header
 *
 * After step 3 starts, an unclear failure is settled by reading the page's recent posts and
 * matching on the image (or the text) and the time, never by sending again. LinkedIn has no
 * idempotency key for posts (UNVERIFIED: none is documented), so when the answer cannot be read,
 * the result is "uncertain".
 */
export function createLinkedInProvider(options: LinkedInProviderOptions): SocialProvider {
  const { client, logger } = options;
  const now = (): Date => options.now?.() ?? new Date();
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const lookAgainAfterMs = options.lookAgainAfterMs ?? 5000;
  const imagePollMs = options.imagePollMs ?? 1500;
  const imagePollAttempts = options.imagePollAttempts ?? 6;
  const maxImageBytes = options.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const captionMax = PLATFORM_RULES.linkedin.captionMaxLength;

  async function report(accountId: string, problem: LinkedInProblem): Promise<void> {
    try {
      await options.reportProblem?.(accountId, problem);
    } catch {
      logger.warn('Could not record a LinkedIn connection problem', { accountId });
    }
  }

  async function credentialsFor(accountId: string): Promise<LinkedInCredentials | Failure> {
    const found = await options.credentials(accountId);
    if (isFailure(found)) return found;
    if (!/^urn:li:organization:\d+$/.test(found.organisationUrn)) {
      return {
        kind: 'not_connected',
        message:
          'This account is not linked to a LinkedIn page. Link it on the LinkedIn accounts page.',
      };
    }
    if (found.expiresAt !== undefined && found.expiresAt.getTime() <= now().getTime()) {
      await report(accountId, 'token');
      return {
        kind: 'not_connected',
        message: `The LinkedIn connection has expired. ${RECONNECT_HINT}`,
      };
    }
    return found;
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
          message: `LinkedIn no longer accepts this connection: it has expired or been revoked. ${RECONNECT_HINT}`,
        };
      case 'permission':
        await report(accountId, 'permission');
        return {
          kind: 'not_connected',
          message: `LinkedIn has not given this app permission to post to the page (${error.message}). ${RECONNECT_HINT}`,
        };
      case 'rate_limit':
        return {
          kind: 'retry',
          message: `LinkedIn is limiting requests from this app. It will be tried again later. LinkedIn said: ${error.message}`,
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

  async function download(
    url: string,
  ): Promise<{ bytes: ArrayBuffer; contentType: string } | Failure> {
    let response: Response;
    let bytes: ArrayBuffer;
    try {
      response = await options.fetch(url, {
        signal: AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS),
      });
      if (!response.ok) {
        const temporary =
          response.status >= 500 || response.status === 429 || response.status === 408;
        return temporary
          ? {
              kind: 'retry',
              message: `The image could not be read from this app (status ${response.status}). It will be tried again.`,
            }
          : {
              kind: 'rejected',
              message: `The image could not be read from this app (status ${response.status}).`,
            };
      }
      bytes = await response.arrayBuffer();
    } catch {
      return {
        kind: 'retry',
        message: 'The image could not be read from this app. It will be tried again.',
      };
    }
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
    if (contentType !== 'image/jpeg' && contentType !== 'image/png') {
      return { kind: 'rejected', message: 'LinkedIn images must be JPEG or PNG.' };
    }
    if (bytes.byteLength === 0 || bytes.byteLength > maxImageBytes) {
      return {
        kind: 'rejected',
        message: `The image is empty or larger than ${Math.round(maxImageBytes / (1024 * 1024))} MB.`,
      };
    }
    return { bytes, contentType };
  }

  /** Registers, sends and waits for the image. Returns its URN. Nothing here is public. */
  async function prepareImage(
    request: PublishRequest,
    creds: LinkedInCredentials,
  ): Promise<string | Failure> {
    const image = request.image;
    if (image === null) return { kind: 'rejected', message: 'There is no image.' };
    const recorded = request.checkpoint?.['imageUrn'];
    let imageUrn = recorded;
    if (imageUrn === undefined) {
      const file = await download(image.url);
      if ('kind' in file) return file;
      try {
        const slot = await client.initializeImageUpload(creds.accessToken, creds.organisationUrn);
        await client.uploadImage(creds.accessToken, slot.uploadUrl, file.bytes, file.contentType);
        imageUrn = slot.imageUrn;
      } catch (error) {
        return failureFor(error, request.account.id);
      }
      // The bytes are with LinkedIn. A retry reuses this image instead of uploading again.
      await request.saveCheckpoint({ stage: 'image_uploaded', imageUrn });
    }
    for (let attempt = 0; attempt < imagePollAttempts; attempt += 1) {
      try {
        const status = await client.imageStatus(creds.accessToken, imageUrn);
        if (status === 'AVAILABLE') return imageUrn;
        if (status === 'PROCESSING_FAILED') {
          return { kind: 'rejected', message: 'LinkedIn could not process the image.' };
        }
      } catch (error) {
        return failureFor(error, request.account.id);
      }
      if (attempt < imagePollAttempts - 1) await sleep(imagePollMs);
    }
    return {
      kind: 'retry',
      message: 'LinkedIn is still processing the image. It will be tried again.',
    };
  }

  function matches(post: LinkedInPost, caption: string, imageUrn: string | null): boolean {
    if (imageUrn !== null) return post.imageUrn === imageUrn;
    return post.imageUrn === undefined && fromLittleText(post.commentary).trim() === caption.trim();
  }

  /** Looks through the page's recent posts for the one an unclear attempt may have made. */
  async function look(
    creds: LinkedInCredentials,
    caption: string,
    imageUrn: string | null,
    startedAtMs: number,
  ): Promise<Verdict> {
    let posts: LinkedInPost[];
    try {
      posts = await client.recentPosts(creds.accessToken, creds.organisationUrn, 20);
    } catch {
      return { kind: 'unknown' };
    }
    const found: Array<{ id: string; at: number }> = [];
    let otherSinceStart = 0;
    for (const post of posts) {
      if (post.createdAt === undefined || post.createdAt < startedAtMs - CLOCK_SLACK_MS) continue;
      // A post that failed or never left draft is not public, so it is not this attempt's result.
      if (post.lifecycleState === 'PUBLISH_FAILED' || post.lifecycleState === 'DRAFT') continue;
      if (matches(post, caption, imageUrn)) found.push({ id: post.id, at: post.createdAt });
      else otherSinceStart += 1;
    }
    if (found.length > 0) {
      const best = found.reduce((a, b) => (b.at > a.at ? b : a));
      return { kind: 'published', externalPostId: best.id, permalink: safePermalink(best.id) };
    }
    // Posts made since the attempt began that do not match could still be ours if LinkedIn
    // reads text or image references back differently from how they were sent (UNVERIFIED).
    return otherSinceStart === 0 ? { kind: 'not_published' } : { kind: 'unknown' };
  }

  /** Asks the page whether an attempt published, looking twice before saying it did not. */
  async function verify(
    creds: LinkedInCredentials,
    caption: string,
    imageUrn: string | null,
    startedAtMs: number,
  ): Promise<Verdict> {
    let verdict = await look(creds, caption, imageUrn, startedAtMs);
    if (verdict.kind === 'not_published') {
      // LinkedIn may still be finishing a request that got no answer, and its listing may lag.
      await sleep(lookAgainAfterMs);
      verdict = await look(creds, caption, imageUrn, startedAtMs);
    }
    return verdict;
  }

  /** A post LinkedIn lists as published, or queued to publish, counts as made. */
  async function knownPost(creds: LinkedInCredentials, postId: string): Promise<Verdict> {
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

  return {
    platform: 'linkedin',

    async publish(request: PublishRequest): Promise<PublishOutcome> {
      const creds = await credentialsFor(request.account.id);
      if (isFailure(creds)) return creds;
      const caption = request.caption;
      if (caption.trim() === '') {
        // `commentary` is a required field and the documentation lists blank values as an error.
        return { kind: 'rejected', message: 'LinkedIn posts need text.' };
      }
      if (caption.length > captionMax) {
        return {
          kind: 'rejected',
          message: `The caption is longer than the ${captionMax} characters LinkedIn allows.`,
        };
      }

      let imageUrn: string | null = null;
      if (request.image !== null) {
        const prepared = await prepareImage(request, creds);
        if (typeof prepared !== 'string') return prepared;
        imageUrn = prepared;
      }

      const startedAt = String(now().getTime());
      const base: Record<string, string> = {
        startedAt,
        kind: imageUrn === null ? 'text' : 'image',
        ...(imageUrn === null ? {} : { imageUrn }),
      };
      let postId: string | undefined;
      try {
        // After this checkpoint, the next call may make the post public.
        await request.saveCheckpoint({ ...base, stage: 'publishing' });
        postId = await client.createPost(creds.accessToken, {
          author: creds.organisationUrn,
          commentary: toLittleText(caption),
          imageUrn,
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
        const verdict = await verify(creds, caption, imageUrn, Number(startedAt));
        if (verdict.kind === 'published') return verdict;
        if (verdict.kind === 'not_published') {
          return {
            kind: 'retry',
            message: 'LinkedIn did not publish the post. It will be tried again.',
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
        const verdict = await verify(creds, caption, imageUrn, Number(startedAt));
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
    },

    async recover(request): Promise<RecoveryOutcome> {
      const checkpoint: Checkpoint | null = request.checkpoint;
      // Nothing was recorded, or only an uploaded image: nothing was public.
      if (checkpoint === null || checkpoint['stage'] === 'image_uploaded') {
        return { kind: 'not_published' };
      }
      const stage = checkpoint['stage'];
      const startedAt = Number(checkpoint['startedAt']);
      if ((stage !== 'publishing' && stage !== 'created') || !Number.isFinite(startedAt)) {
        return {
          kind: 'uncertain',
          message: 'The record of what was sent to LinkedIn is unreadable.',
        };
      }
      const creds = await credentialsFor(request.account.id);
      if (isFailure(creds)) {
        return {
          kind: 'uncertain',
          message:
            'LinkedIn could not be asked what happened, because the connection is not usable.',
        };
      }
      const postId = checkpoint['postId'];
      if (postId !== undefined) {
        const known = await knownPost(creds, postId);
        if (known.kind === 'published') return known;
      }
      const verdict = await verify(
        creds,
        request.caption,
        checkpoint['imageUrn'] ?? null,
        startedAt,
      );
      if (verdict.kind === 'unknown') {
        return { kind: 'uncertain', message: 'LinkedIn could not be asked what happened.' };
      }
      return verdict;
    },
  };
}
