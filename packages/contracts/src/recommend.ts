/**
 * Recommending times for posts: which day and time of day each account of each post should go out.
 *
 * Pure and deterministic. Nothing here reads the clock (`now` is an input), the database or a
 * random source, and the answer does not depend on the order of `taken` or of a post's accounts.
 * The API and the web app both use it, so the preview and the stored times cannot disagree.
 *
 * The rules, briefly. A post goes out on one day on all its accounts where possible. Each platform
 * group (Facebook and Instagram are one group) gets its own best time in its recommended windows
 * that day, and the accounts of one group share that time. Every time must be in the future, at
 * least `minGapMinutes` from any other post on the account, and within the account's daily and
 * weekly limits. A post with a planned day keeps it; the limits are then warnings, not blockers.
 */
import type { Platform } from './index.js';
import type { CampaignPacing } from './campaigns.js';
import {
  SLOT_GROUP_LABELS,
  WEEKDAY_NAMES,
  minutesToTime,
  slotGroupOf,
  timeToMinutes,
  wallTimeToInstant,
} from './schedule.js';
import type {
  PostingTimes,
  PostingTimesByGroup,
  RecommendedWindow,
  SlotGroup,
} from './schedule.js';
import {
  addDays,
  daysBetween,
  isoWeekday,
  startOfWeek,
  utcToZonedDate,
  utcToZonedInput,
} from './time.js';

// ---------- Public types ----------

/** A time another post already has on an account. */
export interface TakenTime {
  readonly accountId: string;
  readonly at: Date;
}

export interface RecommendAccount {
  readonly accountId: string;
  readonly platform: Platform;
  /** For the owner's own reference, such as "@handle". Not used in the reasons. */
  readonly label?: string;
}

export type Pacing = CampaignPacing;
export type CampaignPhase = 'teaser' | 'launch' | 'sustain' | 'last_call';

export interface RecommendedSlot {
  readonly at: Date;
  /** The local calendar date. */
  readonly date: string;
  /** The local time, "HH:mm". */
  readonly time: string;
  /** False only for a post with a planned day, placed outside every window. */
  readonly inWindow: boolean;
  /** Literal, user-facing. */
  readonly reason: string;
  /** Daily or weekly limits this slot breaks. Only possible for a post with a planned day. */
  readonly warnings: readonly string[];
}

export interface AccountRecommendation {
  readonly accountId: string;
  /** Best first: the recommendation, then up to `alternatives` others. Empty when nothing fits. */
  readonly slots: readonly RecommendedSlot[];
  /** Why nothing fits. Null when `slots` is not empty. */
  readonly noFit: string | null;
}

export interface PlanPostInput {
  /** The post's id, or "new". */
  readonly key: string;
  /** Only the accounts that need a time. */
  readonly accounts: readonly RecommendAccount[];
  /** The post's own planned day, or null when the period decides. */
  readonly plannedDate: string | null;
}

export interface PlanInput {
  /** In campaign order. The caller sorts them (created, then id). */
  readonly posts: readonly PlanPostInput[];
  /** The days slots may fall on, inclusive local dates. Null when there is no range. */
  readonly period: { readonly startDate: string; readonly endDate: string } | null;
  readonly pacing: Pacing;
  readonly now: Date;
  readonly timeZone: string;
  readonly times: PostingTimesByGroup;
  /** Every other time on these accounts, in any campaign. */
  readonly taken: readonly TakenTime[];
  /** How many alternatives to give after the recommendation. Default 2. */
  readonly alternatives?: number;
}

export interface PlannedPost {
  readonly key: string;
  /** Only with pacing `phases` and a post paced by the period. */
  readonly phase: CampaignPhase | null;
  /** The day pacing aimed for, or the planned day. Null when a paced post could not be placed. */
  readonly targetDate: string | null;
  /** One entry for each account of the post, in account id order. */
  readonly accounts: readonly AccountRecommendation[];
}

// ---------- Constants ----------

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Candidate times inside a window are this many minutes apart. */
const STEP_MINUTES = 15;
/** Two slots listed for one account are at least this far apart. */
const ALTERNATIVE_SEPARATION_MS = HOUR_MS;
/** Neighbours further away than this are not mentioned in a reason. */
const NEIGHBOUR_LIMIT_MS = 14 * DAY_MS;
const DEFAULT_ALTERNATIVES = 2;
/** Where outside-window times start for a group with no windows at all. */
const FALLBACK_START_MINUTES = 9 * 60;
const LAST_FALLBACK_MINUTES = 23 * 60 + 45;

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * The phases of a campaign: the share of its days and the share of its posts each one gets.
 * These proportions are a convention, not evidence.
 */
