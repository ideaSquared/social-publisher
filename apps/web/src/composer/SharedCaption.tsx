import { useId } from 'react';
import type { Platform } from '@sp/contracts';
import { TextAreaField } from '../components/fields.js';
import { captionCounts, describeCount, overLimitSentence } from './model.js';

/**
 * One caption for every account without its own. Under it, one line with the length against
 * the limit of each platform the caption goes to, and a sentence for each platform it is too
 * long for.
 */
export function SharedCaption({
  value,
  platforms,
  error,
  onChange,
}: {
  readonly value: string;
  /** The platforms of the accounts that use this caption. */
  readonly platforms: readonly Platform[];
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  const counterId = useId();
  const counts = captionCounts(value, platforms);
  return (
    <div className="shared-step">
      <TextAreaField
        label="Caption (all accounts)"
        rows={6}
        value={value}
        onChange={onChange}
        error={error}
        describedById={counterId}
        fieldKey="shared-caption"
      />
      <div id={counterId}>
        {counts.length === 0 ? (
          <p className="meta">Choose an account to see the limit of its platform.</p>
        ) : (
          <p className="meta caption-counts">
            {counts.map((count, index) => (
              <span
                key={count.platform}
                className={count.over || count.hashtags?.over === true ? 'over-limit' : undefined}
              >
                {describeCount(count)}
                {index < counts.length - 1 ? '. ' : '.'}
              </span>
            ))}
          </p>
        )}
        {counts
          .filter((count) => count.over)
          .map((count) => (
            <p key={count.platform} className="limit-problem">
              <span className="error-prefix">Over the limit: </span>
              {overLimitSentence(count, true)}
            </p>
          ))}
      </div>
    </div>
  );
}
