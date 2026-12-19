import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  CAROUSEL_MIN_IMAGES,
  PLATFORM_RULES,
  byHandFormatNotice,
  formatIsByHand,
  formatPlatformAccount,
  platformOpenUrl,
  platformUrlProblem,
} from '@sp/contracts';
import type { Platform, PostDto, ReadyToPostItemDto } from '@sp/contracts';
import {
  getPost,
  getReadyToPost,
  markVariantPosted,
  toApiError,
  undoVariantPosted,
} from '../api/client.js';
import { SelectField, TextField } from '../components/fields.js';
import { ImageDownloads } from '../components/ImageDownloads.js';
import { VideoDownloads } from '../components/VideoDownloads.js';
import { VideoCover, videoDescription, videoMarkerText } from '../components/VideoMarker.js';
import { ResultBanner } from '../components/ResultBanner.js';
import type { Banner } from '../components/ResultBanner.js';
import { UNTITLED_POST, formatWhen } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useReadyCount } from '../attention.js';
import { overdueText } from '../readyToPost.js';
import { VentureNote } from '../components/VentureNote.js';
import { useVenture } from '../venture.js';

const NUMBER = new Intl.NumberFormat('en-GB');

const sortOldestFirst = (items: readonly ReadyToPostItemDto[]): ReadyToPostItemDto[] =>
  [...items].sort(
    (a, b) =>
      Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) ||
      (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0),
  );

/** Said on a LinkedIn row for a post with several images. The app does not make PDFs. */
export const LINKEDIN_PDF_LINE =
  'LinkedIn shows several images best as one PDF document. The app does not make the PDF.';

/** A file name for the download: the original name, as a .jpg. */
export function downloadName(filename: string): string {
  const base = filename.replace(/\.[^.]*$/, '').trim();
  return `${base === '' ? 'image' : base}.jpg`;
}

let bannerCounter = 0;

/**
 * Posts for accounts that are posted to by hand, due now or in the next 14 days. The person posts each
 * on the platform, then ticks it off here, which marks it published.
 */
export function ReadyToPostPage() {
  const { venture } = useVenture();
  // Starts again from a clean list when the venture changes.
  return (
    <ReadyToPost key={venture?.id ?? ''} workspaceId={venture?.id} ventureName={venture?.name} />
  );
}

function itemName(item: ReadyToPostItemDto): string {
  return `${formatPlatformAccount(item.platform, item.handle)}, ${item.title === '' ? UNTITLED_POST : item.title}`;
}