const PHASES: ReadonlyArray<{
  readonly phase: CampaignPhase;
  readonly label: string;
  readonly daysPercent: number;
  readonly postsPercent: number;
}> = [
  { phase: 'teaser', label: 'teaser', daysPercent: 25, postsPercent: 20 },
  { phase: 'launch', label: 'launch', daysPercent: 15, postsPercent: 30 },
  { phase: 'sustain', label: 'sustain', daysPercent: 45, postsPercent: 30 },
  { phase: 'last_call', label: 'last call', daysPercent: 15, postsPercent: 20 },
];
/** Fewer days than this cannot give each phase a day, so the pacing falls back to even. */
const MIN_PHASE_DAYS = 4;

// ---------- Small helpers ----------

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** "Tuesday 15 December", or with the year for messages that stand alone. */
export function formatDay(date: string, withYear: boolean): string {
  const weekday = WEEKDAY_NAMES[isoWeekday(date) - 1] ?? '';
  const [year = '', month = '1', day = '1'] = date.split('-');
  const name = `${weekday} ${Number(day)} ${MONTH_NAMES[Number(month) - 1] ?? ''}`;
  return withYear ? `${name} ${year}` : name;
}

/**
 * The warning for a post whose planned day is not inside its campaign's period, or null when it
 * is inside. The planned day is kept; this only says so.
 */
export function outsidePeriodMessage(
  plannedDate: string,
  period: { readonly startDate: string; readonly endDate: string },
): string | null {
  if (plannedDate >= period.startDate && plannedDate <= period.endDate) return null;
  return `The planned day, ${formatDay(plannedDate, true)}, is outside the campaign period (${formatDay(period.startDate, true)} to ${formatDay(period.endDate, true)}).`;
}

const weekdayName = (date: string): string => WEEKDAY_NAMES[isoWeekday(date) - 1] ?? '';

// ---------- Per-account record of times ----------

/**
 * Every time on one account that the next post has to respect: the other posts' times, and the
 * times this run has already given out. Kept sorted so the neighbours of a time are cheap to find.
 */
class Ledger {
  private readonly times: number[] = [];
  private readonly perDay = new Map<string, number>();
  private readonly perWeek = new Map<string, number>();

  add(ms: number, date: string): void {
    this.times.splice(this.lowerBound(ms), 0, ms);
    this.perDay.set(date, (this.perDay.get(date) ?? 0) + 1);
    const week = startOfWeek(date);
    this.perWeek.set(week, (this.perWeek.get(week) ?? 0) + 1);
  }

  countOnDay(date: string): number {
    return this.perDay.get(date) ?? 0;
  }

  countInWeekOf(date: string): number {
    return this.perWeek.get(startOfWeek(date)) ?? 0;
  }

  /** The nearest recorded time before `ms`, and the nearest at or after it. */
  neighbours(ms: number): { readonly before: number | null; readonly after: number | null } {
    const index = this.lowerBound(ms);
    return { before: this.times[index - 1] ?? null, after: this.times[index] ?? null };
  }

  /** True when no recorded time is within `gapMs` of `ms`. Only the two neighbours can be. */
  isClearOf(ms: number, gapMs: number): boolean {
    const { before, after } = this.neighbours(ms);
    return (before === null || ms - before >= gapMs) && (after === null || after - ms >= gapMs);
  }

  /** The index of the first recorded time that is not before `ms`. */
  private lowerBound(ms: number): number {
    let low = 0;
    let high = this.times.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.times[middle] ?? 0) < ms) low = middle + 1;
      else high = middle;
    }
    return low;
  }
}

// ---------- Candidates ----------

/** A time a post could go out. `window` is null for one outside every window. */
interface Candidate {
  readonly ms: number;
  readonly at: Date;
  readonly date: string;
  readonly time: string;
  readonly window: RecommendedWindow | null;
}

interface WindowCandidates {
  readonly window: RecommendedWindow;
  readonly candidates: readonly Candidate[];
}

/** The accounts of one post that share a platform group, and so share one time. */
interface Unit {
  readonly group: SlotGroup;
  readonly times: PostingTimes;
  /** Sorted by account id. */
  readonly accounts: readonly RecommendAccount[];
  readonly ledgers: readonly Ledger[];
}

interface Context {
  readonly nowMs: number;
  readonly today: string;
  readonly timeZone: string;
  readonly times: PostingTimesByGroup;
  readonly alternatives: number;
  readonly ledgers: ReadonlyMap<string, Ledger>;
  readonly windowCache: Map<string, readonly WindowCandidates[]>;
}

/**
 * The candidate for a wall-clock time on a date, or null when the clocks make it land on another
 * date or outside `[from, to)`. A time skipped by a clock change moves an hour on (see
 * `wallTimeToInstant`); one moved out of the range is dropped rather than shown as inside it.
 */
function candidateAt(
  date: string,
  time: string,
  window: RecommendedWindow | null,
  timeZone: string,
): Candidate | null {
  const at = wallTimeToInstant(date, time, timeZone);
  const local = utcToZonedInput(at, timeZone);
  const localDate = local.slice(0, 10);
  const localTime = local.slice(11);
  if (localDate !== date) return null;
  if (window !== null && (localTime < window.start || localTime >= window.end)) return null;
  return { ms: at.getTime(), at, date, time: localTime, window };
}

