import { useCallback, useId, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  SLOT_GROUPS,
  SLOT_GROUP_LABELS,
  WEEKDAY_NAMES,
  addDays,
  dayInPlan,
  scheduleSettingsRequestSchema,
  slotWallTime,
  utcToZonedDate,
  utcToZonedInput,
  wallTimeToInstant,
} from '@sp/contracts';
import type {
  ScheduleSettings,
  ScheduleSettingsDto,
  ScheduleSettingsRequest,
  SlotGroup,
} from '@sp/contracts';
import { getScheduleSettings, saveScheduleSettings } from '../api/client.js';
import { FormError, TextField, useFocusFirstError } from '../components/fields.js';
import { useWorkspace } from '../components/WorkspaceData.js';
import { formatDay } from '../format.js';
import { useFormState } from '../forms.js';
import type { FieldErrors } from '../forms.js';
import { useDocumentTitle, useResource } from '../hooks.js';

interface Values {
  readonly week1Start: string;
  readonly breakStart: string;
  readonly breakWeeks: string;
  readonly slots: Readonly<Record<SlotGroup, { readonly firstTime: string; readonly gap: string }>>;
}

function valuesOf(settings: ScheduleSettingsDto): Values {
  return {
    week1Start: settings.week1Start ?? '',
    breakStart: settings.breakStart ?? '',
    breakWeeks: settings.breakWeeks === 0 ? '' : String(settings.breakWeeks),
    slots: Object.fromEntries(
      SLOT_GROUPS.map((group) => [
        group,
        {
          firstTime: settings.slots[group].firstTime,
          gap: String(settings.slots[group].gapMinutes),
        },
      ]),
    ) as Values['slots'],
  };
}

/** The form as a request, for checking and sending. Numbers that are not numbers stay NaN and fail. */
function requestOf(values: Values): unknown {
  return {
    week1Start: values.week1Start,
    breakStart: values.breakStart === '' ? null : values.breakStart,
    breakWeeks: values.breakWeeks.trim() === '' ? 0 : Number(values.breakWeeks),
    slots: Object.fromEntries(
      SLOT_GROUPS.map((group) => [
        group,
        {
          firstTime: values.slots[group].firstTime,
          gapMinutes: Number(values.slots[group].gap),
        },
      ]),
    ),
  };
}

function toErrors(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.map(String).join('.');
    errors[key] ??= issue.message;
  }
  return errors;
}

const KNOWN = [
  'week1Start',
  'breakStart',
  'breakWeeks',
  ...SLOT_GROUPS.flatMap((group) => [`slots.${group}.firstTime`, `slots.${group}.gapMinutes`]),
];

/** The Schedule tab: the rules a post's time is worked out from. For people who manage the workspace. */
export function ScheduleSettingsPage() {
  const { workspace } = useWorkspace();
  useDocumentTitle(`Schedule - ${workspace.name}`);
  if (!workspace.canManage) {
    return (
      <>
        <h2>Schedule</h2>
        <p>You do not have permission to see or change this venture&apos;s schedule.</p>
      </>
    );
  }
  return <LoadedSchedule />;
}

function LoadedSchedule() {
  const { workspace } = useWorkspace();
  const { state } = useResource(
    useCallback((signal: AbortSignal) => getScheduleSettings(workspace.id, signal), [workspace.id]),
  );
  if (state.status === 'loading') return <p role="status">Loading the schedule settings.</p>;
  if (state.status === 'error') {
    return (
      <>
        <h2>Schedule</h2>
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      </>
    );
  }
  return <ScheduleForm initial={state.data} />;
}

