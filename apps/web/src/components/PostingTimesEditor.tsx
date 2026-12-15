import { useEffect, useId, useRef, useState } from 'react';
import {
  DEFAULT_POSTING_TIMES,
  MAX_WINDOWS_PER_GROUP,
  SLOT_GROUPS,
  SLOT_GROUP_LABELS,
  WEEKDAY_NAMES,
} from '@sp/contracts';
import type { PostingTimes, PostingTimesByGroup, SlotGroup } from '@sp/contracts';
import type { FieldErrors } from '../forms.js';
import { SelectField, TextField } from './fields.js';

// ---------- The form's values ----------

export interface WindowValues {
  /** Only for React: it keeps a window's inputs with the window when another is removed. */
  readonly key: number;
  readonly days: readonly number[];
  readonly start: string;
  readonly end: string;
  readonly weight: string;
}

export interface GroupValues {
  readonly windows: readonly WindowValues[];
  readonly maxPerDay: string;
  readonly maxPerWeek: string;
  readonly minGapMinutes: string;
}

export type TimesValues = Readonly<Record<SlotGroup, GroupValues>>;

let nextWindowKey = 1;

function groupValuesOf(times: PostingTimes): GroupValues {
  return {
    windows: times.windows.map((window) => ({
      key: nextWindowKey++,
      days: window.days,
      start: window.start,
      end: window.end,
      weight: String(window.weight),
    })),
    maxPerDay: String(times.maxPerDay),
    maxPerWeek: String(times.maxPerWeek),
    minGapMinutes: String(times.minGapMinutes),
  };
}

export function timesValuesOf(times: PostingTimesByGroup): TimesValues {
  return Object.fromEntries(
    SLOT_GROUPS.map((group) => [group, groupValuesOf(times[group])]),
  ) as TimesValues;
}

/** The values as the settings request has them. Text that is not a number stays NaN and fails. */
export function timesRequestOf(values: TimesValues): unknown {
  return Object.fromEntries(
    SLOT_GROUPS.map((group) => {
      const item = values[group];
      return [
        group,
        {
          windows: item.windows.map((window) => ({
            days: window.days,
            start: window.start,
            end: window.end,
            weight: Number(window.weight),
          })),
          maxPerDay: Number(item.maxPerDay),
          maxPerWeek: Number(item.maxPerWeek),
          minGapMinutes: Number(item.minGapMinutes),
        },
      ];
    }),
  );
}

/** Every error key the editor can show, so the form can tell a server error belongs to a field. */
export const POSTING_TIMES_FIELDS: readonly string[] = SLOT_GROUPS.flatMap((group) => [
  `times.${group}`,
  `times.${group}.windows`,
  `times.${group}.maxPerDay`,
  `times.${group}.maxPerWeek`,
  `times.${group}.minGapMinutes`,
  ...Array.from({ length: MAX_WINDOWS_PER_GROUP }, (_, index) =>
    ['days', 'start', 'end', 'weight'].map((field) => `times.${group}.windows.${index}.${field}`),
  ).flat(),
]);

/** "LinkedIn: 4 windows; at most 2 posts a day and 6 a week on one account; at least 240 minutes apart". */
export function summaryOf(label: string, values: GroupValues): string {
  const windows = `${values.windows.length} ${values.windows.length === 1 ? 'window' : 'windows'}`;
  const numbers = [values.maxPerDay, values.maxPerWeek, values.minGapMinutes];
  if (numbers.some((text) => text.trim() === '' || !Number.isFinite(Number(text)))) {
    return `${label}: ${windows}; limits need checking`;
  }
  const day = Number(values.maxPerDay);
  const gap = Number(values.minGapMinutes);
  return `${label}: ${windows}; at most ${day} ${day === 1 ? 'post' : 'posts'} a day and ${Number(values.maxPerWeek)} a week on one account; at least ${gap} ${gap === 1 ? 'minute' : 'minutes'} apart`;
}

// ---------- The editor ----------

const PREFERENCES = [
  { value: '3', label: '3 (strongest)' },
  { value: '2', label: '2' },
  { value: '1', label: '1' },
];

