/**
 * YouTube: the settings a video carries, what the connection looks like, and the rules YouTube's
 * API puts on an upload.
 *
 * Sources (read 2026-12-15, see docs/DECISIONS.md and docs/setup/youtube-app.md). Anything the
 * pages did not say is marked UNVERIFIED:
 * - videos resource (title 100 characters, description 5,000, tags 500 characters in all,
 *   `privacyStatus`, `selfDeclaredMadeForKids`, `uploadStatus`, `rejectionReason`):
 *   https://developers.google.com/youtube/v3/docs/videos
 * - videos.insert (scopes, `notifySubscribers`): https://developers.google.com/youtube/v3/docs/videos/insert
 * - unaudited projects no longer locked to private (2 November 2026), upload quota bucket (1 June
 *   2026): https://developers.google.com/youtube/v3/revision_history
 * - Shorts (up to 3 minutes): https://support.google.com/youtube/answer/10059070
 * - OAuth refresh tokens, Internal audience:
 *   https://developers.google.com/identity/protocols/oauth2#expiration and
 *   https://support.google.com/cloud/answer/15549945
 */
import { z } from 'zod';
import { formatVideoDuration } from './video.js';

// ---------- Visibility ----------

export const YOUTUBE_VISIBILITIES = ['public', 'unlisted', 'private'] as const;
export type YoutubeVisibility = (typeof YOUTUBE_VISIBILITIES)[number];

export const YOUTUBE_VISIBILITY_LABELS: Readonly<Record<YoutubeVisibility, string>> = {
  public: 'Public: anyone can find and watch it',
  unlisted: 'Unlisted: anyone with the link can watch it',
  private: 'Private: only this channel can watch it',
};

/** The short word for a visibility, as used in sentences. */
export const YOUTUBE_VISIBILITY_WORDS: Readonly<Record<YoutubeVisibility, string>> = {
  public: 'public',
  unlisted: 'unlisted',
  private: 'private',
};

export function isYoutubeVisibility(value: string): value is YoutubeVisibility {
  return (YOUTUBE_VISIBILITIES as readonly string[]).includes(value);
}

// ---------- Category ----------

/**
 * Video categories offered in the composer. The IDs are YouTube's `videoCategories` IDs.
 * UNVERIFIED: which IDs are assignable can differ by region; the list was not read from
 * `videoCategories.list` for the channel's region. A category YouTube refuses is reported as it is.
 */
export const YOUTUBE_CATEGORIES = [
  { id: '22', label: 'People & Blogs' },
  { id: '20', label: 'Gaming' },
  { id: '24', label: 'Entertainment' },
  { id: '27', label: 'Education' },
  { id: '28', label: 'Science & Technology' },
  { id: '26', label: 'Howto & Style' },
  { id: '10', label: 'Music' },
  { id: '23', label: 'Comedy' },
  { id: '1', label: 'Film & Animation' },
  { id: '25', label: 'News & Politics' },
  { id: '19', label: 'Travel & Events' },
  { id: '17', label: 'Sports' },
  { id: '15', label: 'Pets & Animals' },
  { id: '29', label: 'Nonprofits & Activism' },
] as const;

export const YOUTUBE_DEFAULT_CATEGORY_ID = '22';
const YOUTUBE_CATEGORY_IDS: readonly string[] = YOUTUBE_CATEGORIES.map((category) => category.id);

export function youtubeCategoryLabel(id: string): string {
  return YOUTUBE_CATEGORIES.find((category) => category.id === id)?.label ?? `Category ${id}`;
}

// ---------- Limits ----------

export const YOUTUBE_TITLE_MAX = 100;
export const YOUTUBE_DESCRIPTION_MAX = 5000;
export const YOUTUBE_TAGS_MAX_CHARS = 500;
export const YOUTUBE_TAG_MAX_CHARS = 100;
export const YOUTUBE_TAGS_MAX_COUNT = 30;

/**
 * A Short is up to 3 minutes long (https://support.google.com/youtube/answer/10059070). The page
 * gives no aspect ratio beyond "vertical"; this app treats a vertical or square video as the
 * kind YouTube makes a Short (UNVERIFIED: the exact rule is YouTube's and may change).
 */
export const YOUTUBE_SHORT_MAX_DURATION_MS = 3 * 60 * 1000;

export type YoutubeFormat = 'short' | 'video';

