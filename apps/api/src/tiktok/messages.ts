/**
 * What TikTok's errors and failure reasons mean, in words for the person using the app. The codes
 * are from the pages named in `client.ts`; the decisions (retry or not) follow TikTok's own
 * "resolution" column on those pages.
 */
import type { TiktokFailure } from './client.js';

export type Disposition =
  /** Definitely not posted, and trying again unchanged would fail the same way. */
  | 'rejected'
  /** Definitely not posted, and worth trying again. */
  | 'retry'
  /** The login does not work: the account has to be connected again. */
  | 'not_connected';

export interface Explained {
  readonly disposition: Disposition;
  readonly message: string;
}

/** An error code from a Content Posting API call (creator info, init). */
export function explainApiCode(code: string, tiktokMessage: string): Explained {
  switch (code) {
    case 'access_token_invalid':
      return {
        disposition: 'not_connected',
        message:
          'TikTok says the login for this account is not valid. Connect this account to TikTok again.',
      };
    case 'scope_not_authorized':
      return {
        disposition: 'not_connected',
        message:
          'TikTok says this app is not allowed to post for this account (the video.publish permission was not given). Connect the account again and allow posting.',
      };
    case 'rate_limit_exceeded':
      return {
        disposition: 'retry',
        message: 'TikTok says this app is sending requests too fast. It will try again shortly.',
      };
    case 'spam_risk_too_many_posts':
      return {
        disposition: 'rejected',
        message:
          'This TikTok account has reached the number of posts TikTok lets apps make in one day (about 15). Nothing was posted. Choose a time tomorrow, or post from the TikTok app.',
      };
    case 'reached_active_user_cap':
      return {
        disposition: 'rejected',
        message:
          'TikTok says this app has reached its daily limit of accounts it can post for. Nothing was posted. Try again tomorrow.',
      };
    case 'spam_risk_user_banned_from_posting':
      return {
        disposition: 'rejected',
        message:
          'TikTok has banned this account from posting. Nothing was posted, and trying again will not help.',
      };
    case 'unaudited_client_can_only_post_to_private_accounts':
      return {
        disposition: 'rejected',
        message:
          'TikTok has not yet audited this app, so it can post only to a private TikTok account, with the visibility "Only me". Nothing was posted. Make the TikTok account private (in TikTok: Settings and privacy, Privacy, Private account), or wait for the audit.',
      };
    case 'privacy_level_option_mismatch':
      return {
        disposition: 'rejected',
        message:
          'TikTok does not offer the chosen visibility for this account now. Nothing was posted. Open the post, choose who can view it again, and schedule it again.',
      };
    case 'url_ownership_unverified':
      return {
        disposition: 'rejected',
        message:
          'TikTok has not verified ownership of the address the video is fetched from. Nothing was posted. Verify the address in the TikTok developer portal (docs/setup/tiktok-app.md), or use the upload method.',
      };
    case 'invalid_param':
      return {
        disposition: 'rejected',
        message: `TikTok refused the post details. Nothing was posted. TikTok said: ${tiktokMessage}`,
      };
    default:
      return {
        disposition: 'rejected',
        message: `TikTok refused the post (${code}). Nothing was posted. TikTok said: ${tiktokMessage}`,
      };
  }
}

/** Anything TikTok answered, or did not answer, to a call made before the post exists. */
export function explainFailure(failure: TiktokFailure): Explained {
  if (failure.kind === 'unreachable') {
    return { disposition: 'retry', message: 'TikTok could not be reached.' };
  }
  if (failure.httpStatus >= 500 || failure.code === 'server_error') {
    return { disposition: 'retry', message: 'TikTok had a temporary problem.' };
  }
  return explainApiCode(failure.code, failure.message);
}

/** The `fail_reason` of a post status. https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status */
export function explainFailReason(reason: string): Explained {
  switch (reason) {
    case 'auth_removed':
      return {
        disposition: 'not_connected',
        message:
          'The TikTok account removed this app’s access while the video was being sent. Connect the account again.',
      };
    case 'duration_check_failed':
      return {
        disposition: 'rejected',
        message:
          'TikTok says the length of the video is not allowed for this account. Shorten the video (TikTok accounts can post 3, 5 or 10 minutes).',
      };
    case 'file_format_check_failed':
      return {
        disposition: 'rejected',
        message:
          'TikTok could not read the video. Export it again as an MP4 or MOV with H.264 video.',
      };
    case 'frame_rate_check_failed':
      return {
        disposition: 'rejected',
        message:
          'TikTok does not accept the frame rate of the video. It must be between 23 and 60 frames per second.',
      };
    case 'picture_size_check_failed':
      return {
        disposition: 'rejected',
        message:
          'TikTok does not accept the size of the video in pixels. Each side must be between 360 and 4096 pixels.',
      };
    case 'internal':
      return {
        disposition: 'retry',
        message: 'TikTok had a temporary problem while processing the video.',
      };
    case 'video_pull_failed':
    case 'photo_pull_failed':
      return {
        disposition: 'retry',
        message:
          'TikTok could not download the video from this site. Nothing was posted. It will try again.',
      };
    case 'publish_cancelled':
      return { disposition: 'rejected', message: 'The post was cancelled before TikTok finished.' };
    case 'spam_risk':
    case 'spam_risk_text':
      return {
        disposition: 'rejected',
        message:
          'TikTok flagged this post as risky and did not publish it. Trying again will not help. Change the caption or the video, or post it from the TikTok app.',
      };
    case 'spam_risk_too_many_posts':
      return explainApiCode('spam_risk_too_many_posts', '');
    case 'spam_risk_user_banned_from_posting':
      return explainApiCode('spam_risk_user_banned_from_posting', '');
    default:
      return {
        disposition: 'rejected',
        message: `TikTok did not publish the video (${reason}). Trying again unchanged is not expected to work.`,
      };
  }
}
