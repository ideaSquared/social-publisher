/**
 * Drafts: what the generator writes before a post exists. A draft holds the generator's content
 * script for one post; the app builds a post from it, and the owner approves that post.
 *
 * This file holds the draft states, the request schemas of the import API and the owner API, the
 * shapes both APIs return, and `validateDraftContent`, which checks the content script by format.
 * The check is a pure function, so the web edit form can run the same rules.
 *
 * Nothing here uses a value from `index.ts` while the module loads (the two files import each
 * other); values from other files are used only inside functions or from files that do not
 * import `index.ts` for a value.
 */
import { z } from 'zod';
import type { ApprovalState, Platform, PostFormat } from './index.js';
import type { ImportContextSuggestion } from './campaignSuggestions.js';
import { matchPlatform } from './bulkAccounts.js';
import { MAX_PLANNED_WEEK } from './schedule.js';
import { isCalendarDate } from './time.js';
import { POST_KINDS, trendSoundSchema, trendUseBySchema } from './trends.js';
import type { PostKind } from './trends.js';

/** Where a draft is. See docs/DRAFTS-API.md. */
export const DRAFT_STATES = ['queued', 'building', 'built', 'failed', 'rejected'] as const;
export type DraftState = (typeof DRAFT_STATES)[number];

/** The same list as `POST_FORMATS`. A draft is for one post, so it has the post's formats. */
export const DRAFT_FORMATS = [
  'text',
  'card',
  'carousel',
  'video',
] as const satisfies readonly PostFormat[];

export const DRAFT_TITLE_MAX_LENGTH = 120;
export const DRAFT_CONTENT_MAX_LENGTH = 20_000;
export const DRAFT_CHECK_NOTES_MAX_LENGTH = 5000;
export const DRAFT_LINK_MAX_LENGTH = 500;
export const DRAFT_MUSIC_MAX_LENGTH = 200;
export const DRAFT_PILLAR_MAX_LENGTH = 100;
export const DRAFT_CAMPAIGN_NAME_MAX_LENGTH = 100;
export const DRAFT_SOURCES_MAX = 30;
export const DRAFT_SOURCE_TEXT_MAX_LENGTH = 500;
export const DRAFT_MESSAGES_MAX = 100;
export const DRAFT_REJECT_NOTE_MAX_LENGTH = 500;
/** Drafts one key may create in any rolling 24 hours. */
export const DRAFT_CREATE_LIMIT = 20;
/** How long the limit looks back. */
export const DRAFT_CREATE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Which builder can build a draft. `any`: any computer (the home server's builder). `local`: only
 * the owner's PC, because the draft needs game footage (a trend acted out in Muck In). A claim
 * takes only the drafts of the kind it asks for; the default is `any`.
 */
export const DRAFT_BUILD_ON = ['any', 'local'] as const;
export type DraftBuildOn = (typeof DRAFT_BUILD_ON)[number];

/** The longest one shot of a `Shots:` list may be, in seconds. */
export const DRAFT_SHOT_MAX_SECONDS = 60;

/** Said when a draft has a `Shots:` list but any computer could claim it. */
export const SHOTS_NEED_LOCAL_MESSAGE =
  'A draft with "Shots:" needs game footage from the owner\'s PC, so set buildOn to "local".';

// ---------- Content script ----------

/** One thing wrong with a content script. `rule` is stable, for code; `message` is for people. */
export interface DraftContentProblem {
  readonly rule:
    | 'empty'
    | 'too_long'
    | 'hook_missing'
    | 'beats_missing'
    | 'slides_missing'
    | 'slide_empty'
    | 'caption_missing'
    | 'card_text_missing'
    | 'text_missing'
    | 'instagram_text'
    | 'shots_not_video'
    | 'visuals_not_video'
    | 'shots_missing'
    | 'shot_invalid'
    | 'shots_need_local';
  readonly message: string;
}

export interface DraftContentSection {
  /** Lower case: `hook`, `beats`, `close`, `slides`, `shots`, `caption`, `stat`, `label` or `quote`. */
  readonly name:
    | 'hook'
    | 'beats'
    | 'close'
    | 'slides'
    | 'shots'
    | 'visuals'
    | 'caption'
    | 'stat'
    | 'label'
    | 'quote';
  /** For `Caption for LinkedIn:`, the text after "for" ("LinkedIn"). Null for any other heading. */
  readonly platform: string | null;
  /** Everything after the heading, up to the next heading, trimmed. */
  readonly text: string;
  /** The list items under the heading, each with its continuation lines, trimmed. */
  readonly items: readonly string[];
}

export interface ParsedDraftContent {
  /** Text before the first heading, trimmed. */
  readonly preamble: string;
  readonly sections: readonly DraftContentSection[];
}

const HEADING =
  /^\s*(hook|beats|close|slides|shots|visuals|caption|stat|label|quote)(?:[ \t]+for[ \t]+([^:\n]{1,40}?))?[ \t]*:[ \t]*(.*)$/i;
const LIST_MARKER = /^\s*(?:[-*•]|\d{1,3}[.)])[ \t]+(.*)$/;