interface Props {
  readonly values: TimesValues;
  /** Gives the new values from the current ones. */
  readonly onChange: (update: (current: TimesValues) => TimesValues) => void;
  readonly errors: FieldErrors;
}

/** Recommended windows and posting limits for each platform group. Nothing is saved here. */
export function PostingTimesEditor({ values, onChange, errors }: Props) {
  return (
    <div className="posting-times">
      {SLOT_GROUPS.map((group) => (
        <GroupFieldset
          key={group}
          group={group}
          values={values[group]}
          errors={errors}
          onChange={(update) =>
            onChange((current) => ({ ...current, [group]: update(current[group]) }))
          }
        />
      ))}
    </div>
  );
}

function GroupFieldset({
  group,
  values,
  errors,
  onChange,
}: {
  readonly group: SlotGroup;
  readonly values: GroupValues;
  readonly errors: FieldErrors;
  readonly onChange: (update: (current: GroupValues) => GroupValues) => void;
}) {
  const label = SLOT_GROUP_LABELS[group];
  const prefix = `times.${group}`;
  const id = useId();
  const addButton = useRef<HTMLButtonElement | null>(null);
  const full = values.windows.length >= MAX_WINDOWS_PER_GROUP;
  const noteId = `${id}-full`;
  const focusAddAfterRender = useRef(false);
  // Closed until the person opens it, and open whenever one of its fields has an error.
  const [userOpen, setUserOpen] = useState(false);
  const hasError = Object.keys(errors).some((key) => key.startsWith(`${prefix}.`));

  // The button may be disabled until the removal has rendered, so focus it after that.
  useEffect(() => {
    if (!focusAddAfterRender.current) return;
    focusAddAfterRender.current = false;
    addButton.current?.focus();
  }, [values.windows.length]);

  function setWindow(key: number, change: Partial<Omit<WindowValues, 'key'>>) {
    onChange((current) => ({
      ...current,
      windows: current.windows.map((window) =>
        window.key === key ? { ...window, ...change } : window,
      ),
    }));
  }

  function addWindow() {
    onChange((current) =>
      current.windows.length >= MAX_WINDOWS_PER_GROUP
        ? current
        : {
            ...current,
            windows: [
              ...current.windows,
              {
                key: nextWindowKey++,
                days: [1, 2, 3, 4, 5],
                start: '09:00',
                end: '10:00',
                weight: '2',
              },
            ],
          },
    );
  }

  function removeWindow(key: number) {
    onChange((current) => ({
      ...current,
      windows: current.windows.filter((window) => window.key !== key),
    }));
    // The removed window had the focus, so move it to a control that is still there.
    focusAddAfterRender.current = true;
  }

  return (
    <details
      className="posting-group-details"
      open={userOpen || hasError}
      onToggle={(event) => setUserOpen(event.currentTarget.open)}
    >
      <summary>{summaryOf(label, values)}</summary>
      <fieldset className="posting-group">
        <legend>{label}</legend>
        <h4 className="posting-heading">Recommended windows</h4>
        {values.windows.length === 0 ? (
          <p className="empty">No recommended windows for {label}.</p>
        ) : (
          <ul className="plain-list window-list">
            {values.windows.map((window, index) => (
              <li key={window.key}>
                <WindowFieldset
                  label={label}
                  number={index + 1}
                  window={window}
                  prefix={`${prefix}.windows.${index}`}
                  errors={errors}
                  onChange={(change) => setWindow(window.key, change)}
                  onRemove={() => removeWindow(window.key)}
                />
              </li>
            ))}
          </ul>
        )}
        {errors[`${prefix}.windows`] !== undefined && (
          <p className="field-error" role="alert">
            <span className="error-prefix">Error: </span>
            {errors[`${prefix}.windows`]}
          </p>
        )}
        <button
          type="button"
          ref={addButton}
          disabled={full}
          aria-describedby={full ? noteId : undefined}
          onClick={addWindow}
        >
          Add a window
        </button>
        {full && (
          <p className="hint" id={noteId}>
            {label} has {MAX_WINDOWS_PER_GROUP} windows, which is the most. Remove one to add
            another.
          </p>
        )}

        <h4 className="posting-heading">Limits</h4>
        <div className="posting-limits">
          <TextField
            label="Most posts a day on one account"
            type="number"
            value={values.maxPerDay}
            onChange={(maxPerDay) => onChange((current) => ({ ...current, maxPerDay }))}
            error={errors[`${prefix}.maxPerDay`]}
          />
          <TextField
            label="Most posts a week on one account (Monday to Sunday)"
            type="number"
            value={values.maxPerWeek}
            onChange={(maxPerWeek) => onChange((current) => ({ ...current, maxPerWeek }))}
            error={errors[`${prefix}.maxPerWeek`]}
          />
          <TextField
            label="Shortest gap between two posts on one account, in minutes"
            type="number"
            value={values.minGapMinutes}
            onChange={(minGapMinutes) => onChange((current) => ({ ...current, minGapMinutes }))}
            error={errors[`${prefix}.minGapMinutes`]}
          />
        </div>

        <button
          type="button"
          onClick={() => onChange(() => groupValuesOf(DEFAULT_POSTING_TIMES[group]))}
        >
          Use the researched defaults for {label}
        </button>
        <p className="hint">This changes the form only. Nothing is saved until you choose Save.</p>
      </fieldset>
    </details>
  );
}

