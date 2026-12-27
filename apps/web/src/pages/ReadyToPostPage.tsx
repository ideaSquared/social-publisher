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
import type { Platform, ReadyToPostItemDto } from '@sp/contracts';
import {
  getPost,
  getReadyToPost,
  markVariantPosted,
  toApiError,
  undoVariantPosted,
} from '../api/client.js';
import { TextField } from '../components/fields.js';
import { ImageDownloads } from '../components/ImageDownloads.js';
import { VideoDownloads } from '../components/VideoDownloads.js';
import { videoDescription, videoMarkerText } from '../components/VideoMarker.js';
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
  const [picked, setPicked] = useState<string | undefined>(undefined);
  /** Post addresses typed but not yet sent, by variant id, so opening another post keeps them. */
  const [addresses, setAddresses] = useState<Readonly<Record<string, string>>>({});
  const focusPost = useRef(false);
  const postHeading = useRef<HTMLHeadingElement | null>(null);
  const h1 = useRef<HTMLHeadingElement | null>(null);

  // Moves focus to the open post when it was changed by picking one or marking one as posted.
  useEffect(() => {
    if (!focusPost.current) return;
    focusPost.current = false;
    postHeading.current?.focus();
  });

  function pick(variantId: string, alreadyOpen = false) {
    // Picking the open post changes nothing on screen, so a focus flag set here would linger.
    focusPost.current = !alreadyOpen;
    setPicked(variantId);
  }

  /** The posts shown now, in the order shown, so the next one can be found. */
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
    // The next post opens and takes focus. With none left, the banner takes it.
    setBannerTakesFocus(next === undefined);
    if (next !== undefined) pick(next.variantId);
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
      setPicked(item.variantId);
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
        platform, then mark it as posted here and the next one opens. The oldest is first.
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
          <ReadyDesk
            items={state.data.items}
            filter={platformFilter}
            onFilter={setPlatformFilter}
            picked={picked}
            onPick={pick}
            addresses={addresses}
            onAddress={(variantId, address) =>
              setAddresses((typed) => ({ ...typed, [variantId]: address }))
            }
            onPosted={handlePosted}
            headingRef={postHeading}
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