/**
 * Splits a content script into its headed sections. A heading is one of Hook, Beats, Close,
 * Slides, Shots, Visuals, Caption, Caption for <Platform>, Stat, Label or Quote at the start of a line, followed by
 * a colon. Anything else is text under the heading above it.
 */
export function parseDraftContent(content: string): ParsedDraftContent {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const preamble: string[] = [];
  const raw: Array<{
    name: DraftContentSection['name'];
    platform: string | null;
    lines: string[];
  }> = [];
  for (const line of lines) {
    const match = HEADING.exec(line);
    if (match !== null) {
      const name = (match[1] ?? '').toLowerCase() as DraftContentSection['name'];
      const platform = match[2] === undefined ? null : match[2].trim();
      // "for <Platform>" belongs to captions only. On any other heading it is just text.
      if (platform === null || name === 'caption') {
        raw.push({ name, platform, lines: [match[3] ?? ''] });
        continue;
      }
    }
    const current = raw[raw.length - 1];
    if (current === undefined) preamble.push(line);
    else current.lines.push(line);
  }
  return {
    preamble: preamble.join('\n').trim(),
    sections: raw.map((section) => {
      const items: string[] = [];
      for (const line of section.lines) {
        const marker = LIST_MARKER.exec(line);
        if (marker !== null) items.push(marker[1] ?? '');
        else if (items.length > 0 && line.trim() !== '') {
          items[items.length - 1] = `${items[items.length - 1] ?? ''}\n${line.trim()}`;
        }
      }
      return {
        name: section.name,
        platform: section.platform,
        text: section.lines.join('\n').trim(),
        items: items.map((item) => item.trim()),
      };
    }),
  };
}

const SLIDE_LABEL = /^slide\b\s*\d{0,3}\s*[:.–—-]?\s*/i;

/** What a slide says once a leading "Slide 3:" label is taken off. */
export function slideBody(item: string): string {
  return item.replace(SLIDE_LABEL, '').trim();
}

/**
 * One shot of a video that needs game footage: from `start` to `end` seconds of the video, the
 * game's named camera shot (`paddocks`) and what happens in it.
 */
export interface DraftShot {
  readonly start: number;
  readonly end: number;
  /** The game's shot name. Checked only loosely here: the list lives in the game. */
  readonly name: string;
  /** What happens, or empty. */
  readonly description: string;
}

/**
 * The game's named shots known when this was written (Muck In's capture mode). The game may know
 * more (`StreamingAssets/Shots/<name>.json`), so a draft is not refused for another name.
 */
export const KNOWN_GAME_SHOTS = [
  'overview',
  'fields',
  'orchard',
  'yard',
  'paddocks',
  'shop',
] as const;

/**
 * "0–3 s: paddocks — the pig wallows". The range dash may be -, – or —, and the "s" is optional.
 * The shot name is letters, digits, - and _; what happens follows a — or –, or " - ".
 */
