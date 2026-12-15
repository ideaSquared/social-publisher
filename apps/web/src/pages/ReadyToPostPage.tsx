import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import {
  BY_HAND_FORMAT_NOTICE,
  PLATFORM_RULES,
  formatIsByHand,
  formatPlatformAccount,
  platformOpenUrl,
  platformUrlProblem,
} from '@sp/contracts';
import type { Platform, ReadyToPostItemDto } from '@sp/contracts';
import { getReadyToPost, markVariantPosted, toApiError, undoVariantPosted } from '../api/client.js';
import { SelectField, TextField } from '../components/fields.js';
import { UNTITLED_POST, formatInZone } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useReadyCount } from '../attention.js';
import { VentureNote } from '../components/VentureNote.js';
import { useVenture } from '../venture.js';

const NUMBER = new Intl.NumberFormat('en-GB');

const sortOldestFirst = (items: readonly ReadyToPostItemDto[]): ReadyToPostItemDto[] =>
  [...items].sort(
    (a, b) =>
      Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) ||
      (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0),
  );

/** A file name for the download: the original name, as a .jpg. */
export function downloadName(filename: string): string {
  const base = filename.replace(/\.[^.]*$/, '').trim();
  return `${base === '' ? 'image' : base}.jpg`;
}

interface PostedItem {
  readonly item: ReadyToPostItemDto;
}

/**
 * Posts for accounts that are posted to by hand, whose time has come. The person posts each
 * on the platform, then ticks it off here, which marks it published.
 */
