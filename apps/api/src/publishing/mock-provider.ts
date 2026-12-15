import { INSTAGRAM_DELETE_PERMISSION_MESSAGE } from '@sp/contracts';
import type { Platform } from '@sp/contracts';
import type {
  ExistsOutcome,
  PostReference,
  PublishOutcome,
  PublishRequest,
  RecoveryOutcome,
  RemoveOutcome,
  SocialProvider,
} from './provider.js';

/** What the mock should do on its next call for a variant. */
export type MockStep =
  | PublishOutcome
  /** Publishes on the "platform", then throws before reporting back. */
  | { readonly kind: 'crash_after_publishing' }
  /** Throws before anything is published. */
  | { readonly kind: 'crash_before_publishing' };

export interface MockProvider extends SocialProvider {
  remove(request: PostReference): Promise<RemoveOutcome>;
  exists(request: PostReference): Promise<ExistsOutcome>;
  /** Queues outcomes for a variant's next delete calls. Unscripted calls delete the post. */
  scriptRemove(variantId: string, steps: readonly RemoveOutcome[]): void;
  /** Queues answers for a variant's next existence checks. Unscripted checks look at the store. */
  scriptExists(variantId: string, steps: readonly ExistsOutcome[]): void;
  /** Makes a post disappear from the "platform", as if its owner deleted it there. */
  deleteExternally(externalPostId: string): void;
  /** How many delete and existence calls were made for a variant. */
  removeCalls(variantId: string): number;
  existsCalls(variantId: string): number;
  /** Queues outcomes for a variant's next calls. Unscripted calls publish successfully. */
  script(variantId: string, steps: readonly MockStep[]): void;
  /** Every post the mock "platform" holds, by variant. A variant appearing twice is a duplicate. */
  readonly published: ReadonlyArray<{
    readonly variantId: string;
    readonly externalPostId: string;
    /** The addresses of the images sent, in order. One entry for each image of the post. */
    readonly imageUrls: readonly string[];
    /** The address of the video sent, or null for a post with no video. */
    readonly videoUrl: string | null;
    /** The address of the video's cover image, or null. */
    readonly coverUrl: string | null;
  }>;
  /** How many times publish was called for a variant. */
  callCount(variantId: string): number;
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * A stand-in for a social platform, for tests and for trying the app without real
 * accounts. It keeps what it "published" in memory.
 *
 * Outside tests, a caption can steer it: a caption containing [reject], [retry] or
 * [uncertain] gets that outcome instead of being published. A post's caption can also steer what
 * happens when it is deleted or looked up afterwards, which is how a connection test is made to fail
 * on purpose: [delete-permission] (refused for lack of permission), [delete-fail] (refused),
 * [delete-retry] (a temporary error), [delete-ignored] (says it deleted the post, but it stays)
 * and [exists-unknown] (the platform cannot be asked). [slow] makes publishing and deleting each take
 * three seconds, so a test can be watched step by step. A video post whose caption contains
 * [processing] is first reported as still being processed (the engine waits, then asks again),
 * as a real reel is, and is published on the next call.
 */
export function createMockProvider(platform: Platform = 'instagram'): MockProvider {
  const published: Array<{
    variantId: string;
    externalPostId: string;
    imageUrls: readonly string[];
    videoUrl: string | null;
    coverUrl: string | null;
  }> = [];
  const scripts = new Map<string, MockStep[]>();
  const calls = new Map<string, number>();
  const removeScripts = new Map<string, RemoveOutcome[]>();
  const existsScripts = new Map<string, ExistsOutcome[]>();
  const removeCounts = new Map<string, number>();
  const existsCounts = new Map<string, number>();
  /** Posts that were published and have since been deleted. */
  const gone = new Set<string>();
  /** The caption each post was published with, by the platform's ID. */
  const captions = new Map<string, string>();
  /** Posts a caption said must stay on the platform whatever is asked of it. */
  const stays = new Set<string>();
  let counter = 0;

  const doPublish = (request: PublishRequest): string => {
    counter += 1;
    const externalPostId = `mock_${counter}_${request.variantId.slice(0, 8)}`;
    published.push({
      variantId: request.variantId,
      externalPostId,
      imageUrls: request.images.map((image) => image.url),
      videoUrl: request.video?.url ?? null,
      coverUrl: request.video?.cover?.url ?? null,
    });
    captions.set(externalPostId, request.caption);
    return externalPostId;
  };

  const fromCaption = (caption: string): PublishOutcome | undefined => {
    if (caption.includes('[reject]')) {
      return { kind: 'rejected', message: 'The mock platform rejected this post.' };
    }
    if (caption.includes('[retry]')) {
      return { kind: 'retry', message: 'The mock platform is temporarily unavailable.' };
    }
    if (caption.includes('[uncertain]')) {
      return { kind: 'uncertain', message: 'Contact with the mock platform was lost.' };
    }
    return undefined;
  };

  return {
    platform,
    published,
    script(variantId, steps) {
      scripts.set(variantId, [...steps]);
    },
    callCount: (variantId) => calls.get(variantId) ?? 0,
    scriptRemove(variantId, steps) {
      removeScripts.set(variantId, [...steps]);
    },
    scriptExists(variantId, steps) {
      existsScripts.set(variantId, [...steps]);
    },
    deleteExternally(externalPostId) {
      gone.add(externalPostId);
    },
    removeCalls: (variantId) => removeCounts.get(variantId) ?? 0,
    existsCalls: (variantId) => existsCounts.get(variantId) ?? 0,

    async remove(request: PostReference): Promise<RemoveOutcome> {
      if ((captions.get(request.externalPostId) ?? '').includes('[slow]')) await pause(3000);
      removeCounts.set(request.variantId, (removeCounts.get(request.variantId) ?? 0) + 1);
      const step = removeScripts.get(request.variantId)?.shift();
      if (step !== undefined) {
        if (step.kind === 'removed') gone.add(request.externalPostId);
        return step;
      }
      if (gone.has(request.externalPostId)) return { kind: 'already_gone' };
      const caption = captions.get(request.externalPostId) ?? '';
      if (caption.includes('[delete-permission]')) {
        return { kind: 'permission_refused', message: INSTAGRAM_DELETE_PERMISSION_MESSAGE };
      }
      if (caption.includes('[delete-fail]')) {
        return { kind: 'failed', message: 'The mock platform refused to delete the post.' };
      }
      if (caption.includes('[delete-retry]')) {
        return { kind: 'retry', message: 'The mock platform is temporarily unavailable.' };
      }
      if (caption.includes('[delete-ignored]')) {
        stays.add(request.externalPostId);
        return { kind: 'removed' };
      }
      gone.add(request.externalPostId);
      return { kind: 'removed' };
    },

    async exists(request: PostReference): Promise<ExistsOutcome> {
      existsCounts.set(request.variantId, (existsCounts.get(request.variantId) ?? 0) + 1);
      const step = existsScripts.get(request.variantId)?.shift();
      if (step !== undefined) return step;
      if ((captions.get(request.externalPostId) ?? '').includes('[exists-unknown]')) {
        return { kind: 'unknown', message: 'The mock platform could not be asked.' };
      }
      if (stays.has(request.externalPostId)) return { kind: 'exists' };
      return gone.has(request.externalPostId) ? { kind: 'gone' } : { kind: 'exists' };
    },

    async publish(request: PublishRequest): Promise<PublishOutcome> {
      if (request.caption.includes('[slow]')) await pause(3000);
      calls.set(request.variantId, (calls.get(request.variantId) ?? 0) + 1);
      const step = scripts.get(request.variantId)?.shift();
      if (step?.kind === 'crash_before_publishing') {
        throw new Error('Mock crash before publishing');
      }
      if (step?.kind === 'crash_after_publishing') {
        await request.saveCheckpoint({ stage: 'sending' });
        doPublish(request);
        throw new Error('Mock crash after publishing');
      }
      if (
        step === undefined &&
        request.video !== null &&
        request.caption.includes('[processing]') &&
        request.checkpoint?.['stage'] !== 'processing'
      ) {
        await request.saveCheckpoint({ stage: 'processing', kind: 'mock' });
        return {
          kind: 'in_progress',
          message: 'The mock platform is processing the video.',
          retryAfterMs: 15_000,
          mayPublish: false,
        };
      }
      const outcome = step ?? fromCaption(request.caption);
      if (outcome !== undefined && outcome.kind !== 'published') return outcome;
      await request.saveCheckpoint({ stage: 'sending' });
      // A scripted success is reported as given, such as one that carries a post address.
      if (outcome !== undefined) return outcome;
      return {
        kind: 'published',
        externalPostId: doPublish(request),
      };
    },

    async recover(request): Promise<RecoveryOutcome> {
      const found = published.find((post) => post.variantId === request.variantId);
      if (found !== undefined) return { kind: 'published', externalPostId: found.externalPostId };
      // No checkpoint means the attempt never reached the point of sending.
      if (request.checkpoint === null) return { kind: 'not_published' };
      if (request.checkpoint['stage'] === 'processing') {
        return {
          kind: 'in_progress',
          message: 'The mock platform was processing the video.',
          retryAfterMs: 15_000,
          mayPublish: false,
        };
      }
      return { kind: 'uncertain', message: 'The mock platform cannot tell whether it arrived.' };
    },
  };
}
