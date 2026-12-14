import type { ConnectionStatus, Platform } from '@sp/contracts';

/** Small string facts an adapter records partway through an attempt, such as an upload ID. */
export type Checkpoint = Readonly<Record<string, string>>;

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
  readonly image: {
    readonly url: string;
    /** False when the image is only on this server, where a platform cannot fetch it. */
    readonly publiclyReachable: boolean;
    readonly width: number;
    readonly height: number;
  } | null;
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
    }
  /** Definitely not published, and worth trying again later (a temporary error). */
  | { readonly kind: 'retry'; readonly message: string }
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
    }
  | { readonly kind: 'not_published' }
  | { readonly kind: 'uncertain'; readonly message: string };

/** One social platform. Everything platform-specific lives behind this. */
export interface SocialProvider {
  readonly platform: Platform;
  publish(request: PublishRequest): Promise<PublishOutcome>;
  /** Called for an attempt that started but never finished, with whatever it recorded. */
  recover(request: Omit<PublishRequest, 'saveCheckpoint'>): Promise<RecoveryOutcome>;
}

export type ProviderRegistry = ReadonlyMap<Platform, SocialProvider>;
