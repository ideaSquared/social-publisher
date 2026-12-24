import type { Logger } from '../logger.js';
import { nextWakeTime, runTick } from './engine.js';
import type { EngineDeps } from './engine.js';

/** The part of a Durable Object's storage the scheduler needs: its single alarm. */
export interface AlarmStorage {
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

/** If a wake-up fails, try again this soon, so one bad run never stops publishing. */
export const RETRY_WAKE_MS = 60_000;
/**
 * The scheduler wakes at least this often even with nothing scheduled, so that housekeeping
 * runs and a missed re-plan cannot leave a post waiting for long.
 */
export const MAX_SLEEP_MS = 60 * 60 * 1000;

/** The shortest wait before a wake-up that is only for copying posts to Discord. */
export const MIN_ANNOUNCEMENT_WAIT_MS = 10_000;

export interface Scheduler {
  /** Sets the alarm for the next thing due. Call after anything that changes a variant's time or status. */
  plan(): Promise<void>;
  /** What the Durable Object's alarm handler runs. Never throws. */
  wake(): Promise<void>;
}

/**
 * Publishes on time without a queue or a polling timer: the Durable Object's alarm is always
 * set to the moment the next variant is due, and each wake-up publishes what is due and then
 * sets the alarm again.
 */
export function createScheduler(options: {
  readonly engine: EngineDeps;
  readonly alarms: AlarmStorage;
  readonly logger: Logger;
  /**
   * Connection tests ("Test this account"): `advance` moves them on, before and after publishing
   * so a test's post is published and checked in one wake-up, and `nextWake` says when to look
   * again. Failures are logged.
   */
  readonly accountTests?: {
    readonly advance: () => Promise<number>;
    readonly nextWake: (now: Date) => Date | null;
  };
  /**
   * Copies of published posts in Discord. `run` is started after publishing and not waited for, so
   * a slow or broken bot never holds up a post. Failures are logged.
   */
  readonly announcements?: {
    readonly run: () => Promise<void>;
    readonly nextWake: () => Date | null;
  };
  /** Extra work to do on each wake-up, such as removing old images. Failures are logged. */
  readonly housekeeping?: () => Promise<void>;
}): Scheduler {
  const { engine, alarms, logger } = options;
  const now = (): number => (engine.now?.() ?? new Date()).getTime();

  const nextAnnouncement = (): Date | null => {
    try {
      const next = options.announcements?.nextWake() ?? null;
      // Never at once, so a copy that cannot be claimed never keeps waking the object.
      return next === null
        ? null
        : new Date(Math.max(next.getTime(), now() + MIN_ANNOUNCEMENT_WAIT_MS));
    } catch (error) {
      logger.error('Could not plan copies of posts in Discord', { error });
      return null;
    }
  };

  const plan = async (): Promise<void> => {
    const publishing = nextWakeTime(engine.db);
    const testing = options.accountTests?.nextWake(new Date(now())) ?? null;
    const next = [publishing, testing, nextAnnouncement()]
      .filter((time): time is Date => time !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    const latest = now() + MAX_SLEEP_MS;
    // Never in the past: an alarm set for a past time runs at once, which is what is wanted.
    await alarms.setAlarm(Math.min(next?.getTime() ?? latest, latest));
  };

  return {
    plan,
    async wake() {
      try {
        const tests = options.accountTests;
        // A test's hidden post is created here and published by the engine just below.
        if (tests !== undefined) {
          await tests
            .advance()
            .catch((error: unknown) => logger.error('Account tests failed', { error }));
        }
        const result = await runTick(engine);
        if (tests !== undefined) {
          await tests
            .advance()
            .catch((error: unknown) => logger.error('Account tests failed', { error }));
        }
        if (result.recovered + result.ready + result.missed + result.results.length > 0) {
          logger.info('Scheduler ran', {
            recovered: result.recovered,
            readyToPost: result.ready,
            missed: result.missed,
            published: result.results.filter((r) => r.kind === 'published').length,
            failed: result.results.filter((r) => r.kind === 'failed').length,
            retrying: result.results.filter((r) => r.kind === 'retry_scheduled').length,
          });
        }
        // Not awaited. What it sends is claimed before `run` first waits, so `plan` below already
        // sees the time of the next try.
        void options.announcements
          ?.run()
          .catch((error: unknown) => logger.error('Copying posts to Discord failed', { error }));
        if (options.housekeeping !== undefined) {
          await options
            .housekeeping()
            .catch((error: unknown) => logger.error('Housekeeping failed', { error }));
        }
        await plan();
      } catch (error) {
        // Do not rely on the platform's limited automatic retries: schedule the next run here.
        logger.error('Scheduler run failed', { error });
        await alarms.setAlarm(now() + RETRY_WAKE_MS).catch(() => undefined);
      }
    },
  };
}
