import { useCallback, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  CAROUSEL_MIN_IMAGES,
  PLATFORM_RULES,
  formatPlatformAccount,
  platformOpenUrl,
  platformUrlProblem,
  sortTrends,
  trendSoundLink,
} from '@sp/contracts';
import type { TrendAccountDto, TrendItemDto, TrendListDto } from '@sp/contracts';
import { getTrends, markVariantPosted, toApiError, undoVariantPosted } from '../api/client.js';
import { SelectField, TextField } from '../components/fields.js';
import { ImageDownloads } from '../components/ImageDownloads.js';
import { ResultBanner } from '../components/ResultBanner.js';
import { StatusChip } from '../components/StatusChip.js';
import { TrendsRunbook } from '../components/TrendsRunbook.js';
import type { Banner } from '../components/ResultBanner.js';
import { VentureNote } from '../components/VentureNote.js';
import { VideoDownloads } from '../components/VideoDownloads.js';
import { videoDescription } from '../components/VideoMarker.js';
import { useReadyCount } from '../attention.js';
import { UNTITLED_POST, formatDay, formatWhen } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';
import { downloadName } from './ReadyToPostPage.js';

/** Which trends the page shows. */
export type TrendFilter = 'open' | 'done';

let bannerCounter = 0;

/**
 * Trend posts: each needs the platform's trending sound, which only the TikTok or Instagram app
 * can add. Someone downloads the video or images here, adds the sound in the app, uploads it and
 * marks each account as posted. Nothing here is approved, scheduled or published by the app.
 */
export function TrendsPage() {
  const { venture } = useVenture();
  // Starts again from a clean list when the venture changes.
  return <Trends key={venture?.id ?? ''} workspaceId={venture?.id} ventureName={venture?.name} />;
}

const titleOf = (item: TrendItemDto): string => (item.title === '' ? UNTITLED_POST : item.title);

/** The trend with one account changed, and whether it is now done. */
function withAccount(item: TrendItemDto, account: TrendAccountDto): TrendItemDto {
  const accounts = item.accounts.map((other) =>
    other.variantId === account.variantId ? account : other,
  );
  return {
    ...item,
    accounts,
    done: accounts.length > 0 && accounts.every((other) => other.posted),
  };
}

function Trends({
  workspaceId,
  ventureName,
}: {
  readonly workspaceId: string | undefined;
  readonly ventureName: string | undefined;
}) {
  useDocumentTitle('Trends');
  const { refresh } = useReadyCount();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => getTrends(signal, workspaceId), [workspaceId]),
  );
  const [filter, setFilter] = useState<TrendFilter>('open');
  const [banner, setBanner] = useState<Banner | undefined>(undefined);
  const h1 = useRef<HTMLHeadingElement | null>(null);

  function changed(item: TrendItemDto, account: TrendAccountDto, title: string) {
    update((data): TrendListDto => {
      const items = sortTrends(
        data.items.map((other) =>
          other.postId === item.postId ? withAccount(other, account) : other,
        ),
      );
      return { items, openCount: items.filter((other) => !other.done).length };
    });
    setBanner({ id: ++bannerCounter, kind: 'success', title });
    refresh();
  }

  const items = state.status === 'ready' ? state.data.items : [];
  const open = items.filter((item) => !item.done);
  const done = items.filter((item) => item.done);

  return (
    <>
      <h1 ref={h1} tabIndex={-1}>
        Trends
      </h1>
      <VentureNote />
      <p>
        These posts use a trending sound, which only the TikTok or Instagram app can add. Download
        the video, add the sound in the app, upload it there, then mark each account as posted here.
        The app does not schedule or publish them.
      </p>
      <TrendsRunbook />
      <ResultBanner
        banner={banner}
        takeFocus={false}
        onDismiss={() => {
          setBanner(undefined);
          h1.current?.focus();
        }}
      />
      {state.status === 'loading' && <p role="status">Loading trends.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' &&
        (items.length === 0 ? (
          <p className="empty">
            There are no trend posts{ventureName === undefined ? '' : ` in ${ventureName}`}. To make
            one, open a post and switch on Trend.
          </p>
        ) : (
          <>
            <SelectField
              label="Show"
              value={filter}
              onChange={(value) => setFilter(value === 'done' ? 'done' : 'open')}
              options={[
                { value: 'open', label: `To post (${open.length})` },
                { value: 'done', label: `Done (${done.length})` },
              ]}
            />
            {filter === 'open' ? (
              <>
                {open.length === 0 ? (
                  <p className="empty">Every trend has been posted.</p>
                ) : (
                  <TrendList items={open} label="Trends to post" onChanged={changed} />
                )}
                {done.length > 0 && (
                  <details className="trend-done">
                    <summary>Done ({done.length})</summary>
                    <TrendList items={done} label="Trends posted" onChanged={changed} />
                  </details>
                )}
              </>
            ) : done.length === 0 ? (
              <p className="empty">No trend has been posted on every account yet.</p>
            ) : (
              <TrendList items={done} label="Trends posted" onChanged={changed} />
            )}
          </>
        ))}
    </>
  );
}