export function youtubeFormatOf(video: {
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
}): YoutubeFormat {
  return video.height >= video.width && video.durationMs <= YOUTUBE_SHORT_MAX_DURATION_MS
    ? 'short'
    : 'video';
}

/** The sentence under a YouTube video in the composer: will YouTube treat it as a Short? */
export function youtubeFormatNote(video: {
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
}): string {
  if (youtubeFormatOf(video) === 'short') {
    return 'YouTube will most likely treat this as a Short: it is vertical or square and no longer than 3 minutes. No #Shorts tag is needed.';
  }
  if (video.height < video.width) {
    return 'YouTube will treat this as a normal video, because it is wider than it is tall. A Short must be vertical or square.';
  }
  return `YouTube will treat this as a normal video, because it is ${formatVideoDuration(video.durationMs)} long. A Short is at most 3 minutes.`;
}

// ---------- Settings carried by one video ----------

/** The title with characters YouTube does not allow in it (`<` and `>`) tested for. */
const hasForbiddenCharacter = (text: string): boolean => /[<>]/.test(text);

export const youtubePostSettingsSchema = z.object({
  /** Shown as the video's title: 1 to 100 characters, no `<` or `>`. */
  title: z
    .string()
    .trim()
    .min(1, { error: 'Give the YouTube video a title.' })
    .max(YOUTUBE_TITLE_MAX, { error: 'The YouTube title can be at most 100 characters.' })
    .refine((text) => !hasForbiddenCharacter(text), {
      error: 'The YouTube title cannot contain < or >.',
    }),
  visibility: z.enum(YOUTUBE_VISIBILITIES),
  /**
   * Whether the video is made for kids. No default: the person answers it (UNVERIFIED whether
   * YouTube's policy lets an app answer for them; the safe reading is that it does not).
   */
  madeForKids: z.boolean(),
  categoryId: z
    .string()
    .refine((id) => YOUTUBE_CATEGORY_IDS.includes(id), { error: 'Choose a YouTube category.' }),
  tags: z.array(z.string().trim().min(1).max(YOUTUBE_TAG_MAX_CHARS)).max(YOUTUBE_TAGS_MAX_COUNT),
  /** `notifySubscribers` of videos.insert. Only meaningful for a public video. */
  notifySubscribers: z.boolean(),
});
export type YoutubePostSettings = z.infer<typeof youtubePostSettingsSchema>;

/** What the composer holds while the person is still choosing: made for kids not answered is `null`. */
export interface YoutubeDraftSettings {
  /** Empty means "use the default title". */
  readonly title: string;
  readonly visibility: YoutubeVisibility;
  readonly madeForKids: boolean | null;
  readonly categoryId: string;
  /** Tags as typed, separated by commas. */
  readonly tagsText: string;
  readonly notifySubscribers: boolean;
}

export const EMPTY_YOUTUBE_DRAFT: YoutubeDraftSettings = {
  title: '',
  visibility: 'public',
  madeForKids: null,
  categoryId: YOUTUBE_DEFAULT_CATEGORY_ID,
  tagsText: '',
  notifySubscribers: true,
};