function ScheduleForm({ initial }: { readonly initial: ScheduleSettingsDto }) {
  const { workspace } = useWorkspace();
  const [values, setValues] = useState<Values>(() => valuesOf(initial));
  const [saved, setSaved] = useState(initial.saved);
  const form = useFormState(KNOWN);
  const formRef = useFocusFirstError(form.errors);

  function setSlot(group: SlotGroup, key: 'firstTime' | 'gap', value: string) {
    setSaved(false);
    setValues((current) => ({
      ...current,
      slots: { ...current.slots, [group]: { ...current.slots[group], [key]: value } },
    }));
  }

  function validate(): { data: ScheduleSettingsRequest } | { errors: FieldErrors } {
    const parsed = scheduleSettingsRequestSchema.safeParse(requestOf(values));
    if (parsed.success) return { data: parsed.data };
    const errors = toErrors(parsed.error.issues);
    if (values.week1Start === '') errors['week1Start'] = 'Enter the Monday week 1 starts on.';
    return { errors };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await form.submit({
      validate,
      send: async (data) => {
        const result = await saveScheduleSettings(workspace.id, data);
        setValues(valuesOf(result));
      },
    });
    if (ok) setSaved(true);
  }

  const parsed = useMemo(
    () => scheduleSettingsRequestSchema.safeParse(requestOf(values)),
    [values],
  );

  return (
    <>
      <h2>Schedule</h2>
      <section aria-labelledby="schedule-how-heading">
        <h3 id="schedule-how-heading">How times are worked out</h3>
        <ul>
          <li>
            A post can be planned for a week and a weekday, such as Week 3 · Tue. Week 1 starts on
            the Monday below, and the weekday is counted from that Monday.
          </li>
          <li>
            The break is a run of whole weeks with no posts. Every planned day on or after the break
            start moves later by the length of the break. A fixed date is never moved.
          </li>
          <li>
            Each platform has a time for the first post of a day. Each further post on the same day
            goes out one gap later. Facebook and Instagram share one slot, so a post going to both
            gets the same time on both.
          </li>
          <li>
            Times are in this venture&apos;s time zone, {workspace.timezone}, including when the
            clocks change. You can still change any post&apos;s time by hand.
          </li>
        </ul>
      </section>

      <form
        noValidate
        ref={formRef}
        aria-label="Schedule settings"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <FormError errors={form.errors} />
        <TextField
          label="Week 1 starts on"
          hint="A Monday."
          type="date"
          value={values.week1Start}
          onChange={(week1Start) => {
            setSaved(false);
            setValues((current) => ({ ...current, week1Start }));
          }}
          error={form.errors['week1Start']}
        />
        <TextField
          label="Break starts on (optional)"
          hint="A Monday. Leave empty for no break."
          type="date"
          value={values.breakStart}
          onChange={(breakStart) => {
            setSaved(false);
            setValues((current) => ({ ...current, breakStart }));
          }}
          error={form.errors['breakStart']}
        />
        <TextField
          label="Break length in weeks (optional)"
          type="number"
          value={values.breakWeeks}
          onChange={(breakWeeks) => {
            setSaved(false);
            setValues((current) => ({ ...current, breakWeeks }));
          }}
          error={form.errors['breakWeeks']}
        />

        <div className="table-scroll" role="region" aria-label="Slot rules table" tabIndex={0}>
          <table className="slot-table">
            <caption>Daily slots for each platform</caption>
            <thead>
              <tr>
                <th scope="col">Platform</th>
                <th scope="col">First post of the day</th>
                <th scope="col">Gap before the next post, in minutes</th>
              </tr>
            </thead>
            <tbody>
              {SLOT_GROUPS.map((group) => (
                <SlotRow
                  key={group}
                  group={group}
                  firstTime={values.slots[group].firstTime}
                  gap={values.slots[group].gap}
                  errors={form.errors}
                  onChange={(key, value) => setSlot(group, key, value)}
                />
              ))}
            </tbody>
          </table>
        </div>

        {saved && <p role="status">Schedule settings saved.</p>}
        <button type="submit" className="secondary" disabled={form.pending}>
          Save schedule settings
        </button>
      </form>

      <SlotPreview timeZone={workspace.timezone} settings={parsed.success ? parsed.data : null} />
    </>
  );
}