/** Candidates in time order, each instant once. */
function distinctByTime(candidates: readonly Candidate[]): Candidate[] {
  const seen = new Set<number>();
  const result: Candidate[] = [];
  for (const candidate of [...candidates].sort((a, b) => a.ms - b.ms)) {
    if (seen.has(candidate.ms)) continue;
    seen.add(candidate.ms);
    result.push(candidate);
  }
  return result;
}

/**
 * The windows of a group that apply on a date, strongest preference first (then earliest start),
 * each with its candidate times every quarter of an hour from its start up to, not including, its end.
 */
function windowsOn(context: Context, group: SlotGroup, date: string): readonly WindowCandidates[] {
  const key = `${group}|${date}`;
  const cached = context.windowCache.get(key);
  if (cached !== undefined) return cached;
  const weekday = isoWeekday(date);
  const applying = context.times[group].windows
    .map((window, index) => ({ window, index }))
    .filter(({ window }) => window.days.includes(weekday))
    .sort(
      (a, b) =>
        b.window.weight - a.window.weight ||
        a.window.start.localeCompare(b.window.start) ||
        a.window.end.localeCompare(b.window.end) ||
        a.index - b.index,
    );
  const result = applying.map(({ window }) => {
    const candidates: Candidate[] = [];
    for (
      let minutes = timeToMinutes(window.start);
      minutes < timeToMinutes(window.end);
      minutes += STEP_MINUTES
    ) {
      const candidate = candidateAt(date, minutesToTime(minutes), window, context.timeZone);
      if (candidate !== null) candidates.push(candidate);
    }
    return { window, candidates: distinctByTime(candidates) };
  });
  context.windowCache.set(key, result);
  return result;
}

/**
 * Times outside every window for a post whose day is fixed: every quarter of an hour from the
 * group's earliest window start (any day) to 23:45. The earliest one that is allowed is taken, so
 * the time stays as near the group's usual hours as it can.
 */
function outsideWindowCandidates(context: Context, unit: Unit, date: string): Candidate[] {
  const starts = unit.times.windows.map((window) => timeToMinutes(window.start));
  const first = starts.length > 0 ? Math.min(...starts) : FALLBACK_START_MINUTES;
  const candidates: Candidate[] = [];
  for (let minutes = first; minutes <= LAST_FALLBACK_MINUTES; minutes += STEP_MINUTES) {
    const candidate = candidateAt(date, minutesToTime(minutes), null, context.timeZone);
    if (candidate !== null) candidates.push(candidate);
  }
  return distinctByTime(candidates);
}

// ---------- Rules ----------

/** Rules 1 and 2: in the future, and clear of every other time on every account of the unit. */
function isAllowedTime(context: Context, unit: Unit, candidate: Candidate): boolean {
  if (candidate.ms <= context.nowMs) return false;
  const gapMs = unit.times.minGapMinutes * MINUTE_MS;
  return unit.ledgers.every((ledger) => ledger.isClearOf(candidate.ms, gapMs));
}

/** All candidates of a unit on a date, in the order of preference, each instant once. */
function preferredCandidates(context: Context, unit: Unit, date: string): Candidate[] {
  const seen = new Set<number>();
  const result: Candidate[] = [];
  for (const { candidates } of windowsOn(context, unit.group, date)) {
    for (const candidate of candidates) {
      if (seen.has(candidate.ms)) continue;
      seen.add(candidate.ms);
      result.push(candidate);
    }
  }
  return result;
}

/** The first allowed candidate of one window, or null. */
function firstAllowedIn(
  context: Context,
  unit: Unit,
  candidates: readonly Candidate[],
): Candidate | null {
  return candidates.find((candidate) => isAllowedTime(context, unit, candidate)) ?? null;
}

type DayFailure = 'no_window' | 'day_limit' | 'week_limit' | 'time';

interface DayEvaluation {
  readonly date: string;
  readonly candidate: Candidate | null;
  /** Why nothing fits that day. Null when something does. */
  readonly failure: DayFailure | null;
}

/**
 * The unit's best allowed time on a date, with all four rules as blockers, or the first rule that
 * stopped it: no window that weekday, the day's limit, the week's limit, or the time itself (all in
 * the past or too close to another post).
 */
function evaluateDay(context: Context, unit: Unit, date: string): DayEvaluation {
  const windows = windowsOn(context, unit.group, date);
  if (windows.length === 0) return { date, candidate: null, failure: 'no_window' };
  if (unit.ledgers.some((ledger) => ledger.countOnDay(date) >= unit.times.maxPerDay)) {
    return { date, candidate: null, failure: 'day_limit' };
  }
  if (unit.ledgers.some((ledger) => ledger.countInWeekOf(date) >= unit.times.maxPerWeek)) {
    return { date, candidate: null, failure: 'week_limit' };
  }
  for (const { candidates } of windows) {
    const candidate = firstAllowedIn(context, unit, candidates);
    if (candidate !== null) return { date, candidate, failure: null };
  }
  return { date, candidate: null, failure: 'time' };
}