const SHOT_ITEM =
  /^(\d{1,4}(?:\.\d{1,3})?)\s*(?:s\s*)?[-–—]\s*(\d{1,4}(?:\.\d{1,3})?)\s*s?\s*:\s*([A-Za-z0-9_-]{1,60})(?:\s*(?:[–—]|\s-)\s*([\s\S]*))?$/i;

/** One `Shots:` item as a shot, or null when it does not read as one (or ends before it starts). */
export function parseShot(item: string): DraftShot | null {
  const match = SHOT_ITEM.exec(item.trim());
  if (match === null) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!(end > start) || end - start > DRAFT_SHOT_MAX_SECONDS) return null;
  return {
    start,
    end,
    name: match[3] ?? '',
    description: (match[4] ?? '').replace(/\s+/g, ' ').trim(),
  };
}

/** The shots of a content script, in order, leaving out items that do not read as shots. */
export function draftShotsOf(content: string): DraftShot[] {
  const section = parseDraftContent(content).sections.find((entry) => entry.name === 'shots');
  return (section?.items ?? []).map(parseShot).filter((shot): shot is DraftShot => shot !== null);
}

export interface DraftContentInput {
  readonly format: PostFormat;
  readonly content: string;
  /** The platforms the draft goes to: the main platform and `alsoPostTo`. */
  readonly platforms: readonly Platform[];
  /** Which builder may build it. Left out: `any`. A `Shots:` list needs `local`. */
  readonly buildOn?: DraftBuildOn | undefined;
}

/**
 * Checks a content script against its format. Returns every problem, so a caller can show them
 * all at once; an empty list means the script is usable.
 *
 * - video: a `Hook:`, a `Beats:` list with at least one item, and a `Caption:`.
 * - carousel: a `Slides:` list with at least one item, each with something to say, and a `Caption:`.
 * - card: text before the first heading, or a `Quote:`, or a `Stat:` with a `Label:`; and a `Caption:`.
 * - text: some text.
 * - A draft for Instagram is never `text`, because Instagram posts need a picture or video.
 * - `Shots:` (a video that needs game footage): only for a video, at least one item, each
 *   "start–end s: shot name — what happens", and the draft's `buildOn` must be `local`.
 * - `Visuals:` (the pictures behind a video, one line per scene: `stock: <search>`, `file: <name>`
 *   or `brand`): only for a video. The generator reads it; it is never posted.
 */
