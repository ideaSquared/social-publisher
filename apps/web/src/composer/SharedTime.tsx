import { useId } from 'react';
import { BY_HAND_FORMAT_NOTICE } from '@sp/contracts';
import { TextField } from '../components/fields.js';

export type TimeMode = 'none' | 'set';

/**
 * When the post goes out, for every account without its own time: no time yet (a draft) or one
 * date and time. The time zone is stated once. Quick-fill buttons only fill the field.
 */
export function SharedTime({
  mode,
  value,
  timeZone,
  held,
  error,
  onMode,
  onChange,
  byHandNames,
  formatNotice,
  children,
}: {
  readonly mode: TimeMode;
  readonly value: string;
  readonly timeZone: string;
  /** The post waits for approval, so the time is a plan and nothing is scheduled. */
  readonly held: boolean;
  readonly error: string | undefined;
  readonly onMode: (mode: TimeMode) => void;
  readonly onChange: (value: string) => void;
  /** Accounts a person posts to by hand, by name, so the time can say what it does for them. */
  readonly byHandNames: readonly string[];
  /** The post's format is posted by hand whatever the account. */
  readonly formatNotice: boolean;
  /** The recommended times, shown with the field they fill. */
  readonly children?: React.ReactNode;
}) {
  const name = useId();
  return (
    <fieldset className="shared-time">
      <legend>When (all accounts)</legend>
      <p className="hint">
        All times are {timeZone} time.
        {held
          ? ' Nothing is scheduled until the post is approved. A time here is kept as a plan.'
          : ''}
      </p>
      <label className="check">
        <input type="radio" name={name} checked={mode === 'none'} onChange={() => onMode('none')} />
        <span>No time yet (saved as a draft)</span>
      </label>
      <label className="check">
        <input type="radio" name={name} checked={mode === 'set'} onChange={() => onMode('set')} />
        <span>At a set time</span>
      </label>
      {mode === 'set' && (
        <>
          <TextField
            label={held ? 'Planned date and time' : 'Date and time'}
            type="datetime-local"
            value={value}
            onChange={onChange}
            error={error}
            fieldKey="shared-time"
          />
        </>
      )}
      {formatNotice && (
        <p className="notice" role="note">
          {BY_HAND_FORMAT_NOTICE}
        </p>
      )}
      {byHandNames.map((name) => (
        <p key={name} className="meta">
          {name} is posted by hand. At its time the post becomes ready to post. The app does not
          post it for you.
        </p>
      ))}
      {children}
    </fieldset>
  );
}