/** Why the main day did not work for one unit, to finish "because ...". */
function describeDayFailure(unit: Unit, date: string, failure: DayFailure | null): string {
  const label = SLOT_GROUP_LABELS[unit.group];
  switch (failure) {
    case 'no_window':
      return `${label} has no recommended window on ${weekdayName(date)}s`;
    case 'day_limit':
      return `this account is at the limit of ${unit.times.maxPerDay} a day`;
    case 'week_limit':
      return `this account is in a week at the limit of ${unit.times.maxPerWeek} a week`;
    case 'time':
    case null:
      return `every recommended time that day is in the past or within ${unit.times.minGapMinutes} minutes of another post on this account`;
  }
}

/** Why no day in the range fits a unit, counted by the first rule that stopped each day. */
function describeNoFit(
  unit: Unit,
  evaluations: readonly DayEvaluation[],
  firstDate: string,
  lastDate: string,
): string {
  const label = SLOT_GROUP_LABELS[unit.group];
  if (unit.times.windows.length === 0) {
    return `There are no recommended windows for ${label}. Add one in the schedule settings.`;
  }
  const count = (failure: DayFailure): number =>
    evaluations.filter((evaluation) => evaluation.failure === failure).length;
  const noWindow = count('no_window');
  const dayLimit = count('day_limit');
  const weekLimit = count('week_limit');
  const time = count('time');
  const parts: string[] = [];
  if (noWindow > 0) {
    parts.push(
      `${noWindow} ${plural(noWindow, 'day has', 'days have')} no recommended window for ${label}`,
    );
  }
  if (dayLimit > 0) {
    parts.push(
      `${dayLimit} ${plural(dayLimit, 'day is', 'days are')} at the limit of ${unit.times.maxPerDay} a day for this account`,
    );
  }
  if (weekLimit > 0) {
    parts.push(
      `${weekLimit} ${plural(weekLimit, 'day is', 'days are')} in a week at the limit of ${unit.times.maxPerWeek} a week`,
    );
  }
  if (time > 0) {
    parts.push(
      `on ${time} ${plural(time, 'day', 'days')} every recommended time is in the past or within ${unit.times.minGapMinutes} minutes of another post on this account`,
    );
  }
  return `No slot fits between ${formatDay(firstDate, true)} and ${formatDay(lastDate, true)}: ${parts.join('; ')}.`;
}

// ---------- Reasons ----------

/** How near the closest other post on the account is, in the words of a reason. */
function describeSpacing(ledger: Ledger, ms: number): string {
  const { before, after } = ledger.neighbours(ms);
  const earlier = before === null ? null : ms - before;
  const later = after === null ? null : after - ms;
  // The nearest neighbour in either direction. On a tie the earlier post is the one named.
  const isEarlier = earlier !== null && (later === null || earlier <= later);
  const distance = isEarlier ? earlier : later;
  if (distance === null || distance > NEIGHBOUR_LIMIT_MS) {
    return 'no other post on this account within 14 days';
  }
  const direction = isEarlier ? 'after the previous post' : 'before the next post';
  let amount: string;
  if (distance < HOUR_MS) {
    const minutes = Math.floor(distance / MINUTE_MS);
    amount = `${minutes} ${plural(minutes, 'minute', 'minutes')}`;
  } else if (distance < 48 * HOUR_MS) {
    const hours = Math.floor(distance / HOUR_MS);
    amount = `${hours} ${plural(hours, 'hour', 'hours')}`;
  } else {
    const wholeDays = Math.floor(distance / DAY_MS);
    amount = `${wholeDays} ${plural(wholeDays, 'day', 'days')}`;
  }
  return `${amount} ${direction} on this account`;
}

interface ReasonExtras {
  /** "post 2 of 5, even pacing". Null for a post with a planned day. */
  readonly pacing: string | null;
  /** Why this account is not on the same day as the post's other accounts. */
  readonly alignment: string | null;
}

function describeSlot(
  context: Context,
  unit: Unit,
  account: RecommendAccount,
  candidate: Candidate,
  extras: ReasonExtras,
): string {
  const label = SLOT_GROUP_LABELS[unit.group];
  const when = `${formatDay(candidate.date, false)} ${candidate.time}`;
  const window = candidate.window;
  if (window === null) {
    const because =
      windowsOn(context, unit.group, candidate.date).length === 0
        ? `${label} has no recommended window on ${weekdayName(candidate.date)}s`
        : 'every window on this day is taken or too close to another post';
    return `${when}: outside the recommended windows for ${label}, because ${because}; the planned day is kept`;
  }
  const ledger = unit.ledgers[unit.accounts.indexOf(account)];
  const spacing = ledger === undefined ? '' : describeSpacing(ledger, candidate.ms);
  let reason = `${when}: recommended window for ${label} (${weekdayName(candidate.date)} ${window.start}–${window.end}, preference ${window.weight} of 3); ${spacing}`;
  if (extras.pacing !== null) reason += `; ${extras.pacing}`;
  if (extras.alignment !== null) reason += `; ${extras.alignment}`;
  return reason;
}