export function validateDraftContent(input: DraftContentInput): DraftContentProblem[] {
  const problems: DraftContentProblem[] = [];
  const { format, content } = input;
  if (content.trim() === '') {
    return [{ rule: 'empty', message: 'The content is empty.' }];
  }
  if (content.length > DRAFT_CONTENT_MAX_LENGTH) {
    problems.push({
      rule: 'too_long',
      message: `The content is longer than ${DRAFT_CONTENT_MAX_LENGTH} characters.`,
    });
  }
  if (format === 'text' && input.platforms.includes('instagram')) {
    problems.push({
      rule: 'instagram_text',
      message:
        'A text post cannot go to Instagram, which needs a picture or a video. Choose card, carousel or video.',
    });
  }

  const parsed = parseDraftContent(content);
  const first = (name: DraftContentSection['name']): DraftContentSection | undefined =>
    parsed.sections.find((section) => section.name === name && section.platform === null);
  const caption = first('caption');
  const needCaption = (): void => {
    if (caption === undefined || caption.text === '') {
      problems.push({
        rule: 'caption_missing',
        message: 'Add a "Caption:" with the words to post.',
      });
    }
  };

  const shots = first('shots');
  if (shots !== undefined) {
    if (format !== 'video') {
      problems.push({
        rule: 'shots_not_video',
        message: 'Only a video can have "Shots:". Take the list out, or make the draft a video.',
      });
    } else if (shots.items.length === 0) {
      problems.push({
        rule: 'shots_missing',
        message:
          'Add each shot under "Shots:" on its own line starting with "-", for example "- 0–3 s: paddocks — the pig wallows".',
      });
    } else {
      shots.items.forEach((item, index) => {
        if (parseShot(item) === null) {
          problems.push({
            rule: 'shot_invalid',
            message: `Shot ${index + 1} must read "start–end s: shot name — what happens", for example "0–3 s: paddocks — the pig wallows", with a shot name of letters, digits, - and _, and last more than 0 and at most ${DRAFT_SHOT_MAX_SECONDS} seconds.`,
          });
        }
      });
    }
    if ((input.buildOn ?? 'any') !== 'local') {
      problems.push({ rule: 'shots_need_local', message: SHOTS_NEED_LOCAL_MESSAGE });
    }
  }

  if (first('visuals') !== undefined && format !== 'video') {
    problems.push({
      rule: 'visuals_not_video',
      message: 'Only a video can have "Visuals:". Take the list out, or make the draft a video.',
    });
  }

  switch (format) {
    case 'video': {
      if ((first('hook')?.text ?? '') === '') {
        problems.push({
          rule: 'hook_missing',
          message: 'Add a "Hook:" line: the opening of the video.',
        });
      }
      if ((first('beats')?.items.length ?? 0) === 0) {
        problems.push({
          rule: 'beats_missing',
          message:
            'Add a "Beats:" list with at least one item, each on its own line starting with "-".',
        });
      }
      needCaption();
      break;
    }
    case 'carousel': {
      const slides = first('slides');
      if (slides === undefined || slides.items.length === 0) {
        problems.push({
          rule: 'slides_missing',
          message:
            'Add a "Slides:" list with at least one slide, each on its own line starting with "-".',
        });
      } else {
        slides.items.forEach((item, index) => {
          if (slideBody(item) === '') {
            problems.push({
              rule: 'slide_empty',
              message: `Slide ${index + 1} has nothing to say. Write its text after the number.`,
            });
          }
        });
      }
      needCaption();
      break;
    }
    case 'card': {
      const hasText =
        parsed.preamble !== '' ||
        (first('quote')?.text ?? '') !== '' ||
        ((first('stat')?.text ?? '') !== '' && (first('label')?.text ?? '') !== '');
      if (!hasText) {
        problems.push({
          rule: 'card_text_missing',
          message:
            'Add the text for the card before the caption, or a "Quote:", or a "Stat:" with a "Label:".',
        });
      }
      needCaption();
      break;
    }
    case 'text': {
      if (parsed.preamble === '' && parsed.sections.every((section) => section.text === '')) {
        problems.push({ rule: 'text_missing', message: 'Add the text of the post.' });
      }
      break;
    }
  }
  return problems;
}

// ---------- Request schemas ----------

const platformName = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .refine((value) => matchPlatform(value) !== null, {
    message: 'That is not a platform this app knows.',
  })
  .transform((value): Platform => {
    const platform = matchPlatform(value);
    if (platform === null) throw new Error('Platform was not validated');
    return platform;
  });

const httpsLink = z
  .string()
  .trim()
  .max(DRAFT_LINK_MAX_LENGTH)
  .transform((value) => (value === '' ? null : value))
  .pipe(z.url({ protocol: /^https$/, message: 'Enter an https address.' }).nullable())
  .nullable();

export const draftSourceSchema = z
  .object({
    claim: z.string().trim().min(1).max(DRAFT_SOURCE_TEXT_MAX_LENGTH),
    source: z.string().trim().min(1).max(DRAFT_SOURCE_TEXT_MAX_LENGTH),
  })
  .strict();
export interface DraftSource {
  readonly claim: string;
  readonly source: string;
}

export const DRAFT_MESSAGE_LEVELS = ['error', 'warning'] as const;
export type DraftMessageLevel = (typeof DRAFT_MESSAGE_LEVELS)[number];

export const draftMessageSchema = z
  .object({
    level: z.enum(DRAFT_MESSAGE_LEVELS),
    rule: z.string().trim().min(1).max(100),
    detail: z.string().trim().max(1000),
  })
  .strict();
/** One thing the builder reported about a draft. */
export interface DraftMessage {
  readonly level: DraftMessageLevel;
  readonly rule: string;
  readonly detail: string;
}

