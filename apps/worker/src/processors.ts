import type { Logger } from '@sp/config';
import {
  failMissedVariants,
  findDueVariantIds,
  publishVariant,
  recoverInterruptedVariants,
} from '@sp/publishing';
import type { EngineDeps } from '@sp/publishing';
import { PUBLISH_JOB, TICK_JOB } from '@sp/queue';
import type { PublishingProcessor, SystemProcessor } from '@sp/queue';

/** Answers a ping job. Exists so a deployment can prove the worker consumes the queue. */
export const processSystemJob: SystemProcessor = async () => ({
  pong: true,
  processedAt: new Date().toISOString(),
});

export interface PublishingProcessorDeps {
  readonly engine: EngineDeps;
  readonly logger: Logger;
  /** Adds a publish job for a variant. */
  readonly enqueue: (variantId: string) => Promise<void>;
}

/**
 * Handles both jobs of the publishing queue.
 *
 * The tick tidies up first (interrupted attempts, missed times), then adds a publish job
 * for everything due. Each publish job asks the engine to publish one variant; the engine
 * decides from the database whether that is still right.
 */
export function createPublishingProcessor(deps: PublishingProcessorDeps): PublishingProcessor {
  return async (job) => {
    if (job.name === TICK_JOB) {
      const recovered = await recoverInterruptedVariants(deps.engine);
      const missed = await failMissedVariants(deps.engine);
      const due = await findDueVariantIds(deps.engine.db, deps.engine.now?.() ?? new Date());
      await Promise.all(due.map((variantId) => deps.enqueue(variantId)));
      if (recovered + missed + due.length > 0) {
        deps.logger.info('Tick', { due: due.length, recovered, missed });
      }
      return { due: due.length, recovered, missed };
    }
    if (job.name === PUBLISH_JOB) {
      const variantId = job.data.variantId;
      if (variantId === undefined) return { kind: 'skipped' };
      return publishVariant(deps.engine, variantId);
    }
    return undefined;
  };
}
