import { createHash } from 'node:crypto';
import type { PostFormat, PostKind, YoutubePostSettings } from '@sp/contracts';

/** Everything an import says about a post, after names have been matched to records. */
export interface HashedContent {
  readonly brandId: string;
  readonly campaign: string | null;
  readonly title: string;
  readonly format: PostFormat | null;
  readonly pillar: string;
  readonly checkNotes: string;
  readonly link: string | null;
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
  /**
   * The images' SHA-256, in order, so sending the same pictures again is not a change. One image
   * hashes as it always did (the single value), none as null.
   */
  readonly images: readonly string[];
  /**
   * The video's SHA-256 and its cover's (or null for no cover), for a post with a video. Then
   * `images` is empty. Absent for a post with images or none, so none of those change.
   */
  readonly video?: { readonly sha256: string; readonly cover: string | null } | null;
  /** Every variant sent, skipped ones too: a skipped variant that finds its account later is a change. */
  readonly variants: ReadonlyArray<{
    readonly platform: string;
    readonly accountId: string | null;
    readonly caption: string;
    /** Hashed only when sent, so every variant without it keeps its hash. */
    readonly youtube?: YoutubePostSettings | undefined;
  }>;
  /**
   * Accounts the sender says were already posted or scheduled on the platform itself: platform,
   * the account name when one was given, and the time as milliseconds. Absent or empty for a post
   * that has none, so every hash made before this field existed stays the same.
   */
  readonly handledOutside?: ReadonlyArray<readonly [string, string, number]>;
  /**
   * What the push said about trends: the kind sent, the sound and the use-by date, each undefined
   * when left out. Hashed only when one of them is set (a kind of `trend`, or a sound or date), so
   * every post pushed before trends existed, and every standard post, keeps its hash.
   */
  readonly trend?: {
    readonly kind: PostKind | undefined;
    readonly sound: string | null | undefined;
    readonly useBy: string | null | undefined;
  };
}

/** True when a push says anything about trends that is not the default. */
function trendIsSet(trend: HashedContent['trend']): boolean {
  return (
    trend !== undefined &&
    (trend.kind === 'trend' ||
      (trend.sound !== undefined && trend.sound !== null) ||
      (trend.useBy !== undefined && trend.useBy !== null))
  );
}

/** Bump when the shape above changes meaning, so old hashes never match by accident. */
const VERSION = 'import-content-v1';

/**
 * A fingerprint of what the generator sent, kept on the post. Sending the same content again gives
 * the same fingerprint, whatever order the variants arrive in, so repeating a push changes nothing.
 * It is a fingerprint of what was sent, not of what the post holds now, so an edit the owner
 * makes in the composer is not undone by pushing the same content again.
 */
export function contentHashOf(content: HashedContent): string {
  const variants = [...content.variants]
    .map(({ platform, accountId, caption, youtube }) => [
      platform,
      accountId,
      caption,
      ...(youtube === undefined
        ? []
        : [
            [
              youtube.title,
              youtube.visibility,
              youtube.madeForKids,
              youtube.categoryId,
              youtube.tags,
              youtube.notifySubscribers,
            ],
          ]),
    ])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const canonical = JSON.stringify([
    VERSION,
    content.brandId,
    content.campaign?.toLowerCase() ?? null,
    content.title,
    content.format,
    content.pillar,
    content.checkNotes,
    content.link,
    content.plannedWeek,
    content.plannedWeekday,
    content.plannedDate,
    content.video != null
      ? { video: content.video.sha256, cover: content.video.cover }
      : content.images.length === 0
        ? null
        : content.images.length === 1
          ? content.images[0]
          : content.images,
    variants,
    ...(content.handledOutside === undefined || content.handledOutside.length === 0
      ? []
      : [
          [...content.handledOutside].sort((a, b) =>
            JSON.stringify(a).localeCompare(JSON.stringify(b)),
          ),
        ]),
    ...(trendIsSet(content.trend)
      ? [
          {
            kind: content.trend?.kind ?? null,
            sound: content.trend?.sound ?? null,
            useBy: content.trend?.useBy ?? null,
          },
        ]
      : []),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