function WindowFieldset({
  label,
  number,
  window,
  prefix,
  errors,
  onChange,
  onRemove,
}: {
  readonly label: string;
  readonly number: number;
  readonly window: WindowValues;
  readonly prefix: string;
  readonly errors: FieldErrors;
  readonly onChange: (change: Partial<Omit<WindowValues, 'key'>>) => void;
  readonly onRemove: () => void;
}) {
  const id = useId();
  const daysError = errors[`${prefix}.days`];
  const daysErrorId = `${id}-days-error`;
  const firstDay = window.days.length > 0 ? Math.min(...window.days) : 1;

  function toggleDay(day: number, checked: boolean) {
    const days = checked ? [...window.days, day] : window.days.filter((item) => item !== day);
    onChange({ days: [...new Set(days)].sort((a, b) => a - b) });
  }

  return (
    <fieldset className="posting-window">
      <legend>
        {label}, window {number}
      </legend>
      <fieldset className="window-days">
        <legend>
          Days for {label}, window {number}
        </legend>
        <div className="day-checks">
          {WEEKDAY_NAMES.map((name, index) => {
            const day = index + 1;
            // The error is tied to the first ticked box, or to Monday when none is ticked.
            const carriesError = daysError !== undefined && day === firstDay;
            return (
              <label key={name} className="check">
                <input
                  type="checkbox"
                  checked={window.days.includes(day)}
                  aria-invalid={carriesError ? true : undefined}
                  aria-describedby={carriesError ? daysErrorId : undefined}
                  onChange={(event) => toggleDay(day, event.target.checked)}
                />
                <span>{name}</span>
              </label>
            );
          })}
        </div>
        {daysError !== undefined && (
          <p className="field-error" id={daysErrorId} role="alert">
            <span className="error-prefix">Error: </span>
            {daysError}
          </p>
        )}
      </fieldset>
      <div className="window-times">
        <TextField
          label="From"
          type="time"
          value={window.start}
          onChange={(start) => onChange({ start })}
          error={errors[`${prefix}.start`]}
        />
        <TextField
          label="To"
          type="time"
          value={window.end}
          onChange={(end) => onChange({ end })}
          error={errors[`${prefix}.end`]}
        />
        <SelectField
          label="Preference"
          value={window.weight}
          onChange={(weight) => onChange({ weight })}
          options={PREFERENCES}
          error={errors[`${prefix}.weight`]}
        />
      </div>
      <button type="button" aria-label={`Remove window ${number} for ${label}`} onClick={onRemove}>
        Remove window
      </button>
    </fieldset>
  );
}
