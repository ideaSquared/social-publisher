import type {
  ConnectionStatus,
  Platform,
  TiktokPostSettings,
  YoutubePostSettings,
} from '@sp/contracts';

/** Small string facts an adapter records partway through an attempt, such as an upload ID. */
export type Checkpoint = Readonly<Record<string, string>>;

export interface PublishImage {
  /** The media asset's ID. A checkpoint that lists these knows which images it was made for. */
  readonly id: string;
  readonly url: string;
  /** False when the image is only on this server, where a platform cannot fetch it. */
  readonly publiclyReachable: boolean;
  readonly width: number;
  readonly height: number;
  /** Where the file is in storage, for a provider that sends the bytes itself (a YouTube cover). */
  readonly storageKey?: string | undefined;
  readonly fileSize?: number | undefined;
}

/** A video a post holds, for a provider that sends one. */
export interface PublishVideo {
  /** The media asset's ID. */
  readonly id: string;
  /** The full public https address of the file, which supports byte ranges. */
  readonly url: string;
  /** False when the file is only on this server, where a platform cannot fetch it. */
  readonly publiclyReachable: boolean;
  /** Where the file is in storage, for a provider that streams it itself (Discord). */
  readonly storageKey: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
  /** The cover image, or null when the video has none. */
  readonly cover: PublishImage | null;
}

export interface PublishRequest {
  /**
   * Identifies this variant to the platform adapter. The same variant is never meant to be
   * published twice, so an adapter may use it to recognise a repeat.
   */
  readonly variantId: string;
  readonly account: {
    readonly id: string;
    readonly platform: Platform;
    readonly handle: string;
    readonly connectionStatus: ConnectionStatus;
  };
  readonly caption: string;
  /** The first image, or null when the post has none. Always `images[0]`. */
  readonly image: PublishImage | null;
  /**
   * Every image of the post in order, including the first. Empty when the post has none. A post
   * with two or more is a carousel: only a provider whose platform has
   * `multiImagePublishing` is ever asked to send one.
   */
  readonly images: readonly PublishImage[];
  /**
   * The post's video, or null. A post has images or a video: when this is set, `image` is null
   * and `images` is empty. Only a provider whose platform has `videoPublishing` is asked to send
   * one.
   */
  readonly video: PublishVideo | null;
  /** TikTok only: what the person chose for this post. Null for every other platform. */
  readonly tiktok?: TiktokPostSettings | null | undefined;
  /** YouTube only: what the person chose for this video. Null for every other platform. */
  readonly youtube?: YoutubePostSettings | null | undefined;
  /** What an earlier, interrupted attempt recorded. Null on a first attempt. */
  readonly checkpoint: Checkpoint | null;
  /** Records progress durably before the next step, so an interruption can be checked later. */
  readonly saveCheckpoint: (checkpoint: Checkpoint) => Promise<void>;
}

/**
 * How an attempt ended. The engine never guesses: an adapter must say whether the post
 * definitely went out, definitely did not, or might have.
 */
export type PublishOutcome =
  | {
      readonly kind: 'published';
      readonly externalPostId: string;
      /** The post's public address, when the platform gave one. */
      readonly permalink?: string | undefined;
      /** Something for the person to read about how it was published (YouTube's read-back). */
      readonly note?: string | undefined;
    }
  /** Definitely not published, and worth trying again later (a temporary error). */
  | {
      readonly kind: 'retry';
      readonly message: string;
      /** The least time to wait, when the platform said how long (a rate limit). */
      readonly retryAfterMs?: number | undefined;
      /**
       * Progress worth keeping for the next attempt, such as the IDs of uploads that are still
       * valid. Nothing public has been made. Without it the checkpoint is cleared, as a retry
       * means nothing was sent.
       */
      readonly keepCheckpoint?: Checkpoint | undefined;
    }
  /**
   * The platform has the video and is still processing it. Nothing has been sent again, and the
   * checkpoint the adapter saved is kept: call `publish` again after `retryAfterMs` with it and
   * the adapter carries on from where it stopped. It does not count as an attempt. The engine
   * gives up after `MAX_PROCESSING_MS` in all.
   */
  | {
      readonly kind: 'in_progress';
      readonly message: string;
      readonly retryAfterMs: number;
      /**
       * True when the platform may publish the post by itself from here (Facebook, after the
       * request to publish), so giving up is `uncertain`, not "nothing was published".
       */
      readonly mayPublish: boolean;
    }
  /** Definitely not published, and trying again unchanged would fail the same way. */
  | { readonly kind: 'rejected'; readonly message: string }
  /** Definitely not published: the account cannot be published to. */
  | { readonly kind: 'not_connected'; readonly message: string }
  /** It may or may not have been published. Never retried automatically. */
  | { readonly kind: 'uncertain'; readonly message: string };

