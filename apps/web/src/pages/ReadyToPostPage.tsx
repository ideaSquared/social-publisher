import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { PLATFORM_RULES, isXPostUrl, xIntentUrl } from '@sp/contracts';
import type { ReadyToPostItemDto } from '@sp/contracts';
import { getReadyToPost, markVariantPosted, toApiError, undoVariantPosted } from '../api/client.js';
import { TextField } from '../components/fields.js';
import { formatInZone } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useReadyCount } from '../readyCount.js';
import { UNTITLED_POST } from './PostsPage.js';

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
  useDocumentTitle('Ready to post');
  const { refresh } = useReadyCount();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => getReadyToPost(signal), []),
  );
  const [posted, setPosted] = useState<readonly PostedItem[]>([]);
  const [undoError, setUndoError] = useState<string | undefined>(undefined);
  const [undoing, setUndoing] = useState<string | undefined>(undefined);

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
      <p>
        These posts are for accounts that are posted to by hand. Post each one on X, then mark it as
        posted here. The oldest is first.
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
            Nothing is waiting to be posted. A post for an X account appears here when its scheduled
            time arrives.
          </p>
        ) : (
          <ul className="post-list" aria-label="Posts waiting to be posted">
            {state.data.items.map((item) => (
              <ReadyCard key={item.variantId} item={item} onPosted={() => handlePosted(item)} />
            ))}
          </ul>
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
                  {PLATFORM_RULES[item.platform].label} @{item.handle}, due{' '}
                  {formatInZone(item.scheduledAt, item.workspaceTimezone)}
                </span>{' '}
                <button
                  type="button"
                  disabled={undoing === item.variantId}
                  aria-label={`Undo: put @${item.handle}, due ${formatInZone(item.scheduledAt, item.workspaceTimezone)}, back on the list`}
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
    if (address !== '' && !isXPostUrl(address)) {
      setUrlError('Enter an https address on x.com or twitter.com, or leave this empty.');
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
        <p className="item-name">
          {rules.label} @{item.handle}
        </p>
        <p className="meta">
          Brand: {item.brandName}. Workspace: {item.workspaceName}.
        </p>
        <p className="meta">Due {formatInZone(item.scheduledAt, item.workspaceTimezone)}.</p>
        <p className="meta">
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
            href={xIntentUrl(item.caption)}
            target="_blank"
            rel="noreferrer noopener"
          >
            Open X
          </a>
        </div>
        <p className="hint">
          Open X fills in the caption. It cannot attach the image: download it and add it there.
        </p>
        {copyMessage !== undefined && <p role="status">{copyMessage}</p>}
        <div className="ready-posted">
          <TextField
            label="Post address (optional)"
            hint="The address of the post on X, if you want to keep it."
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
              className="primary"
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
