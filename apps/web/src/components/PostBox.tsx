import { Link } from 'react-router';
import type { CSSProperties } from 'react';
import { PLATFORM_RULES, utcToZonedInput, ventureInitials } from '@sp/contracts';
import type { Platform } from '@sp/contracts';
import { handledOutsideLabel } from '../format.js';
import type { PostRow } from '../thisWeek.js';
import { ApprovalChip } from './ApprovalChip.js';
import { StatusChip } from './StatusChip.js';

/** Short text for a platform. The full name is given to assistive technology beside it. */
export const PLATFORM_SHORT: Readonly<Record<Platform, string>> = {
  instagram: 'IG',
  x: 'X',
  facebook: 'FB',
  linkedin: 'LI',
  tiktok: 'TT',
  youtube: 'YT',
  discord: 'DC',
};

/** Sets the venture colour (`#rrggbb`) for the stripe, tint and swatch inside an element. */
export function ventureStyle(colour: string): CSSProperties {
  return { '--venture': colour } as CSSProperties;
}

/** One status for a post: its word, and for mixed accounts how many have it. */
export function RowStatus({ row }: { readonly row: PostRow }) {
  if (row.outside) {
    return (
      <>
        <StatusChip status="published" label={handledOutsideLabel(row.at)} />
        {row.accounts > 1 && (
          <>
            <span className="visually-hidden">{', '}</span>
            <span className="week-status-note">{row.accounts} accounts</span>
          </>
        )}
      </>
    );
  }
  if (row.awaitingApproval) {
    return (
      <>
        <ApprovalChip state="awaiting_approval" />
        <span className="visually-hidden">{', '}</span>
        <span className="week-status-note">not scheduled yet</span>
      </>
    );
  }
  return (
    <>
      <StatusChip status={row.summary.status} />
      {row.summary.mixed && (
        <>
          <span className="visually-hidden">{', '}</span>
          <span className="week-status-note">
            {row.summary.matching} of {row.summary.total} accounts
          </span>
        </>
      )}
    </>
  );
}

/**
 * One post on one day, as a link to the post. The left stripe and the tint are the venture's
 * colour. The venture's name is always part of the link's name; it is written in the box when
 * more than one venture is shown. `compact` is the month grid: one line with the time, the
 * venture's letters and the title, and the rest for screen readers only.
 */
export function PostBox({
  row,
  timeZone,
  colour,
  showVenture,
  compact = false,
}: {
  readonly row: PostRow;
  readonly timeZone: string;
  /** The venture's colour, `#rrggbb`. */
  readonly colour: string;
  readonly showVenture: boolean;
  readonly compact?: boolean;
}) {
  const time = utcToZonedInput(row.at, timeZone).slice(11);
  const failed = !row.outside && !row.awaitingApproval && row.summary.status === 'failed';
  // In the month grid the status is for screen readers, except the two that need the owner.
  const flag = failed ? 'Failed' : row.awaitingApproval ? 'To approve' : undefined;
  const classes = [
    'post-box',
    compact ? 'post-box-compact' : '',
    row.awaitingApproval ? 'post-box-awaiting' : '',
    row.outside ? 'post-box-outside' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Link
      className={classes}
      style={ventureStyle(colour)}
      to={`/posts/${encodeURIComponent(row.postId)}`}
    >
      <span className="post-box-title">
        <span className="post-box-time">{time}</span>{' '}
        {compact && showVenture && (
          <>
            <span className="post-box-initials" aria-hidden="true">
              {ventureInitials(row.workspaceName)}
            </span>{' '}
          </>
        )}
        {compact && flag !== undefined && (
          <>
            <span
              className={failed ? 'post-box-flag is-failed' : 'post-box-flag'}
              aria-hidden="true"
            >
              {flag}
            </span>{' '}
          </>
        )}
        <span className="post-box-label">{row.label}</span>
      </span>
      <span className="post-box-meta">
        <span className="visually-hidden">{', '}</span>
        <span className={showVenture && !compact ? 'post-box-venture' : 'visually-hidden'}>
          {row.workspaceName}
        </span>
        {row.hasVideo && (
          <>
            <span className="visually-hidden">{', '}</span>
            <span className="post-box-images">Video</span>
          </>
        )}
        {row.imageCount >= 2 && (
          <>
            <span className="visually-hidden">{', '}</span>
            <span className="post-box-images">{row.imageCount} images</span>
          </>
        )}
        <span className="visually-hidden">{', '}</span>
        <span className="post-box-platforms">
          {row.platforms.map((platform, index) => (
            <span key={platform} className="platform-mark">
              {index > 0 && <span className="visually-hidden">{', '}</span>}
              <span aria-hidden="true">{PLATFORM_SHORT[platform]}</span>
              <span className="visually-hidden">{PLATFORM_RULES[platform].label}</span>
            </span>
          ))}
        </span>
      </span>
      <span className="post-box-status">
        <span className="visually-hidden">{', '}</span>
        <RowStatus row={row} />
      </span>
    </Link>
  );
}
