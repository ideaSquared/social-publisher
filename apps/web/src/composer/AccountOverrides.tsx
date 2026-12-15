import { useEffect, useId, useRef, useState } from 'react';
import {
  PLATFORM_RULES,
  formatPlatformAccount,
  schedulingProblems,
  variantPublishMode,
} from '@sp/contracts';
import type { MediaAssetDto, PostFormat, VideoFacts } from '@sp/contracts';
import { TextAreaField, TextField } from '../components/fields.js';
import type { FieldErrors } from '../forms.js';
import { captionCounts, captionOf, describeCount, overLimitSentence, scheduleOf } from './model.js';
import type { AccountForm } from './model.js';

interface Props {
  /** Only the accounts that can be changed, each with its index in the whole form. */
  readonly entries: ReadonlyArray<{ readonly account: AccountForm; readonly index: number }>;
  readonly sharedCaption: string;
  readonly sharedSchedule: string;
  readonly timeZone: string;
  readonly held: boolean;
  /** True for a trend post: it has no times, so only the captions can be changed here. */
  readonly noTimes?: boolean;
  readonly media: readonly MediaAssetDto[];
  /** The post's stored video, if it has one. Then `media` is empty. */
  readonly video: VideoFacts | null;
  readonly format: PostFormat | null;
  readonly errors: FieldErrors;
  /** Names of the accounts the disclosure must show, because their caption is too long or refused. */
  readonly attention: readonly string[];
  readonly onOwnCaption: (accountId: string, value: string | null) => void;
  readonly onOwnSchedule: (accountId: string, value: string | null) => void;
  readonly onActivate: (accountId: string) => void;
}

/**
 * "Change the caption or time for one account". It opens by itself when an account has an
 * override, or its caption is over the limit of its platform, or its field has an error.
 */
export function AccountOverrides({
  entries,
  sharedCaption,
  sharedSchedule,
  timeZone,
  held,
  noTimes = false,
  media,
  video,
  format,
  errors,
  attention,
  onOwnCaption,
  onOwnSchedule,
  onActivate,
}: Props) {
  const [userOpen, setUserOpen] = useState(false);
  const focusKey = useRef<string | undefined>(undefined);
  const box = useRef<HTMLDivElement | null>(null);
  const hasOverride = entries.some(
    ({ account }) => account.ownCaption !== null || account.ownSchedule !== null,
  );
  const hasError = entries.some(
    ({ index }) =>
      errors[`variants.${index}`] !== undefined ||
      errors[`variants.${index}.caption`] !== undefined ||
      errors[`variants.${index}.scheduledAt`] !== undefined,
  );
  const forced = hasOverride || hasError || attention.length > 0;

  // After a change of override, focus goes to the control that now stands in its place.
  useEffect(() => {
    const key = focusKey.current;
    if (key === undefined) return;
    focusKey.current = undefined;
    box.current?.querySelector<HTMLElement>(`[data-focus="${key}"]`)?.focus();
  });

  if (entries.length === 0) return null;
  return (
    <details
      className="overrides"
      open={userOpen || forced}
      onToggle={(event) => setUserOpen(event.currentTarget.open)}
    >
      <summary>
        {noTimes
          ? 'Change the caption for one account'
          : 'Change the caption or time for one account'}
        {attention.length > 0 && ` (${attention.join(', ')}: caption over the limit)`}
      </summary>
      <div ref={box} className="overrides-body">
        <ul className="plain-list">
          {entries.map(({ account, index }) => (
            <OverrideRow
              key={account.accountId}
              account={account}
              index={index}
              sharedCaption={sharedCaption}
              sharedSchedule={sharedSchedule}
              timeZone={timeZone}
              held={held}
              noTimes={noTimes}
              media={media}
              video={video}
              format={format}
              errors={errors}
              onOwnCaption={(value) => {
                onOwnCaption(account.accountId, value);
                focusKey.current = `${account.accountId}:${value === null ? 'caption-button' : 'caption'}`;
              }}
              onOwnSchedule={(value) => {
                onOwnSchedule(account.accountId, value);
                focusKey.current = `${account.accountId}:${value === null ? 'time-button' : 'time'}`;
              }}
              onActivate={() => onActivate(account.accountId)}
            />
          ))}
        </ul>
      </div>
    </details>
  );
}