const draftFields = {
  /** The brand's name, matched as the import API matches it. Or send `brandId`. */
  brand: z.string().trim().min(1).max(200).optional(),
  brandId: z.uuid().optional(),
  title: z.string().trim().min(1).max(DRAFT_TITLE_MAX_LENGTH),
  format: z.enum(DRAFT_FORMATS),
  /** The main platform, as the sheet writes it ("Instagram", "X"). */
  platform: platformName,
  alsoPostTo: z.array(platformName).max(10).optional(),
  /** The name of a campaign that already exists for the brand. A draft never makes one. */
  campaign: z.string().trim().min(1).max(DRAFT_CAMPAIGN_NAME_MAX_LENGTH).nullable().optional(),
  pillar: z.string().trim().max(DRAFT_PILLAR_MAX_LENGTH).optional(),
  content: z.string().min(1).max(DRAFT_CONTENT_MAX_LENGTH),
  checkNotes: z.string().trim().max(DRAFT_CHECK_NOTES_MAX_LENGTH).optional(),
  link: httpsLink.optional(),
  plannedWeek: z.number().int().min(1).max(MAX_PLANNED_WEEK).nullable().optional(),
  /** 1 for Monday to 7 for Sunday. */
  plannedWeekday: z.number().int().min(1).max(7).nullable().optional(),
  plannedDate: z
    .string()
    .refine((value) => isCalendarDate(value), 'Enter a date as YYYY-MM-DD.')
    .nullable()
    .optional(),
  music: z.string().trim().max(DRAFT_MUSIC_MAX_LENGTH).optional(),
  sources: z.array(draftSourceSchema).max(DRAFT_SOURCES_MAX).optional(),
  /**
   * `trend` for a post that is posted by hand from the Trends page with the platform's trending
   * sound: the post built from the draft is never approved, scheduled or published by the app.
   * Left out: `standard`. The same schemas as the import post fields.
   */
  kind: z.enum(POST_KINDS).optional(),
  /** The sound or trend to use: a name or a link. Empty is none. */
  trendSound: trendSoundSchema.optional(),
  /** The last day the trend is worth posting, YYYY-MM-DD. */
  trendUseBy: trendUseBySchema.optional(),
  /**
   * `local` for a draft only the owner's PC can build (it needs game footage); left out: `any`.
   * A draft with a `Shots:` list must be `local`.
   */
  buildOn: z.enum(DRAFT_BUILD_ON).optional(),
};

/** The planned slot rule, as for import posts: a week and weekday, or a date, not both. */
function checkPlannedSlot(
  value: {
    plannedWeek?: number | null | undefined;
    plannedWeekday?: number | null | undefined;
    plannedDate?: string | null | undefined;
  },
  context: z.RefinementCtx,
): void {
  const hasWeek = value.plannedWeek != null;
  const hasWeekday = value.plannedWeekday != null;
  if (hasWeek !== hasWeekday) {
    context.addIssue({
      code: 'custom',
      path: [hasWeek ? 'plannedWeekday' : 'plannedWeek'],
      message: 'Give both the week and the weekday, or neither.',
    });
  }
  if (value.plannedDate != null && (hasWeek || hasWeekday)) {
    context.addIssue({
      code: 'custom',
      path: ['plannedDate'],
      message: 'Use a week and weekday, or a fixed date, not both.',
    });
  }
}

/**
 * What the generator sends to `PUT /import/drafts/:key`. Unknown fields are refused. A push
 * describes the whole draft: a field that is left out is empty.
 */
export const importDraftRequestSchema = z
  .object(draftFields)
  .strict()
  .superRefine((value, context) => {
    if ((value.brand === undefined) === (value.brandId === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['brand'],
        message: 'Send either brand (a name) or brandId, not both and not neither.',
      });
    }
    checkPlannedSlot(value, context);
  });
export type ImportDraftRequest = z.infer<typeof importDraftRequestSchema>;

/**
 * What the owner sends to `PATCH /drafts/:id`: any of the fields above, and only the ones to
 * change. `campaign: null` takes the draft out of its campaign. Send at least one field.
 */