function ReadyToPost({
  workspaceId,
  ventureName,
}: {
  readonly workspaceId: string | undefined;
  readonly ventureName: string | undefined;
}) {
  useDocumentTitle('Ready to post');
  const { refresh } = useReadyCount();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => getReadyToPost(signal, workspaceId), [workspaceId]),
  );
  /** The items marked as posted in this visit, newest first, each with its Undo. */
  const [posted, setPosted] = useState<readonly ReadyToPostItemDto[]>([]);
  const [banner, setBanner] = useState<Banner | undefined>(undefined);
  const [bannerTakesFocus, setBannerTakesFocus] = useState(true);
  const [undoing, setUndoing] = useState<string | undefined>(undefined);
  const [platformFilter, setPlatformFilter] = useState('all');
  const focusRow = useRef<string | undefined>(undefined);
  const list = useRef<HTMLUListElement | null>(null);
  const h1 = useRef<HTMLHeadingElement | null>(null);

  // Moves focus to the first action of the row chosen after marking one as posted.
  useEffect(() => {
    const row = focusRow.current;
    if (row === undefined) return;
    focusRow.current = undefined;
    list.current?.querySelector<HTMLElement>(`[data-row="${row}"] [data-first-action]`)?.focus();
  });

  /** The rows shown now, in the order shown, so the next one can be found. */
  function shownItems(items: readonly ReadyToPostItemDto[]): readonly ReadyToPostItemDto[] {
    const platforms = new Set(items.map((item) => item.platform));
    return platformFilter !== 'all' && platforms.has(platformFilter as Platform)
      ? items.filter((item) => item.platform === platformFilter)
      : items;
  }

  function handlePosted(item: ReadyToPostItemDto) {
    const current = state.status === 'ready' ? shownItems(state.data.items) : [];
    const index = current.findIndex((other) => other.variantId === item.variantId);
    const next = current[index + 1] ?? current[index - 1];
    update((data) => ({
      items: data.items.filter((other) => other.variantId !== item.variantId),
      count: Math.max(0, data.count - 1),
    }));
    setPosted((entries) => [item, ...entries]);
    // Focus goes to the next row. With none left, the banner takes it.
    setBannerTakesFocus(next === undefined);
    focusRow.current = next?.variantId;
    setBanner({
      id: ++bannerCounter,
      kind: 'success',
      title: `Marked as posted: ${itemName(item)}.`,
    });
    refresh();
  }

  async function handleUndo(item: ReadyToPostItemDto) {
    setUndoing(item.variantId);
    try {
      await undoVariantPosted(item.variantId);
      setPosted((entries) => entries.filter((entry) => entry.variantId !== item.variantId));
      update((data) => ({
        items: sortOldestFirst([...data.items, item]),
        count: data.count + 1,
      }));
      setBannerTakesFocus(true);
      setBanner({
        id: ++bannerCounter,
        kind: 'success',
        title: `Put back on the list: ${itemName(item)}.`,
      });
      refresh();
    } catch (error) {
      setBannerTakesFocus(true);
      setBanner({ id: ++bannerCounter, kind: 'error', title: toApiError(error).message });
    } finally {
      setUndoing(undefined);
    }
  }

  const bannerUndo =
    banner !== undefined && banner.kind === 'success' && posted.length > 0 ? (
      <>
        <p>If you marked one by mistake, put it back on the list.</p>
        <ul className="plain-list">
          {posted.map((item) => (
            <li key={item.variantId} className="posted-row">
              <span>
                {formatPlatformAccount(item.platform, item.handle)}, due{' '}
                {formatWhen(item.scheduledAt, item.workspaceTimezone)}
              </span>{' '}
              <button
                type="button"
                disabled={undoing === item.variantId}
                aria-label={`Undo: put ${formatPlatformAccount(item.platform, item.handle)}, due ${formatWhen(item.scheduledAt, item.workspaceTimezone)}, back on the list`}
                onClick={() => void handleUndo(item)}
              >
                Undo
              </button>
            </li>
          ))}
        </ul>
      </>
    ) : undefined;

  return (
    <>
      <h1 ref={h1} tabIndex={-1}>
        Ready to post
      </h1>
      <VentureNote />
      <p>
        Everything in the next 14 days that you need to post by hand. Post each one on its own
        platform, then mark it as posted here. The oldest is first.
      </p>
      <ResultBanner
        banner={banner === undefined ? undefined : { ...banner, children: bannerUndo }}
        takeFocus={bannerTakesFocus}
        onDismiss={() => {
          setBanner(undefined);
          h1.current?.focus();
        }}
      />
      {state.status === 'loading' && <p role="status">Loading posts.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' &&
        (state.data.items.length === 0 ? (
          <p className="empty">
            Nothing to post by hand in the next 14 days
            {ventureName === undefined ? '' : ` in ${ventureName}`}. A post for an account that is
            posted by hand appears here up to 14 days before its scheduled time.
          </p>
        ) : (
          <ReadyList
            items={state.data.items}
            filter={platformFilter}
            onFilter={setPlatformFilter}
            onPosted={handlePosted}
            listRef={list}
          />
        ))}
    </>
  );
}

/** What "Open <platform>" does, and what it cannot do. Said once for each platform. */
function openHint(platform: Platform): string {
  const rules = PLATFORM_RULES[platform];
  if (rules.captionUrl !== null) {
    return `Open ${rules.label} fills in the caption. It cannot attach the image: download it and add it there.`;
  }
  return `Open ${rules.label} opens the account's page if it has a profile address, otherwise the ${rules.label} site. Copy the caption and download the image, then add them there yourself.`;
}