/** What an adapter can tell about an attempt that was interrupted before it reported back. */
export type RecoveryOutcome =
  | {
      readonly kind: 'published';
      readonly externalPostId: string;
      readonly permalink?: string | undefined;
      readonly note?: string | undefined;
    }
  | { readonly kind: 'not_published' }
  /** A video the platform is still processing: carry on checking, as for `in_progress`. */
  | {
      readonly kind: 'in_progress';
      readonly message: string;
      readonly retryAfterMs: number;
      readonly mayPublish: boolean;
    }
  | { readonly kind: 'uncertain'; readonly message: string };

/** A published post, named so it can be looked up or deleted on the platform. */
export interface PostReference {
  readonly variantId: string;
  readonly account: PublishRequest['account'];
  /** The platform's own ID for the post, as recorded when it was published. */
  readonly externalPostId: string;
  /** What publishing recorded, such as the IDs of photos uploaded for the post. May be null. */
  readonly checkpoint?: Checkpoint | null;
}

/** How asking a platform to delete a post ended. Deleting something already gone is a success. */
export type RemoveOutcome =
  | { readonly kind: 'removed' }
  /** The platform did not have it any more. */
  | { readonly kind: 'already_gone' }
  /** This platform's API, or this app's permissions, cannot delete posts. Nothing was sent. */
  | { readonly kind: 'not_supported' }
  /**
   * This one post cannot be deleted or checked by the app, though others on the account can
   * (a Discord message sent by an earlier webhook). Nothing was sent. The person deletes it on
   * the platform and marks it as deleted.
   */
  | { readonly kind: 'delete_by_hand'; readonly message: string }
  /**
   * The platform refused because this app has not been given the permission to delete posts
   * (Instagram without `instagram_manage_contents`). The login itself is fine, so the account
   * is not marked as needing to be connected again. The person deletes the post on the platform.
   */
  | { readonly kind: 'permission_refused'; readonly message: string }
  /** The account cannot be reached until it is connected again. Nothing was deleted. */
  | { readonly kind: 'not_connected'; readonly message: string }
  /** A temporary problem. It may be tried again. */
  | { readonly kind: 'retry'; readonly message: string }
  /** The platform refused, and trying again unchanged would fail the same way. */
  | { readonly kind: 'failed'; readonly message: string };

/** Whether a published post is still on its platform. `unknown` means it could not be asked. */
export type ExistsOutcome =
  | { readonly kind: 'exists' }
  | { readonly kind: 'gone' }
  | { readonly kind: 'unknown'; readonly message: string };

/** One social platform. Everything platform-specific lives behind this. */
export interface SocialProvider {
  readonly platform: Platform;
  publish(request: PublishRequest): Promise<PublishOutcome>;
  /** Called for an attempt that started but never finished, with whatever it recorded. */
  recover(request: Omit<PublishRequest, 'saveCheckpoint'>): Promise<RecoveryOutcome>;
  /** Deletes a published post from the platform. Absent when the platform cannot. */
  remove?(request: PostReference): Promise<RemoveOutcome>;
  /** Asks whether a published post is still on the platform. Absent when it cannot be asked. */
  exists?(request: PostReference): Promise<ExistsOutcome>;
}

export type ProviderRegistry = ReadonlyMap<Platform, SocialProvider>;