export const updateDraftRequestSchema = z
  .object({
    brandId: draftFields.brandId,
    title: draftFields.title.optional(),
    format: draftFields.format.optional(),
    platform: draftFields.platform.optional(),
    alsoPostTo: draftFields.alsoPostTo,
    campaign: draftFields.campaign,
    pillar: draftFields.pillar,
    content: draftFields.content.optional(),
    checkNotes: draftFields.checkNotes,
    link: draftFields.link,
    plannedWeek: draftFields.plannedWeek,
    plannedWeekday: draftFields.plannedWeekday,
    plannedDate: draftFields.plannedDate,
    music: draftFields.music,
    sources: draftFields.sources,
    kind: draftFields.kind,
    trendSound: draftFields.trendSound,
    trendUseBy: draftFields.trendUseBy,
    buildOn: draftFields.buildOn,
  })
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'Send at least one field to change.',
  });
export type UpdateDraftRequest = z.infer<typeof updateDraftRequestSchema>;

export const rejectDraftRequestSchema = z
  .object({ note: z.string().trim().max(DRAFT_REJECT_NOTE_MAX_LENGTH).optional() })
  .strict();
export type RejectDraftRequest = z.infer<typeof rejectDraftRequestSchema>;

export const draftListQuerySchema = z.object({
  state: z.enum(DRAFT_STATES).optional(),
  brandId: z.uuid().optional(),
});
export type DraftListQuery = z.infer<typeof draftListQuerySchema>;

// ---------- Shapes returned ----------

export type DraftOutcome = 'created' | 'updated' | 'unchanged';

/** The answer to `PUT /import/drafts/:key`. */
export interface PutDraftResponse {
  readonly outcome: DraftOutcome;
  readonly key: string;
  readonly state: DraftState;
  readonly revision: number;
  /** Where the owner can see the draft in the web app: `/drafts#<draft id>`. */
  readonly webPath: string;
  /** Things that do not stop the draft being kept, such as a platform the brand has no account for. */
  readonly warnings: readonly string[];
}

/** The post built from a draft, as the import API reports it. */
export interface ImportDraftPostDto {
  readonly id: string;
  readonly approvalState: ApprovalState;
}

/**
 * A draft as the import API returns it (`GET /import/drafts/:key`). The field names are the ones
 * of the `PUT` body, so what was sent can be compared with what was kept: the brand and the
 * campaign are names.
 */
