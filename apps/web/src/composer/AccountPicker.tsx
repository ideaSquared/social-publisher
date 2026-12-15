import { Link } from 'react-router';
import { formatAccountWithPlatform, variantPublishMode } from '@sp/contracts';
import type { PostFormat, SocialAccountDto } from '@sp/contracts';
import { VARIANT_STATUS_LABELS } from '../format.js';
import type { AccountForm } from './model.js';

/**
 * The brand's accounts as ticks in a compact grid, with "Select all", "Select none" and a count.
 * An account that has its own caption or time says so on its tick. A locked account stays
 * ticked and cannot be removed.
 */
export function AccountPicker({
  brandId,
  brandAccounts,
  accounts,
  format,
  imageCount,
  hasVideo,
  workspaceId,
  workspaceName,
  onToggle,
  onSelectAll,
  onSelectNone,
}: {
  readonly brandId: string;
  readonly brandAccounts: readonly SocialAccountDto[];
  readonly accounts: readonly AccountForm[];
  readonly format: PostFormat | null;
  /** How many images the post has, which decides whether the app can send it to an account. */
  readonly imageCount: number;
  /** True when the post holds a video, which the app sends as a reel where it can. */
  readonly hasVideo: boolean;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly onToggle: (account: SocialAccountDto, ticked: boolean) => void;
  readonly onSelectAll: () => void;
  readonly onSelectNone: () => void;
}) {
  const selectedCount = brandAccounts.filter((account) =>
    accounts.some((item) => item.accountId === account.id),
  ).length;
  return (
    <fieldset className="accounts-picker">
      <legend>Accounts</legend>
      {brandId === '' ? (
        <p>Choose a brand to see its accounts.</p>
      ) : brandAccounts.length === 0 ? (
        <p>
          This brand has no social accounts. Add one on the{' '}
          <Link to={`/ventures/${encodeURIComponent(workspaceId)}`}>page of {workspaceName}</Link>.
        </p>
      ) : (
        <>
          <div className="picker-head">
            <p className="meta" aria-live="polite">
              {selectedCount} of {brandAccounts.length} selected
            </p>
            <div className="actions">
              <button type="button" className="sm" onClick={onSelectAll}>
                Select all
              </button>
              <button type="button" className="sm" onClick={onSelectNone}>
                Select none
              </button>
            </div>
          </div>
          <div className="account-grid">
            {brandAccounts.map((account) => {
              const item = accounts.find((entry) => entry.accountId === account.id);
              const locked = item?.locked !== undefined;
              const mode = variantPublishMode(
                account.publishMode,
                format,
                account.platform,
                imageCount,
                hasVideo,
              );
              const marks = [
                item?.ownCaption != null ? 'Own caption' : '',
                item?.ownSchedule != null ? 'Own time' : '',
              ].filter(Boolean);
              return (
                <label key={account.id} className="check account-chip">
                  <input
                    type="checkbox"
                    checked={item !== undefined}
                    disabled={locked}
                    onChange={(event) => onToggle(account, event.target.checked)}
                  />
                  <span>
                    {formatAccountWithPlatform(account.platform, account.handle)}
                    {item?.locked !== undefined &&
                      `, ${VARIANT_STATUS_LABELS[item.locked.status]}, cannot be removed`}
                    {item?.deleted !== undefined &&
                      `, ${VARIANT_STATUS_LABELS[item.deleted.status]}, untick to remove it from this post`}
                    <span className="chip-note">
                      {mode === 'manual' ? 'Posted by hand' : 'The app posts'}
                      {marks.length > 0 && ` · ${marks.join(', ')}`}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </>
      )}
      {brandId !== '' && accounts.length === 0 && (
        <p className="meta">
          No accounts selected. This will be saved as a draft that is not going anywhere yet.
        </p>
      )}
    </fieldset>
  );
}
