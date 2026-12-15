import { Link } from 'react-router';
import { PLATFORM_RULES, utcToZonedInput } from '@sp/contracts';
import type { Platform, WorkspaceDto } from '@sp/contracts';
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

const VENTURE_COLOURS = 4;

/** 1 to 4: the venture's place in the alphabetical list of ventures, wrapping after four. */
export function ventureColour(ventures: readonly WorkspaceDto[], workspaceId: string): number {
  const sorted = [...ventures].sort((a, b) => a.name.localeCompare(b.name));
  const index = sorted.findIndex((venture) => venture.id === workspaceId);
  return (Math.max(index, 0) % VENTURE_COLOURS) + 1;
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

/** One post on one day, as a link to the post. */
export function PostBox({
  row,
  timeZone,
  colour,
  showVenture,
}: {
  readonly row: PostRow;
  readonly timeZone: string;
  readonly colour: number;
  readonly showVenture: boolean;
}) {
  const time = utcToZonedInput(row.at, timeZone).slice(11);
  return (
    <Link
      className={`post-box venture-${colour}${row.awaitingApproval ? ' post-box-awaiting' : ''}${row.outside ? ' post-box-outside' : ''}`}
      to={`/posts/${encodeURIComponent(row.postId)}`}
    >
      <span className="post-box-title">
        <span className="post-box-time">{time}</span> <span>{row.label}</span>
      </span>
      <span className="post-box-meta">
        {showVenture && (
          <>
            <span className="visually-hidden">{', '}</span>
            <span className="post-box-venture">{row.workspaceName}</span>
          </>
        )}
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