/** Limits a fixed-day slot breaks, as warnings. */
function cadenceWarnings(unit: Unit, ledger: Ledger, date: string): string[] {
  const warnings: string[] = [];
  const onDay = ledger.countOnDay(date) + 1;
  if (onDay > unit.times.maxPerDay) {
    warnings.push(
      `This is post ${onDay} on this account on ${formatDay(date, false)}; the limit is ${unit.times.maxPerDay} a day.`,
    );
  }
  const inWeek = ledger.countInWeekOf(date) + 1;
  if (inWeek > unit.times.maxPerWeek) {
    warnings.push(
      `This is post ${inWeek} on this account in the week of ${formatDay(startOfWeek(date), false)}; the limit is ${unit.times.maxPerWeek} a week.`,
    );
  }
  return warnings;
}

// ---------- Placing one unit ----------

/** What was decided for a unit: its options (the recommendation first), or why there are none. */
interface UnitPlacement {
  readonly unit: Unit;
  readonly options: readonly Candidate[];
  readonly noFit: string | null;
  /** Said about the first option only. */
  readonly alignment: string | null;
}

const noPlacement = (unit: Unit, noFit: string): UnitPlacement => ({
  unit,
  options: [],
  noFit,
  alignment: null,
});

/** `wanted` candidates from the list in order, each at least an hour from those already listed. */
function separated(
  listed: readonly Candidate[],
  more: Iterable<Candidate>,
  wanted: number,
): Candidate[] {
  const result = [...listed];
  for (const candidate of more) {
    if (result.length >= wanted) break;
    if (result.every((other) => Math.abs(other.ms - candidate.ms) >= ALTERNATIVE_SEPARATION_MS)) {
      result.push(candidate);
    }
  }
  return result;
}

/** Turns a placement into the recommendation of each account, and records the first slot. */
function finishUnit(
  context: Context,
  placement: UnitPlacement,
  extras: Omit<ReasonExtras, 'alignment'>,
  isFixedDay: boolean,
): AccountRecommendation[] {
  const { unit, options } = placement;
  const recommendations = unit.accounts.map((account, accountIndex): AccountRecommendation => {
    const ledger = unit.ledgers[accountIndex];
    const slots = options.map((candidate, optionIndex): RecommendedSlot => {
      return {
        at: candidate.at,
        date: candidate.date,
        time: candidate.time,
        inWindow: candidate.window !== null,
        reason: describeSlot(context, unit, account, candidate, {
          pacing: extras.pacing,
          alignment: optionIndex === 0 ? placement.alignment : null,
        }),
        warnings:
          isFixedDay && ledger !== undefined ? cadenceWarnings(unit, ledger, candidate.date) : [],
      };
    });
    return {
      accountId: account.accountId,
      slots,
      noFit: slots.length === 0 ? placement.noFit : null,
    };
  });
  // Only now, so that every reason above saw the times as they were before this post.
  const chosen = options[0];
  if (chosen !== undefined) {
    for (const ledger of unit.ledgers) ledger.add(chosen.ms, chosen.date);
  }
  return recommendations;
}

// ---------- Posts with a planned day ----------

function placeOnFixedDay(context: Context, unit: Unit, date: string): UnitPlacement {
  const inWindow = preferredCandidates(context, unit, date).filter((candidate) =>
    isAllowedTime(context, unit, candidate),
  );
  const pool =
    inWindow.length > 0
      ? inWindow
      : outsideWindowCandidates(context, unit, date).filter((candidate) =>
          isAllowedTime(context, unit, candidate),
        );
  const first = pool[0];
  if (first === undefined) {
    return noPlacement(
      unit,
      `No time on ${formatDay(date, true)} is at least ${unit.times.minGapMinutes} minutes away from the other posts on this account and still in the future.`,
    );
  }
  const options = separated([first], pool, 1 + context.alternatives);
  return { unit, options, noFit: null, alignment: null };
}

function planFixedPost(
  context: Context,
  key: string,
  units: readonly Unit[],
  date: string,
): PlannedPost {
  if (date < context.today) {
    const message = `The planned day, ${formatDay(date, true)}, is in the past.`;
    return {
      key,
      phase: null,
      targetDate: date,
      accounts: units.flatMap((unit) =>
        unit.accounts.map((account) => ({
          accountId: account.accountId,
          slots: [],
          noFit: message,
        })),
      ),
    };
  }
  const accounts = units.flatMap((unit) =>
    finishUnit(context, placeOnFixedDay(context, unit, date), { pacing: null }, true),
  );
  return { key, phase: null, targetDate: date, accounts };
}

