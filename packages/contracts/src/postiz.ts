/**
 * Postiz: a hosted scheduling service with a TikTok app that TikTok has audited. A TikTok account
 * in this app can be linked to a TikTok channel in Postiz; the app then publishes that account's
 * videos through Postiz's public API instead of its own TikTok app. Everything here is inert until
 * the Worker secret `POSTIZ_API_KEY` is set. See docs/setup/postiz.md.
 *
 * Source (read 2026-12-16): https://docs.postiz.com/public-api and its pages on integrations,
 * uploads, posts and TikTok settings (https://docs.postiz.com/public-api/providers/tiktok).
 */
import { z } from 'zod';

/** The longest Postiz integration ID this app accepts. Postiz uses CUIDs, about 25 characters. */
export const POSTIZ_ID_MAX_LENGTH = 200;

/** A TikTok channel connected in Postiz. Postiz calls a channel an "integration". */
export interface PostizChannelDto {
  /** Postiz's ID for the channel. */
  readonly id: string;
  /** The channel's display name in Postiz. */
  readonly name: string;
  /** The TikTok handle, when Postiz gave one. */
  readonly profile: string | null;
  /** The channel's picture, when Postiz gave one. */
  readonly picture: string | null;
  /** True when the channel is switched off in Postiz. Posts to it would fail. */
  readonly disabled: boolean;
}

/** Whether Postiz can be used at all. */
export interface PostizStatusDto {
  /** True when the server has a Postiz API key. */
  readonly configured: boolean;
  /** True when the stand-in Postiz is used (MOCK_PUBLISHING). */
  readonly mock: boolean;
}

export interface PostizChannelsResponse {
  readonly channels: readonly PostizChannelDto[];
}

/** The Postiz channel a TikTok account posts through. */
export interface PostizAccountDto {
  readonly integrationId: string;
  /** The channel's name in Postiz when it was linked. */
  readonly channelName: string;
}

export const linkPostizRequestSchema = z.object({
  integrationId: z.string().trim().min(1).max(POSTIZ_ID_MAX_LENGTH),
});
export type LinkPostizRequest = z.infer<typeof linkPostizRequestSchema>;

/** The answer to "Send to TikTok" on the Trends page. */
export interface SendToTiktokInboxResponse {
  /** When the video was handed to Postiz. */
  readonly sentAt: string;
}

export const POSTIZ_NOT_CONFIGURED_MESSAGE =
  'Postiz is not set up on the server: the Worker secret POSTIZ_API_KEY is not set. See docs/setup/postiz.md.';

/** TikTok deletes a draft in the inbox that is not posted within this many hours. */
export const TIKTOK_INBOX_HOURS = 24;
/** TikTok keeps at most this many drafts waiting in one account's inbox in 24 hours. */
export const TIKTOK_INBOX_DAILY_LIMIT = 5;

/** What an account linked to Postiz says on its panel. */
export const POSTIZ_LINK_EXPLANATION =
  'When this account is linked to a TikTok channel in Postiz, the app publishes its videos through Postiz. Postiz has a TikTok app that TikTok has approved, so the videos are public. Photo and text posts are still posted by hand.';

/** Why an account that posts through Postiz has no "Test this account". */
export const POSTIZ_NO_TEST_MESSAGE =
  'Accounts that post through Postiz cannot be tested from here: a test video would be public, and TikTok does not let apps delete posts. To check the account, post one test video as docs/setup/postiz.md describes.';
