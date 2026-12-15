import { PLATFORM_RULES, normaliseAccountName } from '@sp/contracts';
import type { Platform } from '@sp/contracts';
import { HttpError } from '../http/errors.js';
import type { VariantMatch } from './matching.js';
import type { ImportPostRequest } from './schema.js';
import { platformOf } from './schema.js';

/** One account the sender says was already posted, or scheduled, on the platform itself. */
export interface HandledTarget {
  readonly accountId: string;
  readonly platform: Platform;
  readonly at: Date;
}

export interface ResolvedHandled {
  /** By account ID. */
  readonly targets: ReadonlyMap<string, HandledTarget>;
  /** What goes into the content fingerprint: platform, account name as sent, time in milliseconds. */
  readonly hashEntries: ReadonlyArray<readonly [string, string, number]>;
  /** Entries whose variant has no account in the brand: nothing to record. */
  readonly warnings: readonly string[];
}

/**
 * Matches each `handledOutside` entry to the variants of the same push.
 *
 * - An entry with no `account` covers every variant of its platform; with one, only that account.
 * - An entry with no variant in the push is refused (422): the sender would be saying something
 *   about a post the app has no account for.
 * - A variant that was skipped (the brand has no account on that platform) has nothing to record.
 *   That is a warning, not an error, like the skipped variant itself.
 * - An account named by two entries is refused, so there is never a choice of time to guess.
 */
export function resolveHandledOutside(
  request: Pick<ImportPostRequest, 'handledOutside'>,
  matches: readonly VariantMatch[],
): ResolvedHandled {
  const entries = request.handledOutside ?? [];
  const targets = new Map<string, HandledTarget>();
  const hashEntries: Array<readonly [string, string, number]> = [];
  const warnings: string[] = [];
  entries.forEach((entry, index) => {
    const platform = platformOf(entry);
    const label = PLATFORM_RULES[platform].label;
    const wanted =
      entry.account === undefined
        ? null
        : normaliseAccountName(platform, entry.account).toLowerCase();
    const candidates = matches.filter(
      (match) =>
        match.platform === platform &&
        (wanted === null || match.account?.handle.toLowerCase() === wanted),
    );
    const at = new Date(entry.at);
    hashEntries.push([platform, wanted ?? '', at.getTime()]);
    if (candidates.length === 0) {
      throw new HttpError(
        422,
        'validation_failed',
        'handledOutside names an account this push has no variant for, so nothing was imported.',
        [
          {
            path: `handledOutside.${index}`,
            message:
              wanted === null
                ? `handledOutside has ${label}, but variants has no ${label} variant. Send a variant for it too.`
                : `handledOutside has ${label} "${entry.account}", but variants has no variant for that account.`,
          },
        ],
      );
    }
    for (const candidate of candidates) {
      if (candidate.account === undefined) {
        warnings.push(
          `${label} is marked as handled outside the app, but ${candidate.skipReason ?? 'it has no account'}, so nothing was recorded for it.`,
        );
        continue;
      }
      if (targets.has(candidate.account.id)) {
        throw new HttpError(
          422,
          'validation_failed',
          'The same account is listed twice in handledOutside, so nothing was imported.',
          [
            {
              path: `handledOutside.${index}`,
              message: `${label} ${candidate.account.handle} is listed more than once. List each account once.`,
            },
          ],
        );
      }
      targets.set(candidate.account.id, { accountId: candidate.account.id, platform, at });
    }
  });
  return { targets, hashEntries, warnings };
}