// ---------- Posts paced by the period ----------

interface PacedTarget {
  /** Days after the first usable day. */
  readonly offset: number;
  readonly phase: CampaignPhase | null;
}

/** Offsets for `count` posts spread evenly over `days` days, the first on the first day. */
function evenOffsets(count: number, days: number): number[] {
  return Array.from({ length: count }, (_, index) =>
    count === 1 ? 0 : Math.round((index * (days - 1)) / (count - 1)),
  );
}

/** How many of `count` posts each phase gets: the share rounded down, leftovers to the biggest remainders. */
function postsPerPhase(count: number): number[] {
  const counts = PHASES.map((phase) => Math.floor((count * phase.postsPercent) / 100));
  const remainders = PHASES.map((phase, index) => ({
    index,
    remainder: (count * phase.postsPercent) % 100,
  })).sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  let left = count - counts.reduce((sum, value) => sum + value, 0);
  for (const { index } of remainders) {
    if (left <= 0) break;
    counts[index] = (counts[index] ?? 0) + 1;
    left -= 1;
  }
  return counts;
}

/** Where each phase starts among `days` days: at least one day each, the last phase ends the period. */
function phaseStarts(days: number): number[] {
  let cumulative = 0;
  const ends = PHASES.map((phase) => {
    cumulative += phase.daysPercent;
    return Math.round((days * cumulative) / 100);
  });
  const first = Math.min(Math.max(ends[0] ?? 1, 1), days - 3);
  const second = Math.min(Math.max(ends[1] ?? 2, first + 1), days - 2);
  const third = Math.min(Math.max(ends[2] ?? 3, second + 1), days - 1);
  return [0, first, second, third];
}

function pacedTargets(pacing: Pacing, days: number, count: number): PacedTarget[] {
  const even = (): PacedTarget[] =>
    evenOffsets(count, days).map((offset) => ({ offset, phase: null }));
  switch (pacing) {
    case 'even':
      return even();
    case 'front_loaded':
      return Array.from({ length: count }, (_, index) => ({
        offset: count === 1 ? 0 : Math.round((index / (count - 1)) ** 2 * (days - 1)),
        phase: null,
      }));
    case 'phases': {
      if (days < MIN_PHASE_DAYS) return even();
      const starts = phaseStarts(days);
      const counts = postsPerPhase(count);
      const targets: PacedTarget[] = [];
      PHASES.forEach((phase, phaseIndex) => {
        const first = starts[phaseIndex] ?? 0;
        const length = (starts[phaseIndex + 1] ?? days) - first;
        for (const offset of evenOffsets(counts[phaseIndex] ?? 0, length)) {
          targets.push({ offset: first + offset, phase: phase.phase });
        }
      });
      return targets;
    }
  }
}

/** "post 2 of 5, even pacing", for the reason of a paced slot. */
function describePacing(
  pacing: Pacing,
  phase: CampaignPhase | null,
  index: number,
  count: number,
): string {
  const where = `post ${index + 1} of ${count}`;
  if (phase !== null) {
    const label = PHASES.find((entry) => entry.phase === phase)?.label ?? phase;
    return `${where}, ${label} phase`;
  }
  return `${where}, ${pacing === 'front_loaded' ? 'front-loaded' : 'even'} pacing`;
}

interface PacedPost {
  readonly index: number;
  readonly post: PlanPostInput;
  readonly units: readonly Unit[];
  readonly target: PacedTarget;
  /** Position among the paced posts, for "post 2 of 5". */
  readonly position: number;
}

/**
 * Where a unit would go if it left the post's main day: the days of the period nearest the main day
 * first (the earlier of two equally near), searching until one has an allowed time.
 */
function nearestFittingDay(
  usable: readonly string[],
  mainIndex: number,
  evaluate: (index: number) => DayEvaluation,
): { readonly index: number; readonly evaluation: DayEvaluation } | null {
  for (let distance = 1; distance < usable.length; distance += 1) {
    for (const index of [mainIndex - distance, mainIndex + distance]) {
      if (index < 0 || index >= usable.length) continue;
      const evaluation = evaluate(index);
      if (evaluation.candidate !== null) return { index, evaluation };
    }
  }
  return null;
}

/**
 * The unit's choices once its day is known: the chosen time, then other windows on that day, then
 * the best time of the nearest other days. Each must be allowed given what is already placed.
 */