/** Splits "one, two, three" into tags: trimmed, empty ones dropped, repeats dropped. */
export function parseYoutubeTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of text.split(',')) {
    const tag = part.trim();
    if (tag === '' || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return tags;
}

/**
 * The default title: the post's own internal title, else the first line of the caption, cut to
 * 100 characters. `<` and `>` are taken out because YouTube refuses them.
 */
export function defaultYoutubeTitle(postTitle: string, caption: string): string {
  const firstLine = caption.split('\n').find((line) => line.trim() !== '') ?? '';
  const source = postTitle.trim() !== '' ? postTitle : firstLine;
  const clean = source.replace(/[<>]/g, '').trim();
  return clean.length <= YOUTUBE_TITLE_MAX
    ? clean
    : `${clean.slice(0, YOUTUBE_TITLE_MAX - 1).trimEnd()}…`;
}

/** The saved settings of a variant, as a draft the form can edit. */
export function youtubeDraftFromSettings(
  settings: YoutubePostSettings | null,
): YoutubeDraftSettings {
  if (settings === null) return EMPTY_YOUTUBE_DRAFT;
  return {
    title: settings.title,
    visibility: settings.visibility,
    madeForKids: settings.madeForKids,
    categoryId: settings.categoryId,
    tagsText: settings.tags.join(', '),
    notifySubscribers: settings.notifySubscribers,
  };
}

/**
 * The draft as saved settings, or null while "made for kids" is not answered or no title can be
 * made. An empty title takes `fallbackTitle` (see `defaultYoutubeTitle`).
 */
export function youtubeSettingsFromDraft(
  draft: YoutubeDraftSettings,
  fallbackTitle: string,
): YoutubePostSettings | null {
  if (draft.madeForKids === null) return null;
  const title = draft.title.trim() === '' ? fallbackTitle.trim() : draft.title.trim();
  if (title === '') return null;
  return {
    title,
    visibility: draft.visibility,
    madeForKids: draft.madeForKids,
    categoryId: draft.categoryId,
    tags: parseYoutubeTags(draft.tagsText),
    notifySubscribers: draft.notifySubscribers,
  };
}

// ---------- What stops a video being scheduled ----------

/** Said when a YouTube account's variant is scheduled with no settings. */
export const YOUTUBE_SETTINGS_MISSING_MESSAGE =
  'Answer whether this YouTube video is made for kids before scheduling it. Open the YouTube section of the post.';

/** Why a tag list cannot be sent, or null when it can. YouTube counts quote marks round tags with spaces. */
export function youtubeTagsProblem(tags: readonly string[]): string | null {
  let total = 0;
  for (const tag of tags) {
    if (hasForbiddenCharacter(tag)) return 'YouTube tags cannot contain < or >.';
    total += tag.length + (tag.includes(' ') ? 2 : 0);
  }
  total += Math.max(tags.length - 1, 0);
  return total > YOUTUBE_TAGS_MAX_CHARS
    ? `The tags add up to ${total} characters. YouTube allows ${YOUTUBE_TAGS_MAX_CHARS} in all.`
    : null;
}

/**
 * Why these settings and this caption cannot be sent to YouTube, in plain words. Empty when they
 * can. The caption is sent as the description.
 */
export function youtubeSettingsProblems(settings: YoutubePostSettings, caption: string): string[] {
  const problems: string[] = [];
  if (settings.title.length > YOUTUBE_TITLE_MAX) {
    problems.push('The YouTube title can be at most 100 characters.');
  }
  if (hasForbiddenCharacter(settings.title))
    problems.push('The YouTube title cannot contain < or >.');
  if (caption.length > YOUTUBE_DESCRIPTION_MAX) {
    problems.push(
      `The caption is ${caption.length} characters long. YouTube allows ${YOUTUBE_DESCRIPTION_MAX} in a description.`,
    );
  }
  if (hasForbiddenCharacter(caption)) {
    problems.push('YouTube does not allow < or > in a description. Remove them from the caption.');
  }
  const tags = youtubeTagsProblem(settings.tags);
  if (tags !== null) problems.push(tags);
  return problems;
}

/** Everything that stops a video being scheduled to a YouTube account the app posts to. */
export function youtubeScheduleProblems(options: {
  readonly settings: YoutubePostSettings | null;
  readonly caption: string;
}): string[] {
  if (options.settings === null) return [YOUTUBE_SETTINGS_MISSING_MESSAGE];
  return youtubeSettingsProblems(options.settings, options.caption);
}

// ---------- The connection ----------

/**
 * How a Google login ended. The server redirects to the accounts page with one of these as
 * `?youtube=`, so only a fixed message is ever shown and nothing from Google reaches the address.
 */
export const YOUTUBE_RESULTS = [
  'connected',
  'denied',
  'state_invalid',
  'not_configured',
  'exchange_failed',
  'scope_missing',
  'already_used',
  'no_channel',
  'several_channels',
  'no_refresh_token',
] as const;
export type YoutubeResult = (typeof YOUTUBE_RESULTS)[number];

export function isYoutubeResult(value: string | null | undefined): value is YoutubeResult {
  return (
    value !== null && value !== undefined && (YOUTUBE_RESULTS as readonly string[]).includes(value)
  );
}

/**
 * The scope the app cannot work without. `youtube.upload` cannot delete a video, and the app deletes test
 * videos and deleted posts; `youtube.force-ssl` ("See, edit, and permanently delete your YouTube
 * videos, ratings, comments and captions") covers upload, read, delete and the channel name, and
 * is narrower than `youtube` ("Manage your YouTube account"). Scope list:
 * https://developers.google.com/identity/protocols/oauth2/scopes (accepted scopes per method:
 * videos.insert, videos.delete, videos.list, thumbnails.set, channels.list on their reference pages).
 */
export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
/**
 * What reading results needs. The page says that `reports.query` "now require[s] access to" the
 * second, and lists the first; it does not say that either is enough, so both are asked for:
 * https://developers.google.com/youtube/analytics/reference/reports/query (read 29 December 2026).
 * Both only read. A login without them can still post.
 */
export const YOUTUBE_RESULTS_SCOPES = [
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/youtube.readonly',
] as const;
export const YOUTUBE_SCOPES = [YOUTUBE_SCOPE, ...YOUTUBE_RESULTS_SCOPES] as const;

/** Whether a login's scopes, space separated as Google sends them, let the app read results. */
export function canReadYoutubeResults(scopes: string): boolean {
  const granted = scopes.split(' ');
  return YOUTUBE_RESULTS_SCOPES.every((scope) => granted.includes(scope));
}

/** Where one YouTube account's connection stands. */
export interface YoutubeAccountDto {
  /** `needs_attention` means the account has to be connected again: see `message`. */
  readonly state: 'connected' | 'needs_attention';
  /** The channel's name as YouTube gave it. */
  readonly channelTitle: string | null;
  /** The channel's @handle without the @, when it has one. */
  readonly channelHandle: string | null;
  /** The channel's ID (starts with UC). Public: it is in the channel's address. */
  readonly channelId: string;
  /** Why the account needs to be connected again, in words. Null while it is connected. */
  readonly message: string | null;
}

/** What the server can say about YouTube before any account is asked. */
export interface YoutubeStatusDto {
  /** False when the client ID or secret is not set: YouTube cannot be connected. */
  readonly configured: boolean;
  /** True when MOCK_PUBLISHING is on: a stand-in YouTube is used and nothing is sent to Google. */
  readonly mock: boolean;
}

export const YOUTUBE_RECONNECT_MESSAGE =
  'Google no longer accepts this connection. Connect this account to YouTube again to post to it.';

export const YOUTUBE_NOT_CONFIGURED_MESSAGE =
  'The YouTube client ID or client secret is not set on the server (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET), so YouTube cannot be connected. YouTube posts stay by hand. See docs/setup/youtube-app.md.';

export const YOUTUBE_BY_HAND_MESSAGE =
  'This YouTube account is not connected, so its posts are made by hand. Connect it to have the app upload videos to it.';

/** The app uploads only videos to YouTube. */
export const YOUTUBE_VIDEO_ONLY_MESSAGE =
  'The app uploads only videos to YouTube. Photo and text posts are posted by hand.';

/**
 * Where the API Compliance Audit (and a quota extension) is requested. Linked from the YouTube API
 * Services Developer Policies: https://developers.google.com/youtube/terms/developer-policies
 */
export const YOUTUBE_AUDIT_FORM_URL = 'https://support.google.com/youtube/contact/yt_api_form';

/**
 * The daily quota resets at midnight Pacific time
 * (https://developers.google.com/youtube/v3/determine_quota_cost). That is about 08:00 in the UK;
 * the wait itself is computed from Pacific time, not from this text.
 */
export const YOUTUBE_QUOTA_RESET_TEXT = 'midnight Pacific time (about 08:00 in the UK)';

/**
 * What a published YouTube video's note says when YouTube reports it private although it was set
 * to public or unlisted. The app never claims the visibility it asked for: it reads it back.
 *
 * Until 2 November 2026 YouTube locked every video uploaded through an unaudited API project
 * created after 28 July 2020 as private. That lock was lifted on 2 November 2026
 * (https://developers.google.com/youtube/v3/revision_history), and the videos resource now says
 * "Videos uploaded from unverified API projects are not restricted to private viewing mode". The
 * same entry says "Certain uploads might default to private based on creator account settings".
 * So the sentence names what YouTube reported, not a cause the app cannot know.
 */
export function youtubeForcedPrivateMessage(requested: YoutubeVisibility): string {
  return `YouTube reports this video as private, although the app asked for ${YOUTUBE_VISIBILITY_WORDS[requested]}. YouTube did not say why. It can be the channel's own upload defaults or a restriction on the channel or on this app's Google project. Check the video in YouTube Studio and change it to ${YOUTUBE_VISIBILITY_WORDS[requested]} there if that is allowed. If YouTube emailed the channel about a locked video, the project needs YouTube's API Compliance Audit: ${YOUTUBE_AUDIT_FORM_URL}`;
}

/** What a published YouTube video's note says when the read-back matches what was asked. */
export function youtubeReadBackMessage(actual: string): string {
  return `YouTube reports this video as ${actual}.`;
}