function OverrideRow({
  account,
  index,
  sharedCaption,
  sharedSchedule,
  timeZone,
  held,
  noTimes,
  media,
  video,
  format,
  errors,
  onOwnCaption,
  onOwnSchedule,
  onActivate,
}: Omit<Props, 'entries' | 'attention' | 'onActivate' | 'onOwnCaption' | 'onOwnSchedule'> & {
  readonly account: AccountForm;
  readonly index: number;
  readonly onOwnCaption: (value: string | null) => void;
  readonly onOwnSchedule: (value: string | null) => void;
  readonly onActivate: () => void;
}) {
  const id = useId();
  const problemsId = `${id}-problems`;
  const rules = PLATFORM_RULES[account.platform];
  const caption = captionOf(account, sharedCaption);
  const schedule = scheduleOf(account, sharedSchedule);
  const scheduling = schedule.trim() !== '';
  const problems = schedulingProblems(account.platform, { caption }, media, format, {
    video,
    publishMode: variantPublishMode(
      account.publishMode,
      format,
      account.platform,
      media.length,
      video !== null,
    ),
  });
  const [count] = captionCounts(caption, [account.platform]);
  const reasons = errors[`variants.${index}`]?.split('\n');
  const key = account.accountId;
  return (
    <li>
      <fieldset
        className="override"
        data-field-key={`account:${key}`}
        tabIndex={-1}
        onFocus={onActivate}
      >
        <legend>
          {formatPlatformAccount(account.platform, account.handle)}:{' '}
          {noTimes ? 'own caption' : 'own caption and time'}
          {account.ownCaption !== null && <span className="own-mark">Own caption</span>}
          {account.ownSchedule !== null && <span className="own-mark">Own time</span>}
        </legend>
        {reasons !== undefined && (
          <div className="field-error" role="alert">
            <p>
              <span className="error-prefix">Error: </span>
              This post cannot be scheduled for this account:
            </p>
            <ul>
              {reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        )}
        {count !== undefined && count.over && (
          <p className="limit-problem">
            <span className="error-prefix">Over the limit: </span>
            {overLimitSentence(count, account.ownCaption === null)}
          </p>
        )}
        {account.ownCaption === null ? (
          <p>
            <button
              type="button"
              data-focus={`${key}:caption-button`}
              onClick={() => onOwnCaption(sharedCaption)}
            >
              Use its own caption
            </button>
          </p>
        ) : (
          <>
            <TextAreaField
              label={`Caption for ${rules.label} (this account only)`}
              rows={5}
              value={account.ownCaption}
              onChange={(value) => onOwnCaption(value)}
              error={errors[`variants.${index}.caption`]}
              describedById={`${id}-count`}
              fieldKey={`own-caption:${key}`}
            />
            <p className="meta" id={`${id}-count`}>
              {count === undefined ? '' : describeCount(count)}
            </p>
            <p>
              <button type="button" onClick={() => onOwnCaption(null)}>
                Use the shared caption
              </button>
            </p>
          </>
        )}
        {noTimes ? null : account.ownSchedule === null ? (
          <p>
            <button
              type="button"
              data-focus={`${key}:time-button`}
              onClick={() => onOwnSchedule(sharedSchedule)}
            >
              Use its own time
            </button>
          </p>
        ) : (
          <>
            <TextField
              label={`${held ? 'Planned date and time' : 'Date and time'} for this account (${timeZone} time)`}
              hint="Leave empty to keep this account as a draft."
              type="datetime-local"
              value={account.ownSchedule}
              onChange={(value) => onOwnSchedule(value)}
              error={errors[`variants.${index}.scheduledAt`]}
              fieldKey={`own-time:${key}`}
              {...(problems.length > 0 ? { describedById: problemsId } : {})}
            />
            <p>
              <button type="button" onClick={() => onOwnSchedule(null)}>
                Use the shared time
              </button>
            </p>
          </>
        )}
        {!noTimes && problems.length > 0 && (
          <div id={problemsId} className={scheduling && !held ? 'field-error' : 'meta'}>
            <p>
              {scheduling && !held ? (
                <>
                  <span className="error-prefix">Error: </span>
                  This cannot be scheduled yet:
                </>
              ) : (
                'This cannot be scheduled until these are fixed:'
              )}
            </p>
            <ul>
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        )}
      </fieldset>
    </li>
  );
}