export function ReadyToPostPage() {
  const { venture } = useVenture();
  // Starts again from a clean list when the venture changes.
  return (
    <ReadyToPost key={venture?.id ?? ''} workspaceId={venture?.id} ventureName={venture?.name} />
  );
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
  const [posted, setPosted] = useState<readonly PostedItem[]>([]);
  const [undoError, setUndoError] = useState<string | undefined>(undefined);
  const [undoing, setUndoing] = useState<string | undefined>(undefined);
  const [platformFilter, setPlatformFilter] = useState('all');

  function handlePosted(item: ReadyToPostItemDto) {
    update((data) => ({
      items: data.items.filter((other) => other.variantId !== item.variantId),
      count: Math.max(0, data.count - 1),
    }));
    setPosted((current) => [{ item }, ...current]);
    setUndoError(undefined);
    refresh();
  }

  async function handleUndo(item: ReadyToPostItemDto) {
    setUndoing(item.variantId);
    setUndoError(undefined);
    try {
      await undoVariantPosted(item.variantId);
      setPosted((current) => current.filter((entry) => entry.item.variantId !== item.variantId));
      update((data) => ({
        items: sortOldestFirst([...data.items, item]),
        count: data.count + 1,
      }));
      refresh();
    } catch (error) {
      setUndoError(toApiError(error).message);
    } finally {
      setUndoing(undefined);
    }
  }

  return (
    <>
      <h1>Ready to post</h1>
      <VentureNote />
      <p>
        These posts are for accounts that are posted to by hand. Post each one on its own platform,
        then mark it as posted here. The oldest is first.
      </p>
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
            Nothing is waiting to be posted{ventureName === undefined ? '' : ` in ${ventureName}`}.
            A post for an account that is posted by hand appears here when its scheduled time
            arrives.
          </p>
        ) : (
          <ReadyList
            items={state.data.items}
            filter={platformFilter}
            onFilter={setPlatformFilter}
            onPosted={handlePosted}
          />
        ))}
      {posted.length > 0 && (
        <section aria-labelledby="posted-heading">
          <h2 id="posted-heading">Marked as posted just now</h2>
          <p>If you marked one by mistake, put it back on the list.</p>
          {undoError !== undefined && (
            <p className="form-error" role="alert">
              <span className="error-prefix">Error: </span>
              {undoError}
            </p>
          )}
          <ul className="plain-list">
            {posted.map(({ item }) => (
              <li key={item.variantId} className="posted-row">
                <span>
                  {formatPlatformAccount(item.platform, item.handle)}, due{' '}
                  {formatInZone(item.scheduledAt, item.workspaceTimezone)}
                </span>{' '}
                <button
                  type="button"
                  disabled={undoing === item.variantId}
                  aria-label={`Undo: put ${formatPlatformAccount(item.platform, item.handle)}, due ${formatInZone(item.scheduledAt, item.workspaceTimezone)}, back on the list`}
                  onClick={() => void handleUndo(item)}
                >
                  Undo
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The waiting posts, with a platform filter when more than one platform is waiting. */
function ReadyList({
  items,
  filter,
  onFilter,
  onPosted,
}: {
  readonly items: readonly ReadyToPostItemDto[];
  readonly filter: string;
  readonly onFilter: (value: string) => void;
  readonly onPosted: (item: ReadyToPostItemDto) => void;
}) {
  const counts = new Map<Platform, number>();
  for (const item of items) counts.set(item.platform, (counts.get(item.platform) ?? 0) + 1);
  const platforms = [...counts.keys()].sort((a, b) =>
    PLATFORM_RULES[a].label.localeCompare(PLATFORM_RULES[b].label, 'en-GB'),
  );
  // A filter whose platform has nothing left shows everything again.
  const active = platforms.find((platform) => platform === filter);
  const shown = active === undefined ? items : items.filter((item) => item.platform === active);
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
      <ul className="post-list" aria-label="Posts waiting to be posted">
        {shown.map((item) => (
          <ReadyCard key={item.variantId} item={item} onPosted={() => onPosted(item)} />
        ))}
      </ul>
    </>
  );
}

/** What "Open <platform>" does, and what it cannot do. */
function openHint(item: ReadyToPostItemDto): string {
  const rules = PLATFORM_RULES[item.platform];
  if (rules.captionUrl !== null) {
    return `Open ${rules.label} fills in the caption. It cannot attach the image: download it and add it there.`;
  }
  const where =
    item.profileUrl === null
      ? `the ${rules.label} site. Add a profile address to this account to open its page instead`
      : "this account's page";
  return `Open ${rules.label} opens ${where}. Copy the caption and download the image, then add them there yourself.`;
}

function ReadyCard({
  item,
  onPosted,
}: {
  readonly item: ReadyToPostItemDto;
  readonly onPosted: () => void;
}) {
  const [copyMessage, setCopyMessage] = useState<string | undefined>(undefined);
  const [imageFailed, setImageFailed] = useState(false);
  const [postUrl, setPostUrl] = useState('');
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const rules = PLATFORM_RULES[item.platform];
  const length = [...item.caption].length;
  const title = item.title === '' ? UNTITLED_POST : item.title;

  async function copyCaption() {
    try {
      await navigator.clipboard.writeText(item.caption);
      setCopyMessage('Caption copied.');
    } catch {
      setCopyMessage('The caption could not be copied. Select it above and copy it by hand.');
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
    <li className="ready-card">
      {item.image !== null &&
        (imageFailed ? (
          <p className="meta">The image could not be loaded.</p>
        ) : (
          <img
            className="ready-image"
            src={item.image.url}
            alt={`Image for ${title}`}
            width={item.image.width}
            height={item.image.height}
            onError={() => setImageFailed(true)}
          />
        ))}
      <div className="post-body">
        <p className="item-name">{formatPlatformAccount(item.platform, item.handle)}</p>
        <p className="meta">
          Brand: {item.brandName}. Venture: {item.workspaceName}.
        </p>
        <p className="meta">Due {formatInZone(item.scheduledAt, item.workspaceTimezone)}.</p>
        <p className="meta">
          {item.postCode !== null && <>Code: {item.postCode}. </>}
          Post:{' '}
          <Link
            to={`/workspaces/${encodeURIComponent(item.workspaceId)}/posts/${encodeURIComponent(item.postId)}`}
          >
            {title}
          </Link>
        </p>
        <p className="ready-caption caption-text">
          {item.caption === '' ? 'No caption.' : item.caption}
        </p>
        <p className="meta">
          {NUMBER.format(length)} of {NUMBER.format(rules.captionMaxLength)} characters
          {length > rules.captionMaxLength ? ' (over the limit)' : ''}
        </p>
        <div className="actions">
          <button type="button" onClick={() => void copyCaption()} disabled={item.caption === ''}>
            Copy caption
          </button>
          {item.image !== null && (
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
        <p className="hint">{openHint(item)}</p>
        {formatIsByHand(item.postFormat) && <p className="hint">{BY_HAND_FORMAT_NOTICE}</p>}
        {rules.videoFirst && !formatIsByHand(item.postFormat) && (
          <p className="hint">
            This app stores images only. Add the video on {rules.label} yourself.
          </p>
        )}
        {copyMessage !== undefined && <p role="status">{copyMessage}</p>}
        <div className="ready-posted">
          <TextField
            label="Post address (optional)"
            hint={`The address of the post on ${rules.label}, if you want to keep it.`}
            value={postUrl}
            onChange={setPostUrl}
            error={urlError}
          />
          {error !== undefined && (
            <p className="form-error" role="alert">
              <span className="error-prefix">Error: </span>
              {error}
            </p>
          )}
          <div className="actions">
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
      </div>
    </li>
  );
}