export interface ImportDraftDto {
  readonly key: string;
  readonly state: DraftState;
  readonly revision: number;
  readonly brand: string;
  readonly brandId: string;
  readonly title: string;
  readonly format: PostFormat;
  readonly platform: Platform;
  readonly alsoPostTo: readonly Platform[];
  readonly campaign: string | null;
  readonly pillar: string;
  readonly content: string;
  readonly checkNotes: string;
  readonly link: string | null;
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
  readonly music: string;
  readonly sources: readonly DraftSource[];
  /** `trend` when the built post is to be posted by hand from Trends; else `standard`. */
  readonly kind: PostKind;
  /** The sound or trend to use, for a trend. Null for none. */
  readonly trendSound: string | null;
  /** The last day the trend is worth posting, "YYYY-MM-DD", or null. */
  readonly trendUseBy: string | null;
  /** `local` when only the owner's PC can build it (it needs game footage); else `any`. */
  readonly buildOn: DraftBuildOn;
  /** What the builder reported. Empty until a build has finished. */
  readonly resultMessages: readonly DraftMessage[];
  /** Why the owner rejected the draft, if they said. */
  readonly rejectedNote: string | null;
  /** The post built from the draft, if there is one. */
  readonly post: ImportDraftPostDto | null;
  /** Until when the builder holds the draft, while it is `building`. Otherwise null. */
  readonly leaseExpiresAt: string | null;
  readonly webPath: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A draft as `POST /import/drafts/claim` hands it over: with the token that proves the claim. */
export interface ClaimedDraftDto extends Omit<ImportDraftDto, 'leaseExpiresAt'> {
  /** Shown once, here. Send it back with the result and with any request to extend the lease. */
  readonly claimToken: string;
  readonly leaseExpiresAt: string;
}

/** A draft as the owner's API returns it. */
export interface DraftDto {
  readonly id: string;
  readonly key: string;
  readonly state: DraftState;
  readonly revision: number;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly title: string;
  readonly format: PostFormat;
  readonly platform: Platform;
  readonly alsoPostTo: readonly Platform[];
  readonly campaignId: string | null;
  readonly campaignName: string | null;
  readonly pillar: string;
  readonly content: string;
  readonly checkNotes: string;
  readonly link: string | null;
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
  readonly music: string;
  readonly sources: readonly DraftSource[];
  /** `trend` when the built post is to be posted by hand from Trends; else `standard`. */
  readonly kind: PostKind;
  /** The sound or trend to use, for a trend. Null for none. */
  readonly trendSound: string | null;
  /** The last day the trend is worth posting, "YYYY-MM-DD", or null. */
  readonly trendUseBy: string | null;
  /** `local` when only the owner's PC can build it (it needs game footage); else `any`. */
  readonly buildOn: DraftBuildOn;
  readonly resultMessages: readonly DraftMessage[];
  readonly rejectedNote: string | null;
  /** The post built from the draft. The web app links to `/posts/<postId>`. */
  readonly postId: string | null;
  /** That post's approval state, or null when there is no post. */
  readonly postApprovalState: ApprovalState | null;
  /** Who is building it, and until when, while the state is `building`. */
  readonly claimedBy: string | null;
  readonly leaseExpiresAt: string | null;
  /** The key that first made the draft, by name. Null if the key has since gone. */
  readonly createdByKeyName: string | null;
  /** True when the user may edit, reject, reopen, requeue or delete it. */
  readonly canManage: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DraftListDto {
  readonly drafts: readonly DraftDto[];
}
export interface DraftResponse {
  readonly draft: DraftDto;
}
export interface UpdateDraftResponse {
  readonly outcome: DraftOutcome;
  readonly draft: DraftDto;
  readonly warnings: readonly string[];
}
export interface DeleteDraftResponse {
  readonly deleted: true;
  readonly id: string;
}

// ---------- Context for the generator ----------

export interface ImportContextAccount {
  readonly platform: Platform;
  /** The name to use for the account, as in `GET /whoami`. */
  readonly name: string;
}

export interface ImportContextCampaign {
  readonly name: string;
  readonly stage: string | null;
  readonly type: string;
  /** The status the campaign's dates give today, as the app shows it. Finished campaigns are left out. */
  readonly status: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly goal: string;
  readonly audience: string;
  readonly callToAction: string;
  readonly watchFor: string;
}

export interface ImportContextItem {
  /** The post code, draft key or external post key. Null for a post made by hand without a code. */
  readonly code: string | null;
  readonly title: string;
  readonly pillar: string;
  readonly format: PostFormat | null;
  readonly campaign: string | null;
  readonly platforms: readonly Platform[];
  /** The date it is planned for, or null when it has no plan. */
  readonly plannedDate: string | null;
  readonly kind: 'post' | 'draft' | 'external';
  /** A post's approval state, or a draft's state. `external` for an external post. */
  readonly state: string;
  /** `trend` for a trend post or a trend draft; `standard` otherwise (always for an external post). */
  readonly postKind: PostKind;
  /** A trend's sound or trend to use, or null. */
  readonly trendSound: string | null;
  /** A trend's use-by date, or null. */
  readonly trendUseBy: string | null;
  /** `local` for a draft that needs game footage from the owner's PC; `any` otherwise (always for a post). */
  readonly buildOn: DraftBuildOn;
}

export interface ImportContextBrand {
  readonly id: string;
  readonly name: string;
  /** The name of the venture (workspace) the brand is in. */
  readonly venture: string;
  readonly ventureId: string;
  readonly timezone: string;
  readonly accounts: readonly ImportContextAccount[];
  readonly campaigns: readonly ImportContextCampaign[];
  /** Campaigns already suggested (waiting for the owner) or dismissed by the owner. Do not suggest them again. */
  readonly campaignSuggestions: readonly ImportContextSuggestion[];
  /** Every pillar used by a post or draft of the brand, sorted. */
  readonly pillars: readonly string[];
  /** What was made or planned in the last 28 days, and anything planned later. */
  readonly recent: readonly ImportContextItem[];
  /** Every post code, draft key and external post key in use for the brand, so the next unused one can be chosen. */
  readonly codes: readonly string[];
}

export interface ImportContextVenture {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  /** The Monday week 1 of the plan starts on, or null when the schedule has not been set. */
  readonly scheduleWeek1Start: string | null;
}

/** The answer to `GET /import/context`. */
export interface ImportContextDto {
  readonly ventures: readonly ImportContextVenture[];
  readonly brands: readonly ImportContextBrand[];
}

/** How far back "recent" looks, in days. */
export const IMPORT_CONTEXT_RECENT_DAYS = 28;

// ---------- Building: claim, extend, result ----------

/** How long a claim lasts, in milliseconds. A claim can be extended by the same amount. */
export const DRAFT_LEASE_MS = 30 * 60 * 1000;
export const DRAFT_CLAIM_MAX = 20;
export const DRAFT_CLAIM_DEFAULT = 10;
export const DRAFT_LIST_MAX = 100;

export const claimDraftsRequestSchema = z
  .object({
    /** How many drafts to take, 1 to 20. */
    limit: z.number().int().min(1).max(DRAFT_CLAIM_MAX).default(DRAFT_CLAIM_DEFAULT),
    /** Who is building, for the owner to see (the computer's name). */
    builder: z.string().trim().min(1).max(100).optional(),
    /** Take only these keys, and only if they can be claimed. */
    keys: z.array(z.string().trim().min(1).max(40)).max(DRAFT_CLAIM_MAX).optional(),
    /**
     * Take only drafts for this kind of builder. `any` (the default, so a builder that sends
     * nothing never gets a draft that needs game footage) or `local` (the owner's PC).
     */
    buildOn: z.enum(DRAFT_BUILD_ON).default('any'),
  })
  .strict();
export type ClaimDraftsRequest = z.input<typeof claimDraftsRequestSchema>;

export const extendDraftRequestSchema = z
  .object({ claimToken: z.string().min(1).max(200) })
  .strict();
export type ExtendDraftRequest = z.infer<typeof extendDraftRequestSchema>;

export const DRAFT_RESULT_OUTCOMES = ['built', 'failed'] as const;
export type DraftResultOutcome = (typeof DRAFT_RESULT_OUTCOMES)[number];

export const draftResultRequestSchema = z
  .object({
    claimToken: z.string().min(1).max(200),
    /** The revision that was claimed. A different one means the draft was changed meanwhile. */
    revision: z.number().int().min(1),
    outcome: z.enum(DRAFT_RESULT_OUTCOMES),
    messages: z.array(draftMessageSchema).max(DRAFT_MESSAGES_MAX).optional(),
  })
  .strict();
export type DraftResultRequest = z.infer<typeof draftResultRequestSchema>;

export const importDraftListQuerySchema = z.object({ state: z.enum(DRAFT_STATES).optional() });

/** The answer to `GET /import/drafts`: the drafts in a state, oldest first, at most 100. */
export interface ImportDraftListDto {
  readonly drafts: readonly ImportDraftDto[];
}

export interface ClaimDraftsResponse {
  readonly drafts: readonly ClaimedDraftDto[];
}

export interface ExtendDraftResponse {
  readonly key: string;
  readonly leaseExpiresAt: string;
}

/** The answer to `POST /import/drafts/:key/result`. */
export interface DraftResultResponse {
  readonly key: string;
  readonly state: DraftState;
  readonly revision: number;
  /** The post linked to the draft. Null after `failed` if there is none. */
  readonly post: ImportDraftPostDto | null;
}

/** On a post that was built from a draft: what the owner needs to check it. */
export interface PostDraftDto {
  readonly id: string;
  readonly key: string;
  readonly sources: readonly DraftSource[];
  readonly resultMessages: readonly DraftMessage[];
}