function SlotRow({
  group,
  firstTime,
  gap,
  errors,
  onChange,
}: {
  readonly group: SlotGroup;
  readonly firstTime: string;
  readonly gap: string;
  readonly errors: FieldErrors;
  readonly onChange: (key: 'firstTime' | 'gap', value: string) => void;
}) {
  const id = useId();
  const timeError = errors[`slots.${group}.firstTime`];
  const gapError = errors[`slots.${group}.gapMinutes`];
  return (
    <tr>
      <th scope="row">{SLOT_GROUP_LABELS[group]}</th>
      <td>
        <label className="visually-hidden" htmlFor={`${id}-time`}>
          {SLOT_GROUP_LABELS[group]}: first post of the day
        </label>
        <input
          id={`${id}-time`}
          type="time"
          value={firstTime}
          aria-invalid={timeError !== undefined ? true : undefined}
          aria-describedby={timeError !== undefined ? `${id}-time-error` : undefined}
          onChange={(event) => onChange('firstTime', event.target.value)}
        />
        {timeError !== undefined && (
          <p className="field-error" id={`${id}-time-error`} role="alert">
            <span className="error-prefix">Error: </span>
            {timeError}
          </p>
        )}
      </td>
      <td>
        <label className="visually-hidden" htmlFor={`${id}-gap`}>
          {SLOT_GROUP_LABELS[group]}: gap in minutes
        </label>
        <input
          id={`${id}-gap`}
          type="number"
          value={gap}
          aria-invalid={gapError !== undefined ? true : undefined}
          aria-describedby={gapError !== undefined ? `${id}-gap-error` : undefined}
          onChange={(event) => onChange('gap', event.target.value)}
        />
        {gapError !== undefined && (
          <p className="field-error" id={`${id}-gap-error`} role="alert">
            <span className="error-prefix">Error: </span>
            {gapError}
          </p>
        )}
      </td>
    </tr>
  );
}

const PREVIEW_DAYS = 3;
const PREVIEW_PLACES = 3;

/** The next few days and the times the settings give each platform on them, as they stand in the form. */
function SlotPreview({
  settings,
  timeZone,
}: {
  readonly settings: ScheduleSettingsRequest | null;
  readonly timeZone: string;
}) {
  const today = utcToZonedDate(new Date(), timeZone);
  return (
    <section aria-labelledby="schedule-preview-heading" className="slot-preview">
      <h3 id="schedule-preview-heading">Preview of the next slots</h3>
      {settings === null ? (
        <p>Fix the settings above to see a preview.</p>
      ) : (
        <PreviewTable settings={settings} today={today} timeZone={timeZone} />
      )}
    </section>
  );
}

function PreviewTable({
  settings,
  today,
  timeZone,
}: {
  readonly settings: ScheduleSettingsRequest;
  readonly today: string;
  readonly timeZone: string;
}) {
  const plan: ScheduleSettings = {
    week1Start: settings.week1Start,
    breakStart: settings.breakStart,
    breakWeeks: settings.breakWeeks,
    slots: settings.slots,
  };
  const days = Array.from({ length: PREVIEW_DAYS }, (_, index) => addDays(today, index));
  return (
    <div className="table-scroll" role="region" aria-label="Slots preview table" tabIndex={0}>
      <table className="slot-table">
        <caption>
          The first {PREVIEW_PLACES} places in each platform&apos;s day, in {timeZone} time, for the
          next {PREVIEW_DAYS} days
        </caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Plan</th>
            <th scope="col">Platform</th>
            <th scope="col">Times</th>
          </tr>
        </thead>
        <tbody>
          {days.flatMap((day) => {
            const inPlan = dayInPlan(day, plan);
            const label =
              inPlan.kind === 'week'
                ? `Week ${inPlan.week} · ${WEEKDAY_NAMES[inPlan.weekday - 1] ?? ''}`
                : inPlan.kind === 'break'
                  ? 'Break'
                  : 'Before week 1';
            return SLOT_GROUPS.map((group) => {
              const times = Array.from({ length: PREVIEW_PLACES }, (_, position) => {
                const wall = slotWallTime(day, plan.slots[group], position);
                const instant = wallTimeToInstant(wall.date, wall.time, timeZone);
                const local = utcToZonedInput(instant, timeZone);
                return local.slice(0, 10) === day ? local.slice(11) : `${local.slice(11)} next day`;
              });
              return (
                <tr key={`${day}-${group}`}>
                  <th scope="row">{formatDay(day)}</th>
                  <td>{label}</td>
                  <td>{SLOT_GROUP_LABELS[group]}</td>
                  <td>{inPlan.kind === 'week' ? times.join(', ') : 'No posts'}</td>
                </tr>
              );
            });
          })}
        </tbody>
      </table>
    </div>
  );
}
