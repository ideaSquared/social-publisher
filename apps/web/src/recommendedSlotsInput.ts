import { InvalidLocalTimeError, MAX_PLANNED_WEEK, zonedInputToUtc } from '@sp/contracts';
import type { Platform } from '@sp/contracts';
import type { RecommendedSlotsAccount } from './components/RecommendedSlots.js';

/** The instant a "YYYY-MM-DDTHH:mm" field holds in the zone, or null when it is empty or not a time. */
export function inputToIso(input: string, timeZone: string): string | null {
  if (input.trim() === '') return null;
  try {
    return zonedInputToUtc(input, timeZone).toISOString();
  } catch (error) {
    if (error instanceof InvalidLocalTimeError) return null;
    throw error;
  }
}

/** The accounts of a form, with the time each one's field holds. */
export function slotAccountsOf(
  variants: ReadonlyArray<{
    readonly accountId: string;
    readonly platform: Platform;
    readonly handle: string;
    readonly schedule: string;
  }>,
  timeZone: string,
): RecommendedSlotsAccount[] {
  return variants.map((variant) => ({
    accountId: variant.accountId,
    platform: variant.platform,
    label: variant.handle,
    currentAt: inputToIso(variant.schedule, timeZone),
  }));
}

interface PlanFields {
  readonly campaignId: string;
  readonly plan: 'none' | 'week' | 'date';
  readonly week: string;
  readonly weekday: string;
  readonly date: string;
}

function whole(text: string, min: number, max: number): number | null {
  const value = Number(text);
  return text.trim() !== '' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

/**
 * The campaign and plan of a post's Details as the recommended-times request has them.
 * `plannedOn` is the calendar date the saved plan falls on; it is only used while the week and
 * weekday are still the saved ones.
 */
export function planFieldsOf(
  details: PlanFields,
  saved: PlanFields,
  plannedOn: string | null,
): {
  readonly campaignId: string | null;
  readonly plannedWeek: number | null;
  readonly plannedWeekday: number | null;
  readonly plannedDate: string | null;
  readonly plannedDay: string | null;
} {
  const week = details.plan === 'week' ? whole(details.week, 1, MAX_PLANNED_WEEK) : null;
  const weekday = details.plan === 'week' ? whole(details.weekday, 1, 7) : null;
  const date = details.plan === 'date' && details.date !== '' ? details.date : null;
  const unchanged =
    details.plan === saved.plan && details.week === saved.week && details.weekday === saved.weekday;
  return {
    campaignId: details.campaignId === '' ? null : details.campaignId,
    plannedWeek: week !== null && weekday !== null ? week : null,
    plannedWeekday: week !== null && weekday !== null ? weekday : null,
    plannedDate: date,
    plannedDay: date ?? (week !== null && unchanged ? plannedOn : null),
  };
}
