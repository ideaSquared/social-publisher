import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { MAKE_STANDARD_CONFIRMATION, MAKE_TREND_CONFIRMATION } from '@sp/contracts';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { TextField } from '../components/fields.js';
import { restoreFocus } from '../components/focus.js';
import type { FieldErrors } from '../forms.js';
import type { PostDetailsState } from '../postDetails.js';

type TrendFields = Pick<PostDetailsState, 'trend' | 'trendSound' | 'trendUseBy'>;

/**
 * The "Trend" switch of the composer, with the sound and the use-by date. A trend is posted by
 * hand from the Trends page with the platform's trending sound, never approved or scheduled.
 *
 * On a saved post the switch asks first, and confirming saves the post straight away
 * (`onSwitchConfirmed`), so the post does not sit half switched. A new post just switches.
 */
export function TrendSection({
  value,
  savedTrend,
  isNew,
  switchProblem,
  errors,
  busy,
  onChange,
  onSwitchConfirmed,
}: {
  readonly value: TrendFields;
  /** Whether the saved post is a trend. False for a new post. */
  readonly savedTrend: boolean;
  readonly isNew: boolean;
  /** Why the saved post cannot become a trend, or null. */
  readonly switchProblem: string | null;
  readonly errors: FieldErrors;
  readonly busy: boolean;
  readonly onChange: (patch: Partial<TrendFields>) => void;
  /** Called after the switch is confirmed and applied: the form is to be saved now. */
  readonly onSwitchConfirmed: () => void;
}) {
  const hintId = useId();
  const [asking, setAsking] = useState<'trend' | 'standard' | undefined>(undefined);
  const toggle = useRef<HTMLInputElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    const open = asking !== undefined;
    if (wasAsking.current !== open) {
      if (open) cancel.current?.focus();
      else restoreFocus(toggle.current);
      wasAsking.current = open;
    }
  }, [asking]);

  const blocked = !value.trend && !savedTrend && switchProblem !== null;

  function onToggle(checked: boolean) {
    if (isNew) {
      onChange({ trend: checked });
      return;
    }
    // Switching back to what is saved needs no question.
    if (checked === savedTrend) {
      onChange({ trend: checked });
      return;
    }
    setAsking(checked ? 'trend' : 'standard');
  }

  return (
    <section className="trend-section" aria-labelledby={`${hintId}-heading`}>
      <h2 id={`${hintId}-heading`} className="visually-hidden">
        Trend
      </h2>
      <div className="field">
        <label className="check">
          <input
            ref={toggle}
            type="checkbox"
            role="switch"
            checked={value.trend}
            disabled={blocked || busy || asking !== undefined}
            aria-describedby={hintId}
            onChange={(event) => onToggle(event.target.checked)}
          />
          <span>Trend</span>
        </label>
        <p className="hint" id={hintId}>
          {blocked
            ? switchProblem
            : 'For a trend that needs the platform’s trending sound, which only the TikTok or Instagram app can add. The app never schedules or publishes it: someone downloads it from Trends, adds the sound and uploads it.'}
        </p>
      </div>
      {asking !== undefined && (
        <ConfirmAction
          groupLabel={
            asking === 'trend' ? 'Confirm making this a trend' : 'Confirm making this a normal post'
          }
          question={asking === 'trend' ? MAKE_TREND_CONFIRMATION : MAKE_STANDARD_CONFIRMATION}
          confirmLabel={asking === 'trend' ? 'Make it a trend' : 'Make it a normal post'}
          pending={busy}
          cancelRef={cancel}
          onConfirm={() => {
            onChange({ trend: asking === 'trend' });
            setAsking(undefined);
            onSwitchConfirmed();
          }}
          onCancel={() => setAsking(undefined)}
        />
      )}
      {value.trend && (
        <>
          <TextField
            label="Sound to use (optional)"
            hint="The name of the trending sound, or a link to it. Shown on Trends."
            value={value.trendSound}
            onChange={(trendSound) => onChange({ trendSound })}
            error={errors['trendSound']}
            fieldKey="trendSound"
          />
          <TextField
            label="Use by (optional)"
            hint="The last day the trend is worth posting."
            type="date"
            value={value.trendUseBy}
            onChange={(trendUseBy) => onChange({ trendUseBy })}
            error={errors['trendUseBy']}
            fieldKey="trendUseBy"
          />
          {savedTrend && (
            <p>
              Post it by hand from <Link to="/trends">Trends</Link>.
            </p>
          )}
        </>
      )}
    </section>
  );
}
