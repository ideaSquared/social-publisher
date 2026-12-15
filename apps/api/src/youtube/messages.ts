/**
 * What Google's and YouTube's errors mean, in words for the person using the app. The codes are
 * from https://developers.google.com/youtube/v3/docs/errors (`quotaExceeded`, `forbidden`,
 * `youtubeSignupRequired`, `authError`, `rateLimitExceeded`) and the OAuth error `invalid_grant`
 * (https://developers.google.com/identity/protocols/oauth2#expiration). `uploadLimitExceeded` and
 * the `invalid*` reasons are UNVERIFIED: they are named from memory, not read on a Google page,
 * and an unknown code is reported with Google's own text instead.
 */
import { YOUTUBE_QUOTA_RESET_TEXT, YOUTUBE_RECONNECT_MESSAGE } from '@sp/contracts';
import type { YoutubeFailure } from './client.js';
import { msUntilQuotaReset } from './quota.js';

export type Disposition =
  /** Definitely not done, and trying again unchanged would fail the same way. */
  | 'rejected'
  /** Definitely not done, and worth trying again. */
  | 'retry'
  /** The login does not work: the account has to be connected again. */
  | 'not_connected';

export interface Explained {
  readonly disposition: Disposition;
  readonly message: string;
  /** The least time to wait before trying again, when it is known. */
  readonly retryAfterMs?: number | undefined;
}

export const QUOTA_MESSAGE = `YouTube says this app has used up its daily allowance (the quota). It resets at ${YOUTUBE_QUOTA_RESET_TEXT}. Nothing was lost: the app will try again after the reset.`;

/** True when this failure means the access token was refused (an expired or revoked token). */
export function isAuthFailure(failure: YoutubeFailure): boolean {
  return (
    failure.kind === 'api' && failure.httpStatus === 401 && failure.code !== 'youtubeSignupRequired'
  );
}

/**
 * True when Google will not accept the refresh token any more: the OAuth error `invalid_grant`
 * (revoked, expired, or a Testing-mode grant past its 7 days). Only that code means the person must
 * connect again; anything else (a network error, a 5xx, an answer the app cannot read) is
 * temporary, and a wrong client ID or secret is a server setting (`isClientRefused`).
 * https://developers.google.com/identity/protocols/oauth2#expiration
 */
export function isGrantGone(failure: YoutubeFailure): boolean {
  return failure.kind === 'api' && failure.code === 'invalid_grant';
}

/** True when Google refused the app itself (wrong client ID or secret), not the person's login. */
export function isClientRefused(failure: YoutubeFailure): boolean {
  return (
    failure.kind === 'api' &&
    (failure.code === 'invalid_client' || failure.code === 'unauthorized_client')
  );
}

export const YOUTUBE_CLIENT_REFUSED_MESSAGE =
  'Google refused the app’s own YouTube client ID or secret (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET). Check them on the server; the account’s login has not been changed. See docs/setup/youtube-app.md.';

export function explainFailure(failure: YoutubeFailure, now: Date = new Date()): Explained {
  if (failure.kind === 'unreachable') {
    return { disposition: 'retry', message: 'YouTube could not be reached. It will try again.' };
  }
  switch (failure.code) {
    case 'quotaExceeded':
    case 'dailyLimitExceeded':
      return {
        disposition: 'retry',
        message: QUOTA_MESSAGE,
        retryAfterMs: msUntilQuotaReset(now),
      };
    case 'rateLimitExceeded':
    case 'userRateLimitExceeded':
      return {
        disposition: 'retry',
        message: 'YouTube says this app is sending requests too fast. It will try again shortly.',
      };
    case 'youtubeSignupRequired':
      return {
        disposition: 'not_connected',
        message:
          'This Google account has no YouTube channel, so nothing can be uploaded. Create the channel on YouTube, then connect this account again.',
      };
    case 'uploadLimitExceeded':
      return {
        disposition: 'rejected',
        message:
          'YouTube says this channel has reached its limit of uploads for now. Nothing was uploaded. Try again later.',
      };
    case 'invalid_grant':
      return { disposition: 'not_connected', message: YOUTUBE_RECONNECT_MESSAGE };
    case 'invalidTitle':
    case 'invalidDescription':
    case 'invalidTags':
    case 'invalidCategoryId':
    case 'invalidVideoMetadata':
      return {
        disposition: 'rejected',
        message: `YouTube would not accept the title, description, tags or category (${failure.code}). Nothing was uploaded. ${failure.message}`,
      };
    case 'forbidden':
      return {
        disposition: 'rejected',
        message: `YouTube refused this request for this channel (forbidden). ${failure.message}`,
      };
    default:
      break;
  }
  if (isAuthFailure(failure)) {
    return {
      disposition: 'not_connected',
      message:
        'Google says the login for this account is not valid. Connect this account to YouTube again.',
    };
  }
  if (failure.httpStatus >= 500 || failure.httpStatus === 429) {
    return { disposition: 'retry', message: 'YouTube had a temporary problem. It will try again.' };
  }
  return {
    disposition: 'rejected',
    message: `YouTube refused the request (${failure.code}). ${failure.message}`,
  };
}

/** What a video's `rejectionReason` means (https://developers.google.com/youtube/v3/docs/videos). */
export function explainRejection(reason: string | null): string {
  const names: Readonly<Record<string, string>> = {
    copyright: 'it matches copyrighted material',
    inappropriate: 'it was judged inappropriate',
    duplicate: 'it duplicates a video already uploaded',
    termsOfUse: 'it breaks the terms of use',
    uploaderAccountSuspended: 'the channel is suspended',
    length: 'it is too long',
    claim: 'it was claimed by a rights holder',
    uploaderAccountClosed: 'the channel is closed',
    trademark: 'it was refused over a trademark',
    legal: 'it was refused for legal reasons',
  };
  const text = reason === null ? undefined : names[reason];
  return `YouTube rejected the video${reason === null ? '' : ` (${reason})`}${text === undefined ? '' : `: ${text}`}.`;
}

/** What a video's `failureReason` means. */
export function explainUploadFailure(reason: string | null): string {
  const names: Readonly<Record<string, string>> = {
    conversion: 'YouTube could not convert the video',
    invalidFile: 'YouTube says the file is not a valid video',
    emptyFile: 'YouTube says the file is empty',
    tooSmall: 'YouTube says the file is too small',
    codec: 'YouTube does not support the video’s codec',
    uploadAborted: 'the upload was aborted',
  };
  const text = reason === null ? undefined : names[reason];
  return `${text ?? 'YouTube could not process the video'}${reason === null ? '' : ` (${reason})`}.`;
}