/** The waiting posts as a sheet of covers, and the open one beside it with everything needed to post it. */
function ReadyDesk({
  items,
  filter,
  onFilter,
  picked,
  onPick,
  addresses,
  onAddress,
  onPosted,
  headingRef,
}: {
  readonly items: readonly ReadyToPostItemDto[];
  readonly filter: string;
  readonly onFilter: (value: string) => void;
  readonly picked: string | undefined;
  readonly onPick: (variantId: string, alreadyOpen: boolean) => void;
  readonly addresses: Readonly<Record<string, string>>;
  readonly onAddress: (variantId: string, address: string) => void;
  readonly onPosted: (item: ReadyToPostItemDto) => void;
  readonly headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const counts = new Map<Platform, number>();
  for (const item of items) counts.set(item.platform, (counts.get(item.platform) ?? 0) + 1);
  const platforms = [...counts.keys()].sort((a, b) =>
    PLATFORM_RULES[a].label.localeCompare(PLATFORM_RULES[b].label, 'en-GB'),
  );
  // A filter whose platform has nothing left shows everything again.
  const active = platforms.find((platform) => platform === filter);
  const shown = active === undefined ? items : items.filter((item) => item.platform === active);
  const open = shown.find((item) => item.variantId === picked) ?? shown[0];
  const zones = new Set(items.map((item) => item.workspaceTimezone));
  const ventures = new Set(items.map((item) => item.workspaceId));
  const [now] = useState(() => Date.now());
  return (
    <>
      {platforms.length > 1 && (
        <div className="filter-buttons" role="group" aria-label="Platform">
          {[undefined, ...platforms].map((platform) => (
            <button
              key={platform ?? 'all'}
              type="button"
              className="filter-button"
              aria-pressed={platform === active}
              onClick={() => onFilter(platform ?? 'all')}
            >
              {platform === undefined ? 'All' : PLATFORM_RULES[platform].label} (
              {NUMBER.format(platform === undefined ? items.length : (counts.get(platform) ?? 0))})
            </button>
          ))}
        </div>
      )}
      {zones.size === 1 && <p className="meta">All times are {[...zones][0]} time.</p>}
      <div className="ready-desk">
        <ul className="ready-sheet plain-list" aria-label="Posts waiting to be posted">
          {shown.map((item) => (
            <li key={item.variantId}>
              <ReadyFrame
                item={item}
                now={now}
                pressed={item === open}
                onPick={() => onPick(item.variantId, item === open)}
              />
            </li>
          ))}
        </ul>
        {open !== undefined && (
          <ReadyPost
            key={open.variantId}
            item={open}
            now={now}
            showVenture={ventures.size > 1}
            showZone={zones.size > 1}
            postUrl={addresses[open.variantId] ?? ''}
            onPostUrl={(address) => onAddress(open.variantId, address)}
            onPosted={() => onPosted(open)}
            headingRef={headingRef}
          />
        )}
      </div>
    </>
  );
}

/** One post in the sheet: its cover, or the start of its caption when it has no picture. */
function ReadyFrame({
  item,
  now,
  pressed,
  onPick,
}: {
  readonly item: ReadyToPostItemDto;
  readonly now: number;
  readonly pressed: boolean;
  readonly onPick: () => void;
}) {
  const cover = item.video === null ? item.image : item.video.cover;
  const late = overdueText(item.scheduledAt, now);
  return (
    <button type="button" className="ready-frame" aria-pressed={pressed} onClick={onPick}>
      <span className="ready-frame-picture" aria-hidden="true">
        {cover !== null ? (
          <img src={cover.url} alt="" loading="lazy" />
        ) : (
          <span>{item.video !== null ? videoMarkerText(item.video) : item.caption}</span>
        )}
      </span>
      <span className="ready-frame-name">{item.title === '' ? UNTITLED_POST : item.title}</span>{' '}
      <span className="ready-frame-tag">{formatPlatformAccount(item.platform, item.handle)}</span>{' '}
      <span className={late === null ? 'ready-frame-tag' : 'ready-frame-tag overdue'}>
        {late ?? formatWhen(item.scheduledAt, item.workspaceTimezone)}
      </span>
    </button>
  );
}

/** The open post: the video or images large, then what to download, copy, check and tick off. */
function ReadyPost({
  item,
  now,
  showVenture,
  showZone,
  postUrl,
  onPostUrl,
  onPosted,
  headingRef,
}: {
  readonly item: ReadyToPostItemDto;
  readonly now: number;
  readonly showVenture: boolean;
  readonly showZone: boolean;
  readonly postUrl: string;
  readonly onPostUrl: (address: string) => void;
  readonly onPosted: () => void;
  readonly headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const [copyMessage, setCopyMessage] = useState<string | undefined>(undefined);
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const rules = PLATFORM_RULES[item.platform];
  const length = [...item.caption].length;
  const title = item.title === '' ? UNTITLED_POST : item.title;
  const late = overdueText(item.scheduledAt, now);
  const several = item.images.length >= CAROUSEL_MIN_IMAGES;

  async function copyCaption() {
    try {
      await navigator.clipboard.writeText(item.caption);
      setCopyMessage('Caption copied.');
    } catch {
      setCopyMessage('The caption could not be copied. Select it below and copy it by hand.');
    }
  }

  async function markPosted() {
    const address = postUrl.trim();
    const problem = platformUrlProblem(item.platform, address);
    if (problem !== null) {
      setUrlError(problem);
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
      if (field !== undefined) setUrlError(field.message);
      else setError(failure.message);
      setPending(false);
    }
  }

  return (
    <section className="ready-post" aria-labelledby="ready-post-title">
      <ReadyMedia item={item} title={title} />
      <div className="ready-words">
        <h2 id="ready-post-title" ref={headingRef} tabIndex={-1}>
          {title}
        </h2>
        <p className="item-name">{formatPlatformAccount(item.platform, item.handle)}</p>
        <p className="meta">
          Due {formatWhen(item.scheduledAt, item.workspaceTimezone)}
          {showZone ? ` (${item.workspaceTimezone})` : ''}
          {late !== null && (
            <>
              {' · '}
              <strong className="overdue">{late}</strong>
            </>
          )}
        </p>
        <p className="meta">
          {showVenture && <>{item.workspaceName}. </>}Brand: {item.brandName}.
          {item.postCode !== null && <> Code: {item.postCode}.</>}{' '}
          <Link to={`/posts/${encodeURIComponent(item.postId)}`}>Open the post</Link>
        </p>

        <div className="ready-part">
          <div className="actions">
            {item.video !== null && <VideoDownloads video={item.video} />}
            {item.images.length === 1 && item.image !== null && (
              <a
                className="button"
                href={item.image.url}
                download={downloadName(item.image.filename)}
              >
                Download image
              </a>
            )}
            <a
              className="button"
              href={platformOpenUrl(item.platform, item.caption, item.profileUrl)}
              target="_blank"
              rel="noreferrer noopener"
            >
              Open {rules.label}
            </a>
          </div>
          {several && <ImageDownloads images={item.images} title={title} />}
          {item.platform === 'linkedin' && several && <p className="hint">{LINKEDIN_PDF_LINE}</p>}
          <MediaHint item={item} />
          <details className="open-hints">
            <summary>What the Open button does</summary>
            <p>{openHint(item.platform)}</p>
          </details>
        </div>

        <div className="ready-part">
          <div className="ready-part-head">
            <h3>Caption</h3>
            <button type="button" onClick={() => void copyCaption()} disabled={item.caption === ''}>
              Copy caption
            </button>
          </div>
          <p role="status">{copyMessage}</p>
          <p className="ready-caption caption-text">
            {item.caption === '' ? 'No caption.' : item.caption}
          </p>
          <p className="meta">
            {NUMBER.format(length)} of {NUMBER.format(rules.captionMaxLength)} characters
            {length > rules.captionMaxLength ? ' (over the limit)' : ''}
          </p>
        </div>

        <PostNotes postId={item.postId} />

        <div className="ready-part">
          <TextField
            label="Post address (optional)"
            hint={`The address of the post on ${rules.label}, if you want to keep it.`}
            value={postUrl}
            onChange={onPostUrl}
            error={urlError}
          />
          {error !== undefined && (
            <p className="form-error" role="alert">
              <span className="error-prefix">Error: </span>
              {error}
            </p>
          )}
          <button
            type="button"
            className="secondary"
            disabled={pending}
            onClick={() => void markPosted()}
          >
            Mark as posted
          </button>
        </div>
      </div>
    </section>
  );
}

function ReadyMedia({
  item,
  title,
}: {
  readonly item: ReadyToPostItemDto;
  readonly title: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  if (item.video !== null) {
    return (
      <div className="ready-media">
        <video
          controls
          preload={item.video.cover === null ? 'metadata' : 'none'}
          playsInline
          src={item.video.url}
          {...(item.video.cover === null ? {} : { poster: item.video.cover.url })}
          aria-label={`Video for ${title}`}
        />
        <p className="meta">{videoDescription(item.video)}.</p>
      </div>
    );
  }
  if (item.images.length === 0) return null;
  return (
    <div className="ready-media">
      {imageFailed ? (
        <p className="meta">The image could not be loaded.</p>
      ) : (
        item.images.map((image, index) => (
          <img
            key={`${image.url}-${index}`}
            src={image.url}
            alt={
              item.images.length === 1
                ? `Image for ${title}`
                : `Image ${index + 1} of ${item.images.length} for ${title}`
            }
            width={image.width}
            height={image.height}
            onError={() => setImageFailed(true)}
          />
        ))
      )}
    </div>
  );
}

/** What to do with the files, or what is missing. */
function MediaHint({ item }: { readonly item: ReadyToPostItemDto }) {
  const rules = PLATFORM_RULES[item.platform];
  if (item.video !== null) {
    return (
      <p className="hint">
        Download the video{item.video.cover === null ? '' : ' and its cover image'}, then upload
        {item.video.cover === null ? ' it' : ' them'} on {rules.label} yourself.
      </p>
    );
  }
  if (formatIsByHand(item.postFormat, item.images.length)) {
    return <p className="hint">{byHandFormatNotice(item.postFormat)}</p>;
  }
  if (rules.videoFirst) {
    return (
      <p className="hint">
        This post has no video. {rules.label} needs one: add a video to the post first.
      </p>
    );
  }
  return null;
}

/** The writer's notes and the link, which are only in the whole post. */
function PostNotes({ postId }: { readonly postId: string }) {
  const { state } = useResource(
    useCallback((signal: AbortSignal) => getPost(postId, signal), [postId]),
  );
  if (state.status === 'loading') return null;
  if (state.status === 'error') {
    return <p className="meta">The notes and link of the post could not be loaded.</p>;
  }
  const { checkNotes, link } = state.data;
  if (checkNotes === '' && link === null) return null;
  return (
    <div className="ready-part">
      {checkNotes !== '' && (
        <>
          <h3>Check first</h3>
          <p className="ready-notes">{checkNotes}</p>
        </>
      )}
      {link !== null && (
        <p>
          Link:{' '}
          <a href={link} target="_blank" rel="noreferrer noopener">
            {link}
          </a>
        </p>
      )}
    </div>
  );
}
