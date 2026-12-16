/**
 * What Postiz's errors mean, in words for the person using the app. The statuses are those on
 * https://docs.postiz.com/public-api ("Errors"): 400 a malformed request, 401 an unknown API key,
 * 403 a resource of another organisation, 404 nothing matched, 413 a body over 50 MB, 429 more
 * than the hourly limit on creating posts, 5xx a server error worth trying again.
 */
import type { PostizFailure } from './client.js';

export type Disposition =
  /** Definitely not posted, and trying again unchanged would fail the same way. */
  | 'rejected'
  /** Definitely not posted, and worth trying again. */
  | 'retry'
  /** Postiz cannot be used for this account until something is set up again. */
  | 'not_connected';

export interface Explained {
  readonly disposition: Disposition;
  readonly message: string;
  /** How long Postiz asked to wait, for a 429. */
  readonly retryAfterMs?: number | undefined;
}

/** What the call was doing, for the message. */
export type PostizStep = 'channels' | 'upload' | 'post' | 'status';

const STEP_WORDS: Readonly<Record<PostizStep, string>> = {
  channels: 'list the channels',
  upload: 'take the video',
  post: 'create the post',
  status: 'say how the post is getting on',
};

/** Postiz's own words, with "Postiz said:" in front, or nothing. */
const said = (message: string): string =>
  message === '' || /^HTTP \d+$/.test(message) ? '' : ` Postiz said: ${message}`;

/** Any failure of a call to Postiz, before or after the post exists. */
export function explainPostizFailure(failure: PostizFailure, step: PostizStep): Explained {
  const what = STEP_WORDS[step];
  if (failure.kind === 'unreachable') {
    return { disposition: 'retry', message: `Postiz could not be reached to ${what}.` };
  }
  if (failure.kind === 'unexpected') {
    return {
      disposition: 'retry',
      message: `Postiz sent an answer this app does not understand when asked to ${what}.`,
    };
  }
  const status = failure.httpStatus;
  if (status === 401) {
    return {
      disposition: 'not_connected',
      message:
        'Postiz refused the API key. Check the GitHub secret POSTIZ_API_KEY against the key in Postiz (Settings, Public API) and deploy again. See docs/setup/postiz.md.',
    };
  }
  if (status === 403 || status === 404) {
    return {
      disposition: 'not_connected',
      message: `Postiz does not have the TikTok channel this account is linked to, or the API key cannot use it (HTTP ${status}). Open the account in the app and link it to its Postiz channel again.${said(failure.message)}`,
    };
  }
  if (status === 413) {
    return {
      disposition: 'rejected',
      message: `Postiz refused the video because it is too large. Nothing was posted. Export a smaller video.${said(failure.message)}`,
    };
  }
  if (status === 429) {
    return {
      disposition: 'retry',
      message:
        'Postiz says the app has created too many posts this hour (Postiz allows 100 an hour). It will try again later.',
      retryAfterMs: failure.retryAfterMs ?? 15 * 60_000,
    };
  }
  if (status >= 500) {
    return {
      disposition: 'retry',
      message: `Postiz had a temporary problem when asked to ${what}.${said(failure.message)}`,
    };
  }
  return {
    disposition: 'rejected',
    message: `Postiz refused to ${what} (HTTP ${status}). Nothing was posted.${said(failure.message)}`,
  };
}

/** A post Postiz marked as failed. `error` is what TikTok told Postiz, when Postiz kept it. */
export function explainPostizError(error: string | null): string {
  return error === null
    ? 'Postiz could not publish the video to TikTok and gave no reason. Open the post in Postiz to see why, then try again.'
    : `Postiz could not publish the video to TikTok. Postiz said: ${error}`;
}