function TrendList({
  items,
  label,
  onChanged,
}: {
  readonly items: readonly TrendItemDto[];
  readonly label: string;
  readonly onChanged: (item: TrendItemDto, account: TrendAccountDto, title: string) => void;
}) {
  const ventures = new Set(items.map((item) => item.workspaceId));
  return (
    <ul className="trend-list plain-list" aria-label={label}>
      {items.map((item) => (
        <TrendCard
          key={item.postId}
          item={item}
          showVenture={ventures.size > 1}
          onChanged={(account, title) => onChanged(item, account, title)}
        />
      ))}
    </ul>
  );
}

function TrendCard({
  item,
  showVenture,
  onChanged,
}: {
  readonly item: TrendItemDto;
  readonly showVenture: boolean;
  readonly onChanged: (account: TrendAccountDto, title: string) => void;
}) {
  const headingId = useId();
  const title = titleOf(item);
  const soundLink = trendSoundLink(item.trendSound);
  return (
    <li className={`trend-card${item.pastUseBy && !item.done ? ' trend-past' : ''}`}>
      <article aria-labelledby={headingId}>
        <header className="trend-head">
          <h2 id={headingId} className="trend-title">
            <Link to={`/posts/${encodeURIComponent(item.postId)}`}>{title}</Link>
          </h2>
          <p className="meta">
            {showVenture ? `${item.workspaceName} · ` : ''}
            {item.brandName}
            {item.postCode !== null ? ` · ${item.postCode}` : ''}
          </p>
        </header>
        <div className="trend-body">
          <TrendMedia item={item} title={title} />
          <div className="trend-info">
            <p className="trend-sound">
              <span className="trend-label">Sound to use</span>{' '}
              {item.trendSound === null ? (
                <span className="meta">Not given. Use the trend’s own sound.</span>
              ) : soundLink !== null ? (
                <a href={soundLink} target="_blank" rel="noreferrer noopener">
                  {item.trendSound}
                </a>
              ) : (
                <strong>{item.trendSound}</strong>
              )}
            </p>
            {item.trendUseBy !== null && (
              <p className={item.pastUseBy && !item.done ? 'trend-useby overdue' : 'trend-useby'}>
                {item.pastUseBy ? (
                  <strong>Past its use-by date ({formatDay(item.trendUseBy)})</strong>
                ) : (
                  <>Use by {formatDay(item.trendUseBy)}</>
                )}
              </p>
            )}
            {item.checkNotes !== '' && (
              <p>
                <strong>Check before posting:</strong> {item.checkNotes}
              </p>
            )}
            <div className="actions">
              {item.video !== null && <VideoDownloads video={item.video} />}
              {item.video === null && item.images.length === 1 && item.image !== null && (
                <a
                  className="button"
                  href={item.image.url}
                  download={downloadName(item.image.filename)}
                >
                  Download image
                </a>
              )}
            </div>
            {item.images.length >= CAROUSEL_MIN_IMAGES && (
              <ImageDownloads images={item.images} title={title} headingLevel="h3" />
            )}
          </div>
        </div>
        {item.accounts.length === 0 ? (
          <p>
            This post has no accounts. Add them on the{' '}
            <Link to={`/posts/${encodeURIComponent(item.postId)}`}>post’s page</Link>.
          </p>
        ) : (
          <ul className="trend-accounts plain-list" aria-label={`Accounts for ${title}`}>
            {item.accounts.map((account) => (
              <TrendAccountRow
                key={account.variantId}
                item={item}
                account={account}
                title={title}
                onChanged={onChanged}
              />
            ))}
          </ul>
        )}
      </article>
    </li>
  );
}