function pacedOptions(
  context: Context,
  unit: Unit,
  chosen: Candidate,
  dayIndex: number,
  usable: readonly string[],
  evaluate: (index: number) => DayEvaluation,
): Candidate[] {
  const wanted = 1 + context.alternatives;
  const sameDay: Candidate[] = [];
  for (const { candidates } of windowsOn(context, unit.group, chosen.date)) {
    const candidate = firstAllowedIn(context, unit, candidates);
    if (candidate !== null) sameDay.push(candidate);
  }
  let options = separated([chosen], sameDay, wanted);
  for (let distance = 1; options.length < wanted && distance < usable.length; distance += 1) {
    const others: Candidate[] = [];
    for (const index of [dayIndex - distance, dayIndex + distance]) {
      if (index < 0 || index >= usable.length) continue;
      const candidate = evaluate(index).candidate;
      if (candidate !== null) others.push(candidate);
    }
    options = separated(options, others, wanted);
  }
  return options;
}

function planPacedPost(
  context: Context,
  paced: PacedPost,
  usable: readonly string[],
  pacedCount: number,
  pacing: Pacing,
): PlannedPost {
  const { units, post, target } = paced;
  const total = units.reduce((sum, unit) => sum + unit.accounts.length, 0);
  const tolerance = Math.max(1, Math.floor(usable.length / (2 * pacedCount)));

  // Evaluations are cached for this post only: placing it changes what the next post sees.
  const cache = new Map<string, DayEvaluation>();
  const evaluate = (unitIndex: number, dayIndex: number): DayEvaluation => {
    const key = `${unitIndex}|${dayIndex}`;
    let evaluation = cache.get(key);
    if (evaluation === undefined) {
      const unit = units[unitIndex];
      const date = usable[dayIndex];
      if (unit === undefined || date === undefined) throw new Error('Day out of range.');
      evaluation = evaluateDay(context, unit, date);
      cache.set(key, evaluation);
    }
    return evaluation;
  };
  const score = (dayIndex: number): { readonly fits: number; readonly weight: number } => {
    let fits = 0;
    let weight = 0;
    units.forEach((unit, unitIndex) => {
      const candidate = evaluate(unitIndex, dayIndex).candidate;
      if (candidate === null) return;
      fits += unit.accounts.length;
      weight += unit.accounts.length * (candidate.window?.weight ?? 0);
    });
    return { fits, weight };
  };

  // The main day: near the target with every account fitting and the strongest windows, else the
  // day where the most accounts fit, nearest the target.
  const targetIndex = Math.min(target.offset, usable.length - 1);
  const distanceOf = (index: number): number => Math.abs(index - targetIndex);
  let mainIndex: number | null = null;
  let best: { readonly weight: number; readonly distance: number } | null = null;
  for (
    let index = Math.max(0, targetIndex - tolerance);
    index <= Math.min(usable.length - 1, targetIndex + tolerance);
    index += 1
  ) {
    const { fits, weight } = score(index);
    if (fits !== total) continue;
    if (
      best === null ||
      weight > best.weight ||
      (weight === best.weight && distanceOf(index) < best.distance)
    ) {
      mainIndex = index;
      best = { weight, distance: distanceOf(index) };
    }
  }
  if (mainIndex === null) {
    let bestAny: {
      readonly fits: number;
      readonly distance: number;
      readonly weight: number;
    } | null = null;
    for (let index = 0; index < usable.length; index += 1) {
      const { fits, weight } = score(index);
      if (fits < 1) continue;
      const distance = distanceOf(index);
      if (
        bestAny === null ||
        fits > bestAny.fits ||
        (fits === bestAny.fits &&
          (distance < bestAny.distance ||
            (distance === bestAny.distance && weight > bestAny.weight)))
      ) {
        mainIndex = index;
        bestAny = { fits, distance, weight };
      }
    }
  }

  const firstDate = usable[0] ?? '';
  const lastDate = usable[usable.length - 1] ?? '';
  const pacingText = describePacing(pacing, target.phase, paced.position, pacedCount);
  const placements = units.map((unit, unitIndex): UnitPlacement => {
    const noFit = (): UnitPlacement =>
      noPlacement(
        unit,
        describeNoFit(
          unit,
          usable.map((_, dayIndex) => evaluate(unitIndex, dayIndex)),
          firstDate,
          lastDate,
        ),
      );
    if (mainIndex === null) return noFit();
    const onMain = evaluate(unitIndex, mainIndex);
    let dayIndex = mainIndex;
    let chosen = onMain.candidate;
    let alignment: string | null = null;
    if (chosen === null) {
      const other = nearestFittingDay(usable, mainIndex, (index) => evaluate(unitIndex, index));
      if (other === null || other.evaluation.candidate === null) return noFit();
      dayIndex = other.index;
      chosen = other.evaluation.candidate;
      alignment = `not on the same day as this post's other accounts, because ${describeDayFailure(unit, onMain.date, onMain.failure)}`;
    }
    const options = pacedOptions(context, unit, chosen, dayIndex, usable, (index) =>
      evaluate(unitIndex, index),
    );
    return { unit, options, noFit: null, alignment };
  });

  const accounts = placements.flatMap((placement) =>
    finishUnit(context, placement, { pacing: pacingText }, false),
  );
  const placed = accounts.some((account) => account.slots.length > 0);
  return {
    key: post.key,
    phase: target.phase,
    targetDate: placed ? addDays(firstDate, target.offset) : null,
    accounts,
  };
}