/** The waiting posts, with a platform filter when more than one platform is waiting. */
function ReadyList({
  items,
  filter,
  onFilter,
  onPosted,
  listRef,
}: {
  readonly items: readonly ReadyToPostItemDto[];
  readonly filter: string;
  readonly onFilter: (value: string) => void;
  readonly onPosted: (item: ReadyToPostItemDto) => void;
  readonly listRef: React.RefObject<HTMLUListElement | null>;
}) {
  const counts = new Map<Platform, number>();
  for (const item of items) counts.set(item.platform, (counts.get(item.platform) ?? 0) + 1);
  const platforms = [...counts.keys()].sort((a, b) =>
    PLATFORM_RULES[a].label.localeCompare(PLATFORM_RULES[b].label, 'en-GB'),
  );
  // A filter whose platform has nothing left shows everything again.
  const active = platforms.find((platform) => platform === filter);
  const shown = active === undefined ? items : items.filter((item) => item.platform === active);
  const zones = new Set(items.map((item) => item.workspaceTimezone));
  const ventures = new Set(items.map((item) => item.workspaceId));
  const [now] = useState(() => Date.now());
  return (
    <>
      {platforms.length > 1 && (
        <SelectField
          label="Show"
          value={active ?? 'all'}
          onChange={onFilter}
          options={[
            { value: 'all', label: `All platforms (${NUMBER.format(items.length)})` },
            ...platforms.map((platform) => ({
              value: platform,
              label: `${PLATFORM_RULES[platform].label} (${NUMBER.format(counts.get(platform) ?? 0)})`,
            })),
          ]}
        />
      )}
      <details className="open-hints">
        <summary>What the Open buttons do</summary>
        <ul>
          {platforms.map((platform) => (
            <li key={platform}>{openHint(platform)}</li>
          ))}
        </ul>
      </details>
      {zones.size === 1 && <p className="meta">All times are {[...zones][0]} time.</p>}
      <ul className="ready-list plain-list" aria-label="Posts waiting to be posted" ref={listRef}>
        {shown.map((item) => (
          <ReadyRow
            key={item.variantId}
            item={item}
            now={now}
            showVenture={ventures.size > 1}
            showZone={zones.size > 1}
            onPosted={() => onPosted(item)}
          />
        ))}
      </ul>
    </>
  );
}

