/**
 * "Test this account": the app posts a clearly labelled test post to one connected account,
 * checks that it is there, deletes it and checks that it is gone. See docs/ARCHITECTURE.md.
 */
import { z } from 'zod';
import type { Platform } from './index.js';

/**
 * Every step a test can have, in order. A test has the steps of its platform (`accountTestStepsFor`):
 * Posting, On the platform, Deleting, Gone; for TikTok, which cannot delete or look up a post,
 * Posting, Processing, Published, Deleting, Gone, the last two marked `not_possible`.
 */
export const ACCOUNT_TEST_STEPS = [
  'posting',
  'processing',
  'published',
  'on_platform',
  'deleting',
  'gone',
] as const;
export type AccountTestStep = (typeof ACCOUNT_TEST_STEPS)[number];

const TIKTOK_TEST_STEPS: readonly AccountTestStep[] = [
  'posting',
  'processing',
  'published',
  'deleting',
  'gone',
];
const DEFAULT_TEST_STEPS: readonly AccountTestStep[] = [
  'posting',
  'on_platform',
  'deleting',
  'gone',
];

/** The steps a test of this platform has, in order. */
export function accountTestStepsFor(platform: Platform): readonly AccountTestStep[] {
  return platform === 'tiktok' ? TIKTOK_TEST_STEPS : DEFAULT_TEST_STEPS;
}

/** The words shown for each step. "On the platform" is shown with the platform's own name. */
export const ACCOUNT_TEST_STEP_LABELS: Readonly<Record<AccountTestStep, string>> = {
  posting: 'Posting',
  processing: 'Processing',
  published: 'Published',
  on_platform: 'On the platform',
  deleting: 'Deleting',
  gone: 'Gone',
};

export const ACCOUNT_TEST_STEP_STATUSES = [
  'pending',
  'running',
  'done',
  'failed',
  'skipped',
  /** The platform gives the app no way to do this step (TikTok cannot delete or look up a post). */
  'not_possible',
] as const;
export type AccountTestStepStatus = (typeof ACCOUNT_TEST_STEP_STATUSES)[number];

/** `queued` waits for the test before it to finish: tests never run at the same time. */
export const ACCOUNT_TEST_STATUSES = ['queued', 'running', 'passed', 'failed'] as const;
export type AccountTestStatus = (typeof ACCOUNT_TEST_STATUSES)[number];

/**
 * What the platform holds because of the test.
 *
 * - `not_posted`: nothing was posted.
 * - `live`: the test post is on the platform and was not deleted.
 * - `unknown`: it is not known whether the test post is on the platform.
 * - `deleted`: it was posted and is gone.
 * - `left_for_you`: a TikTok test passed, the video is on the account as "Only me", and the app
 *   cannot delete it. It is not an alarm: it stays as a reminder until the person says it is deleted.
 */
export const ACCOUNT_TEST_POST_STATES = [
  'not_posted',
  'live',
  'unknown',
  'deleted',
  'left_for_you',
] as const;
export type AccountTestPostState = (typeof ACCOUNT_TEST_POST_STATES)[number];

export const ACCOUNT_TEST_FAILURES = [
  'not_posted',
  'posting_unclear',
  'not_verified',
  'permission_refused',
  'delete_failed',
  'still_there',
  'not_confirmed',
] as const;
export type AccountTestFailure = (typeof ACCOUNT_TEST_FAILURES)[number];

export const DEFAULT_TEST_CAPTION =
  'Connection test from Social Publisher. This post will be deleted in a moment.';
/** The default caption of a TikTok test: the video is private, and it is deleted by hand. */
export const DEFAULT_TIKTOK_TEST_CAPTION =
  'Connection test from Social Publisher. This post is private and will be deleted.';
export const TEST_CAPTION_MAX = 300;

/** The only visibility a TikTok test ever uses. */
export const TIKTOK_TEST_PRIVACY = 'SELF_ONLY';

/** Said when TikTok does not offer "Only me" for the account: a test is never posted any other way. */
export const TIKTOK_TEST_NO_PRIVATE_MESSAGE =
  'TikTok does not offer "Only me" for this account now. A test video is only ever posted as "Only me", so nothing was posted.';

/** Said on a TikTok test that passed, until the person says they deleted the video. */
export function tiktokLeftForYouMessage(address: string | null): string {
  return `The test video was posted to TikTok as private (only this account can see it). The app cannot delete TikTok posts. Delete it in TikTok.${address === null ? '' : ` It is at ${address}.`}`;
}

/** Why the Deleting and Gone steps of a TikTok test are not possible. */
export const TIKTOK_TEST_NO_DELETE_MESSAGE = 'TikTok does not let apps delete posts.';
export const TIKTOK_TEST_NO_CHECK_MESSAGE = 'TikTok does not let apps look up a post.';