function TrendMedia({ item, title }: { readonly item: TrendItemDto; readonly title: string }) {
  const [failed, setFailed] = useState(false);
  if (item.video !== null) {
    return (
      <div className="trend-media">
        <video
          className="trend-video"
          controls
          preload="none"
          playsInline
          src={item.video.url}
          {...(item.video.cover === null ? {} : { poster: item.video.cover.url })}
          aria-label={`Video for ${title}`}
        />
        <p className="meta">{videoDescription(item.video)}.</p>
      </div>
    );
  }
  if (item.image === null) {
    return (
      <div className="trend-media">
        <p className="meta">No video or image.</p>
      </div>
    );
  }
  return (
    <div className="trend-media">
      {failed ? (
        <p className="meta">The image could not be loaded.</p>
      ) : (
        <img
          className="trend-image"
          src={item.image.url}
          alt={
            item.images.length > 1
              ? `Image 1 of ${item.images.length} for ${title}`
              : `Image for ${title}`
          }
          width={item.image.width}
          height={item.image.height}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

function TrendAccountRow({
  item,
  account,
  title,
  onChanged,
}: {
  readonly item: TrendItemDto;
  readonly account: TrendAccountDto;
  readonly title: string;
  readonly onChanged: (account: TrendAccountDto, title: string) => void;
}) {
  const headingId = useId();
  const [copyMessage, setCopyMessage] = useState<string | undefined>(undefined);
  const [postUrl, setPostUrl] = useState('');
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const rules = PLATFORM_RULES[account.platform];
  const name = formatPlatformAccount(account.platform, account.handle);

  async function copyCaption() {
    try {
      await navigator.clipboard.writeText(account.caption);
      setCopyMessage(`Caption for ${name} copied.`);
    } catch {
      setCopyMessage('The caption could not be copied. Select it and copy it by hand.');
    }
  }

  async function markPosted() {
    const address = postUrl.trim();
    const problem = platformUrlProblem(account.platform, address);
    if (problem !== null) {
      setUrlError(problem);
      return;
    }
    setUrlError(undefined);
    setError(undefined);
    setPending(true);
    try {
      await markVariantPosted(account.variantId, { postUrl: address === '' ? null : address });
      setPostUrl('');
      onChanged(
        {
          ...account,
          posted: true,
          postedAt: new Date().toISOString(),
          postUrl: address === '' ? null : address,
        },
        `Marked as posted: ${name}, ${title}.`,
      );
    } catch (caught) {
      const failure = toApiError(caught);
      const field = failure.fields.find((entry) => entry.path === 'postUrl');
      if (field !== undefined) setUrlError(field.message);
      else setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  async function undo() {
    setError(undefined);
    setPending(true);
    try {
      await undoVariantPosted(account.variantId);
      onChanged(
        { ...account, posted: false, postedAt: null, postUrl: null },
        `Marked as not posted: ${name}, ${title}.`,
      );
    } catch (caught) {
      setError(toApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="trend-account">
      <div className="trend-account-head">
        <h3 id={headingId}>{name}</h3>
        {account.posted ? (
          <StatusChip status="published" label="Posted" />
        ) : (
          <StatusChip status="ready_to_post" label="To post" />
        )}
      </div>
      <p className="trend-caption caption-text">
        {account.caption === '' ? 'No caption.' : account.caption}
      </p>
      {account.posted ? (
        <>
          <p className="meta">
            {account.postedAt === null
              ? 'Marked as posted.'
              : `Marked as posted ${formatWhen(account.postedAt, item.workspaceTimezone)}.`}{' '}
            {account.postUrl !== null && (
              <a href={account.postUrl} target="_blank" rel="noreferrer noopener">
                View the post on {rules.label}
              </a>
            )}
          </p>
          <div className="actions">
            <button
              type="button"
              disabled={pending}
              aria-label={`Undo: mark ${name} as not posted`}
              onClick={() => void undo()}
            >
              Undo
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="actions">
            <button
              type="button"
              onClick={() => void copyCaption()}
              disabled={account.caption === ''}
              aria-label={`Copy caption for ${name}`}
            >
              Copy caption
            </button>
            <a
              className="button"
              href={platformOpenUrl(account.platform, account.caption, account.profileUrl)}
              target="_blank"
              rel="noreferrer noopener"
            >
              Open {rules.label}
            </a>
          </div>
          <TextField
            label={`Post address on ${rules.label} (optional)`}
            hint="Paste it once it is up, if you want to keep it."
            value={postUrl}
            onChange={setPostUrl}
            error={urlError}
          />
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={pending}
              aria-label={`Mark as posted: ${name}`}
              onClick={() => void markPosted()}
            >
              Mark as posted
            </button>
          </div>
        </>
      )}
      {copyMessage !== undefined && <p role="status">{copyMessage}</p>}
      {error !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
    </li>
  );
}
