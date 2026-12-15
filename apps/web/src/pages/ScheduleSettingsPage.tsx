import { useCallback, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  WEEKDAY_NAMES,
  addDays,
  dayInPlan,
  scheduleSettingsRequestSchema,
  utcToZonedDate,
} from '@sp/contracts';
import type { PlanCalendar, ScheduleSettingsDto, ScheduleSettingsRequest } from '@sp/contracts';
import { getScheduleSettings, saveScheduleSettings } from '../api/client.js';
import { FormError, TextField, useFocusFirstError } from '../components/fields.js';
import {
  POSTING_TIMES_FIELDS,
  PostingTimesEditor,
  timesRequestOf,
  timesValuesOf,
} from '../components/PostingTimesEditor.js';
import type { TimesValues } from '../components/PostingTimesEditor.js';
import { SettingsPlanPreview } from '../components/SettingsPlanPreview.js';
import { useWorkspace } from '../components/WorkspaceData.js';
import { formatDay } from '../format.js';
import { useFormState } from '../forms.js';
import type { FieldErrors } from '../forms.js';
import { useDocumentTitle, useResource } from '../hooks.js';

interface Values {
  readonly week1Start: string;
  readonly breakStart: string;
  readonly breakWeeks: string;
  readonly times: TimesValues;
}

function valuesOf(settings: ScheduleSettingsDto): Values {
  return {
    week1Start: settings.week1Start ?? '',
    breakStart: settings.breakStart ?? '',
    breakWeeks: settings.breakWeeks === 0 ? '' : String(settings.breakWeeks),
    times: timesValuesOf(settings.times),
  };
}

/** The form as a request, for checking and sending. Numbers that are not numbers stay NaN and fail. */
function requestOf(values: Values): unknown {
  return {
    week1Start: values.week1Start,
    breakStart: values.breakStart === '' ? null : values.breakStart,
    breakWeeks: values.breakWeeks.trim() === '' ? 0 : Number(values.breakWeeks),
    times: timesRequestOf(values.times),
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

const KNOWN = ['week1Start', 'breakStart', 'breakWeeks', ...POSTING_TIMES_FIELDS];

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

const TIMES_SOURCE_TEXT: Readonly<Record<ScheduleSettingsDto['timesSource'], string>> = {
  defaults:
    'These are the defaults from published studies. They are starting points, not facts about your audience. The sources and their limits are in docs/POSTING-TIMES.md.',
  previous_settings:
    "These windows were made from your earlier first time and gap, so your times stay in charge. You can replace any platform's windows with the researched defaults.",
  saved: 'These are the times you saved.',
};

function ScheduleForm({ initial }: { readonly initial: ScheduleSettingsDto }) {
  const { workspace } = useWorkspace();
  const [values, setValues] = useState<Values>(() => valuesOf(initial));
  const [timesSource, setTimesSource] = useState(initial.timesSource);
  const [justSaved, setJustSaved] = useState(false);
  const form = useFormState(KNOWN);
  const formRef = useFocusFirstError(form.errors);

  function validate(): { data: ScheduleSettingsRequest } | { errors: FieldErrors } {
    const parsed = scheduleSettingsRequestSchema.safeParse(requestOf(values));
    if (parsed.success) return { data: parsed.data };
    const errors = toErrors(parsed.error.issues);
    if (values.week1Start === '') errors['week1Start'] = 'Enter the Monday week 1 starts on.';
    return { errors };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setJustSaved(false);
    const ok = await form.submit({
      validate,
      send: async (data) => {
        const result = await saveScheduleSettings(workspace.id, data);
        setValues(valuesOf(result));
        setTimesSource(result.timesSource);
      },
    });
    if (ok) setJustSaved(true);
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
            The planned week and weekday decide the day. The recommended windows decide the time on
            that day: the app prefers the window with the strongest preference and keeps to the
            limits for posts a day, posts a week and the gap between posts on one account. A post
            with no planned day, in a campaign that has dates, is given a day by the campaign&apos;s
            pacing. Facebook and Instagram share one set of windows, so a post going to both gets
            the same time on both.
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
            setJustSaved(false);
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
            setJustSaved(false);
            setValues((current) => ({ ...current, breakStart }));
          }}
          error={form.errors['breakStart']}
        />
        <TextField
          label="Break length in weeks (optional)"
          type="number"
          value={values.breakWeeks}
          onChange={(breakWeeks) => {
            setJustSaved(false);
            setValues((current) => ({ ...current, breakWeeks }));
          }}
          error={form.errors['breakWeeks']}
        />

        <section aria-labelledby="posting-times-heading" className="posting-times-section">
          <h3 id="posting-times-heading">Recommended times for each platform</h3>
          <p>{TIMES_SOURCE_TEXT[timesSource]}</p>
          <PostingTimesEditor
            values={values.times}
            errors={form.errors}
            onChange={(update) => {
              setJustSaved(false);
              setValues((current) => ({ ...current, times: update(current.times) }));
            }}
          />
        </section>

        {justSaved && (
          <p role="status">
            Saved. No post&apos;s time was changed. Times that were already calculated, typed by
            hand, approved or scheduled stay as they are.
          </p>
        )}
        <button type="submit" className="secondary" disabled={form.pending}>
          Save schedule settings
        </button>
      </form>

      {/* Outside the form, so Enter in a time field of the preview does not save the settings. */}
      {justSaved && <SettingsPlanPreview workspaceId={workspace.id} canManage />}

      <PlanDays timeZone={workspace.timezone} settings={parsed.success ? parsed.data : null} />
    </>
  );
}

const PREVIEW_DAYS = 3;

/** The next few days and which week and weekday of the plan each is, as the form stands. */
function PlanDays({
  settings,
  timeZone,
}: {
  readonly settings: ScheduleSettingsRequest | null;
  readonly timeZone: string;
}) {
  const today = utcToZonedDate(new Date(), timeZone);
  return (
    <section aria-labelledby="schedule-preview-heading" className="slot-preview">
      <h3 id="schedule-preview-heading">Preview of the next days</h3>
      {settings === null ? (
        <p>Fix the settings above to see a preview.</p>
      ) : (
        <PlanDaysTable settings={settings} today={today} timeZone={timeZone} />
      )}
    </section>
  );
}

function PlanDaysTable({
  settings,
  today,
  timeZone,
}: {
  readonly settings: ScheduleSettingsRequest;
  readonly today: string;
  readonly timeZone: string;
}) {
  const plan: PlanCalendar = {
    week1Start: settings.week1Start,
    breakStart: settings.breakStart,
    breakWeeks: settings.breakWeeks,
  };
  const days = Array.from({ length: PREVIEW_DAYS }, (_, index) => addDays(today, index));
  return (
    <div className="table-scroll" role="region" aria-label="Plan days table" tabIndex={0}>
      <table className="slot-table">
        <caption>
          Which week and weekday of the plan the next {PREVIEW_DAYS} days are, in {timeZone} time
        </caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Plan</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => {
            const inPlan = dayInPlan(day, plan);
            const label =
              inPlan.kind === 'week'
                ? `Week ${inPlan.week} · ${WEEKDAY_NAMES[inPlan.weekday - 1] ?? ''}`
                : inPlan.kind === 'break'
                  ? 'Break'
                  : 'Before week 1';
            return (
              <tr key={day}>
                <th scope="row">{formatDay(day)}</th>
                <td>{label}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