/** A YouTube test is uploaded as private, so nobody sees it, and deleted straight after. */
export const YOUTUBE_TEST_VISIBILITY = 'private';
export const YOUTUBE_TEST_TITLE = 'Connection test (private, deleted straight away)';

/** A test is a real post and counts toward platform limits, so tests are limited. */
export const ACCOUNT_TEST_HOURLY_LIMIT = 3;

/** Said when Instagram refuses to delete because the app lacks the permission. */
export const INSTAGRAM_DELETE_PERMISSION_MESSAGE =
  'Instagram has not given this app permission to delete posts. Add `instagram_manage_contents` to the Meta login configuration and reconnect.';

/** What the last attempt to delete an Instagram post learned. Reset when the login is made again. */
export const INSTAGRAM_DELETE_STATES = ['unknown', 'works', 'refused'] as const;
export type InstagramDeleteState = (typeof INSTAGRAM_DELETE_STATES)[number];

/**
 * Whether the app can delete a post on this account itself, as far as it knows.
 * `by_hand`: it was refused last time, so the person has to delete a test post.
 */
export const APP_DELETION_STATES = ['app', 'unknown', 'by_hand'] as const;
export type AppDeletion = (typeof APP_DELETION_STATES)[number];

export interface AccountTestStepDto {
  readonly step: AccountTestStep;
  readonly status: AccountTestStepStatus;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** How long the step took, or has taken so far. Null before it starts. */
  readonly durationMs: number | null;
  /** Why the step failed, in words. Null otherwise. */
  readonly message: string | null;
}

export interface AccountTestDto {
  readonly id: string;
  readonly socialAccountId: string;
  readonly workspaceId: string;
  readonly platform: Platform;
  readonly handle: string;
  /** Tests started together by "Test all connected accounts" share this. */
  readonly batchId: string | null;
  readonly status: AccountTestStatus;
  readonly caption: string;
  readonly steps: readonly AccountTestStepDto[];
  readonly postState: AccountTestPostState;
  /** The test post's address on the platform, once known. */
  readonly address: string | null;
  readonly failure: AccountTestFailure | null;
  /**
   * What happened, and what state the platform is in. Null while it has not failed, except on a
   * TikTok test that passed, where it is the reminder to delete the video.
   */
  readonly message: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly durationMs: number | null;
  /** The test post may still be on the platform and nobody has dealt with it. */
  readonly unresolved: boolean;
  /**
   * A TikTok test passed and its private video is still on the account until the person deletes
   * it and says so ("I have deleted it"). A reminder, not an alarm: it is not `unresolved`.
   */
  readonly leftForYou: boolean;
  /** "Try deleting again" is possible. */
  readonly canRetryDelete: boolean;
}

/** What an account row shows: when it was last tested and how it went. */
export interface AccountLastTestDto {
  readonly id: string;
  readonly status: AccountTestStatus;
  readonly finishedAt: string | null;
  readonly durationMs: number | null;
  readonly unresolved: boolean;
  readonly leftForYou: boolean;
  readonly message: string | null;
}

export interface AccountTestListDto {
  /** Newest first. Every active test, every unresolved one and the latest finished ones. */
  readonly tests: readonly AccountTestDto[];
}

export const startAccountTestsRequestSchema = z
  .object({
    accountIds: z.array(z.uuid()).min(1).max(50),
    /** Left out, the default caption is used. */
    caption: z
      .string()
      .trim()
      .min(1, 'Write a caption for the test post.')
      .max(TEST_CAPTION_MAX, `Keep the caption to ${TEST_CAPTION_MAX} characters or fewer.`)
      .optional(),
    /**
     * Accounts the person has agreed to delete the test post on by hand, because the app is
     * known to be refused. A test of such an account is refused unless it is listed here.
     */
    confirmManualDeletion: z.array(z.uuid()).max(50).optional(),
    /**
     * TikTok accounts the person ticked "By posting, you agree to TikTok's Music Usage
     * Confirmation" for. A TikTok test is refused unless the account is listed here.
     */
    tiktokConsent: z.array(z.uuid()).max(50).optional(),
  })
  .strict();
export type StartAccountTestsRequest = z.infer<typeof startAccountTestsRequestSchema>;

export interface StartAccountTestsResponse {
  readonly tests: readonly AccountTestDto[];
  /** Accounts that were not tested, with the reason. */
  readonly refused: ReadonlyArray<{ readonly accountId: string; readonly message: string }>;
}

export interface AccountTestResponse {
  readonly test: AccountTestDto;
}