// ---------- The entry point ----------

function buildUnits(context: Context, accounts: readonly RecommendAccount[]): Unit[] {
  const sorted = [...accounts]
    .sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0))
    .filter(
      (account, index, all) => index === 0 || all[index - 1]?.accountId !== account.accountId,
    );
  const byGroup = new Map<SlotGroup, RecommendAccount[]>();
  for (const account of sorted) {
    const group = slotGroupOf(account.platform);
    byGroup.set(group, [...(byGroup.get(group) ?? []), account]);
  }
  return [...byGroup.entries()]
    .map(([group, members]): Unit => {
      return {
        group,
        times: context.times[group],
        accounts: members,
        ledgers: members.map((member) => context.ledgers.get(member.accountId) ?? new Ledger()),
      };
    })
    .sort((a, b) => (a.accounts[0]?.accountId ?? '').localeCompare(b.accounts[0]?.accountId ?? ''));
}

function everyAccountNoFit(key: string, units: readonly Unit[], message: string): PlannedPost {
  return {
    key,
    phase: null,
    targetDate: null,
    accounts: units
      .flatMap((unit) => unit.accounts)
      .map((account) => ({ accountId: account.accountId, slots: [], noFit: message }))
      .sort((a, b) => a.accountId.localeCompare(b.accountId)),
  };
}

/** Gives each account of each post a recommended time, and up to `alternatives` others. */
export function planPosts(input: PlanInput): PlannedPost[] {
  const accountIds = new Set(input.posts.flatMap((post) => post.accounts.map((a) => a.accountId)));
  const ledgers = new Map<string, Ledger>([...accountIds].map((id) => [id, new Ledger()]));
  for (const taken of input.taken) {
    const ledger = ledgers.get(taken.accountId);
    if (ledger === undefined || Number.isNaN(taken.at.getTime())) continue;
    ledger.add(taken.at.getTime(), utcToZonedDate(taken.at, input.timeZone));
  }
  const context: Context = {
    nowMs: input.now.getTime(),
    today: utcToZonedDate(input.now, input.timeZone),
    timeZone: input.timeZone,
    times: input.times,
    alternatives: Math.max(0, Math.floor(input.alternatives ?? DEFAULT_ALTERNATIVES)),
    ledgers,
    windowCache: new Map(),
  };

  const prepared = input.posts.map((post, index) => ({
    index,
    post,
    units: buildUnits(context, post.accounts),
  }));
  const results: PlannedPost[] = [];

  // Posts with a planned day first: their day is fixed, so they claim their times before the
  // posts that can move.
  for (const { index, post, units } of prepared) {
    if (post.plannedDate === null) continue;
    results[index] = planFixedPost(context, post.key, units, post.plannedDate);
  }

  const free = prepared.filter(({ post }) => post.plannedDate === null);
  const withAccounts = free.filter(({ units }) => units.length > 0);
  for (const { index, post } of free) {
    if (!withAccounts.some((entry) => entry.index === index)) {
      results[index] = { key: post.key, phase: null, targetDate: null, accounts: [] };
    }
  }
  const failAll = (message: string): void => {
    for (const { index, post, units } of withAccounts) {
      results[index] = everyAccountNoFit(post.key, units, message);
    }
  };

  if (input.period === null) {
    failAll('This post has no planned day and its campaign has no dates.');
  } else {
    const firstDate =
      input.period.startDate > context.today ? input.period.startDate : context.today;
    const dayCount = daysBetween(firstDate, input.period.endDate) + 1;
    if (input.period.endDate < context.today) {
      failAll(`The campaign period ended on ${formatDay(input.period.endDate, true)}.`);
    } else if (dayCount < 1) {
      failAll('The campaign period has no days left.');
    } else {
      const usable = Array.from({ length: dayCount }, (_, offset) => addDays(firstDate, offset));
      const targets = pacedTargets(input.pacing, dayCount, withAccounts.length);
      const pacedPosts = withAccounts
        .map(({ index, post, units }, position): PacedPost => {
          return {
            index,
            post,
            units,
            position,
            target: targets[position] ?? { offset: 0, phase: null },
          };
        })
        .sort((a, b) => a.target.offset - b.target.offset || a.index - b.index);
      // `phases` falls back to even pacing when the period is too short; the reason says so.
      const effectivePacing: Pacing =
        input.pacing === 'phases' && dayCount < MIN_PHASE_DAYS ? 'even' : input.pacing;
      for (const paced of pacedPosts) {
        results[paced.index] = planPacedPost(
          context,
          paced,
          usable,
          withAccounts.length,
          effectivePacing,
        );
      }
    }
  }
  return results;
}