function ReadyRow({
  item,
  now,
  showVenture,
  showZone,
  onPosted,
}: {
  readonly item: ReadyToPostItemDto;
  readonly now: number;
  readonly showVenture: boolean;
  readonly showZone: boolean;
  readonly onPosted: () => void;
}) {
  const [copyMessage, setCopyMessage] = useState<string | undefined>(undefined);
  const [imageFailed, setImageFailed] = useState(false);
  const [postUrl, setPostUrl] = useState('');
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const rules = PLATFORM_RULES[item.platform];
  const length = [...item.caption].length;
  const title = item.title === '' ? UNTITLED_POST : item.title;
  const late = overdueText(item.scheduledAt, now);

  async function copyCaption() {
    try {
      await navigator.clipboard.writeText(item.caption);
      setCopyMessage('Caption copied.');
    } catch {
      setCopyMessage('The caption could not be copied. Open Details and copy it by hand.');
    }
  }

  async function markPosted() {
    const address = postUrl.trim();
    const problem = platformUrlProblem(item.platform, address);
    if (problem !== null) {
      setUrlError(problem);
      setOpen(true);
      return;
    }
    setUrlError(undefined);
    setError(undefined);
    setPending(true);
    try {
      await markVariantPosted(item.variantId, { postUrl: address === '' ? null : address });
      onPosted();
    } catch (caught) {
      const failure = toApiError(caught);
      const field = failure.fields.find((entry) => entry.path === 'postUrl');
      if (field !== undefined) {
        setUrlError(field.message);
        setOpen(true);
      } else setError(failure.message);
      setPending(false);
    }
  }

  return (
    <li className="ready-row" data-row={item.variantId}>
      <div className="ready-head">
        <p className="item-name">{formatPlatformAccount(item.platform, item.handle)}</p>
        <p className="ready-title">
          <Link to={`/posts/${encodeURIComponent(item.postId)}`}>{title}</Link>
          {showVenture && <span className="meta"> · {item.workspaceName}</span>}
        </p>
        {item.video !== null && (
          <p className="meta video-line">
            <VideoCover video={item.video} title={title} />{' '}
            <span className="video-marker">{videoMarkerText(item.video)}</span>
          </p>
        )}
        <p className="meta ready-due">
          Due {formatWhen(item.scheduledAt, item.workspaceTimezone)}
          {showZone ? ` (${item.workspaceTimezone})` : ''}
          {late !== null && (
            <>
              {' · '}
              <strong className="overdue">{late}</strong>
            </>
          )}
        </p>
      </div>
      <div className="actions">
        <button
          type="button"
          data-first-action
          onClick={() => void copyCaption()}
          disabled={item.caption === ''}
        >
          Copy caption
        </button>
        <a
          className="button"
          href={platformOpenUrl(item.platform, item.caption, item.profileUrl)}
          target="_blank"
          rel="noreferrer noopener"
        >
          Open {rules.label}
        </a>
        {item.images.length === 1 && item.image !== null && (
          <a className="button" href={item.image.url} download={downloadName(item.image.filename)}>
            Download image
          </a>
        )}
        {item.video !== null && <VideoDownloads video={item.video} />}
        <button
          type="button"
          className="secondary"
          disabled={pending}
          onClick={() => void markPosted()}
        >
          Mark as posted
        </button>
      </div>
      {item.images.length >= CAROUSEL_MIN_IMAGES && (
        <ImageDownloads images={item.images} title={title} />
      )}
      {item.platform === 'linkedin' && item.images.length >= CAROUSEL_MIN_IMAGES && (
        <p className="hint">{LINKEDIN_PDF_LINE}</p>
      )}
      {copyMessage !== undefined && <p role="status">{copyMessage}</p>}
      {error !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
      <details
        className="ready-details"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>Details</summary>
        <ReadyDetails
          item={item}
          title={title}
          length={length}
          imageFailed={imageFailed}
          onImageFailed={() => setImageFailed(true)}
          open={open}
        />
        <TextField
          label="Post address (optional)"
          hint={`The address of the post on ${rules.label}, if you want to keep it.`}
          value={postUrl}
          onChange={setPostUrl}
          error={urlError}
        />
      </details>
    </li>
  );
}

/** The full caption, the image and what to check before posting. The post is read once, when Details opens. */
function ReadyDetails({
  item,
  title,
  length,
  imageFailed,
  onImageFailed,
  open,
}: {
  readonly item: ReadyToPostItemDto;
  readonly title: string;
  readonly length: number;
  readonly imageFailed: boolean;
  readonly onImageFailed: () => void;
  readonly open: boolean;
}) {
  const rules = PLATFORM_RULES[item.platform];
  const [post, setPost] = useState<PostDto | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || post !== undefined) return undefined;
    const controller = new AbortController();
    getPost(item.postId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setPost(data);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [open, post, item.postId]);
  return (
    <div className="ready-details-body">
      {item.video !== null && (
        <>
          <video
            className="ready-video"
            controls
            preload="none"
            playsInline
            src={item.video.url}
            {...(item.video.cover === null ? {} : { poster: item.video.cover.url })}
            aria-label={`Video for ${title}`}
          />
          <p className="meta">{videoDescription(item.video)}.</p>
        </>
      )}
      {item.images.length >= CAROUSEL_MIN_IMAGES && (
        <p className="meta">{item.images.length} images, in the order they are posted.</p>
      )}
      {item.images.map((image, index) =>
        imageFailed ? (
          index === 0 && (
            <p key="failed" className="meta">
              The image could not be loaded.
            </p>
          )
        ) : (
          <img
            key={`${image.url}-${index}`}
            className="ready-image"
            src={image.url}
            alt={
              item.images.length === 1
                ? `Image for ${title}`
                : `Image ${index + 1} of ${item.images.length} for ${title}`
            }
            width={image.width}
            height={image.height}
            onError={onImageFailed}
          />
        ),
      )}
      <p className="ready-caption caption-text">
        {item.caption === '' ? 'No caption.' : item.caption}
      </p>
      <p className="meta">
        {NUMBER.format(length)} of {NUMBER.format(rules.captionMaxLength)} characters
        {length > rules.captionMaxLength ? ' (over the limit)' : ''}. Brand: {item.brandName}.
        {item.postCode !== null && <> Code: {item.postCode}.</>}
      </p>
      {item.video === null && formatIsByHand(item.postFormat, item.images.length) && (
        <p className="hint">{byHandFormatNotice(item.postFormat)}</p>
      )}
      {item.video !== null && (
        <p className="hint">
          Download the video{item.video.cover === null ? '' : ' and its cover image'}, then upload
          {item.video.cover === null ? ' it' : ' them'} on {rules.label} yourself.
        </p>
      )}
      {item.video === null &&
        rules.videoFirst &&
        !formatIsByHand(item.postFormat, item.images.length) && (
          <p className="hint">
            This post has no video. {rules.label} needs one: add a video to the post first.
          </p>
        )}
      {post !== undefined && post.checkNotes !== '' && (
        <details className="approval-notes">
          <summary>Writer's notes</summary>
          <p>{post.checkNotes}</p>
        </details>
      )}
      {post !== undefined && post.link !== null && (
        <p>
          Link:{' '}
          <a href={post.link} target="_blank" rel="noreferrer noopener">
            {post.link}
          </a>
        </p>
      )}
      {failed && <p className="meta">The notes and link of the post could not be loaded.</p>}
    </div>
  );
}
