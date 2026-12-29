import { useCallback, useId, useState } from 'react';
import { Link } from 'react-router';
import {
  RESULTS_DUE_DAYS,
  RESULTS_WINDOW_DAYS,
  formatAccountName,
  formatAccountWithPlatform,
} from '@sp/contracts';
import type { Platform, PostResultDto, ResultItemDto } from '@sp/contracts';
import { listResults, saveResult, toApiError } from '../api/client.js';
import { VentureNote } from '../components/VentureNote.js';
import { TextField } from '../components/fields.js';
import { UNTITLED_POST, formatUtcDate } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

const DUE_MS = RESULTS_DUE_DAYS * 24 * 60 * 60 * 1000;

/** The "Results" page: how published posts did, read from YouTube or typed in. */
export function ResultsPage() {
  useDocumentTitle('Results');
  const { venture } = useVenture();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listResults(signal), []),
  );
  const [now] = useState(() => Date.now());

  const saved = (variantId: string, result: PostResultDto): void =>
    update((data) => ({
      ...data,
      items: data.items.map((item) => (item.variantId === variantId ? { ...item, result } : item)),
    }));

  const inVenture = (entry: { readonly workspaceId: string }): boolean =>
    venture === undefined || entry.workspaceId === venture.id;
  const items = state.status === 'ready' ? state.data.items.filter(inVenture) : [];
  const reconnect = state.status === 'ready' ? state.data.reconnect.filter(inVenture) : [];
  const live = (item: ResultItemDto): number => now - new Date(item.publishedAt).getTime();
  const due = items.filter((item) => item.result === null && live(item) >= DUE_MS);
  const fresh = items.filter((item) => item.result === null && live(item) < DUE_MS);
  const done = items.filter((item) => item.result !== null);

  return (
    <>
      <h1>Results</h1>
      <VentureNote />
      <p>
        Connected YouTube channels fill in by themselves, about once a week. Type in the others from
        the platform&apos;s own app. Posts from the last {RESULTS_WINDOW_DAYS} days are here.
      </p>
      {reconnect.length > 0 && (
        <div className="notice" role="note">
          <p>
            Reconnect these YouTube channels once, so that the app may read their results. Until
            then, type them in.
          </p>
          <ul>
            {reconnect.map((account) => (
              <li key={account.accountId}>
                <Link to={`/accounts?account=${encodeURIComponent(account.accountId)}`}>
                  {formatAccountName('youtube', account.handle)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {state.status === 'loading' && <p role="status">Loading results.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' && (
        <>
          <h2>To fill in ({due.length})</h2>
          {due.length === 0 ? (
            <p className="empty">
              Nothing to fill in. A post appears here once it has been live for {RESULTS_DUE_DAYS}{' '}
              days.
            </p>
          ) : (
            <ResultList items={due} saved={saved} />
          )}
          {fresh.length > 0 && (
            <details>
              <summary>
                Live for less than {RESULTS_DUE_DAYS} days ({fresh.length})
              </summary>
              <ResultList items={fresh} saved={saved} />
            </details>
          )}
          {done.length > 0 && (
            <>
              <h2>Filled in ({done.length})</h2>
              <ResultList items={done} saved={saved} />
            </>
          )}
        </>
      )}
    </>
  );
}

function ResultList({
  items,
  saved,
}: {
  readonly items: readonly ResultItemDto[];
  readonly saved: (variantId: string, result: PostResultDto) => void;
}) {
  return (
    <ul className="item-list">
      {items.map((item) => (
        <ResultRow key={item.variantId} item={item} saved={saved} />
      ))}
    </ul>
  );
}

/** These show an average watch time, not a share, so that is what the person types. */
const SHOWS_SECONDS: readonly Platform[] = ['tiktok', 'instagram', 'facebook'];

const oneDecimal = (value: number): number => Math.round(value * 10) / 10;

/** "12,345" and "12 345" are how the platforms write 12345. */
const toNumber = (text: string): number => Number(text.replace(/[,\s]/g, ''));

function ResultRow({
  item,
  saved,
}: {
  readonly item: ResultItemDto;
  readonly saved: (variantId: string, result: PostResultDto) => void;
}) {
  const titleId = useId();
  const [editing, setEditing] = useState(false);
  const [views, setViews] = useState('');
  const [watched, setWatched] = useState('');
  const [pending, setPending] = useState(false);
  const [viewsError, setViewsError] = useState<string | undefined>(undefined);
  const [watchedError, setWatchedError] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const { result } = item;
  /** The video's length when the person types seconds, or null when they type a share. */
  const seconds = SHOWS_SECONDS.includes(item.platform) ? item.videoSeconds : null;

  function edit(): void {
    setViews(result === null ? '' : String(result.views));
    const share = result?.watchedPercent ?? null;
    setWatched(
      share === null ? '' : String(seconds === null ? share : oneDecimal((share / 100) * seconds)),
    );
    setEditing(true);
  }

  async function save(): Promise<void> {
    const viewCount = toNumber(views);
    const typed = watched.trim() === '' ? null : toNumber(watched.replace(/[%s]\s*$/, ''));
    const percent =
      typed === null || seconds === null ? typed : oneDecimal((typed / seconds) * 100);
    const viewsOk = views.trim() !== '' && Number.isInteger(viewCount) && viewCount >= 0;
    const watchedOk = percent === null || (percent >= 0 && percent <= 1000);
    setViewsError(viewsOk ? undefined : 'Type the full number, such as 1200.');
    setWatchedError(watchedOk ? undefined : 'Type a number, such as 8.5, or leave it empty.');
    setProblem(undefined);
    if (!viewsOk || !watchedOk) return;
    setPending(true);
    try {
      const reading = await saveResult(item.variantId, {
        views: viewCount,
        watchedPercent: percent,
      });
      setEditing(false);
      setPending(false);
      saved(item.variantId, reading);
    } catch (error) {
      setProblem(toApiError(error).message);
      setPending(false);
    }
  }

  return (
    <li aria-labelledby={titleId}>
      <p className="item-name" id={titleId}>
        <Link to={`/posts/${encodeURIComponent(item.postId)}`}>{item.title || UNTITLED_POST}</Link>
      </p>
      <p className="meta">
        {formatAccountWithPlatform(item.platform, item.handle)} · {item.brandName} ·{' '}
        {formatUtcDate(item.publishedAt)}
        {item.externalUrl !== null && (
          <>
            {' · '}
            <a href={item.externalUrl} target="_blank" rel="noreferrer">
              Open on the platform
            </a>
          </>
        )}
      </p>
      {result !== null && !editing && (
        <p>
          {result.views.toLocaleString('en-GB')} views
          {result.watchedPercent !== null && `, ${result.watchedPercent}% watched on average`},{' '}
          {result.automatic ? 'from YouTube' : 'typed in'} {formatUtcDate(result.readAt)}
        </p>
      )}
      {item.canManage && result !== null && !editing && (
        <button type="button" className="sm" onClick={edit}>
          Change <span className="visually-hidden">the results of {item.title}</span>
        </button>
      )}
      {item.canManage && (result === null || editing) && (
        <form
          className="result-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <TextField label="Views" value={views} onChange={setViews} error={viewsError} />
          <TextField
            label={seconds === null ? 'Average % watched' : 'Average watch time, seconds'}
            hint={
              seconds === null
                ? 'Optional'
                : `Optional. The video is ${oneDecimal(seconds)} seconds.`
            }
            value={watched}
            onChange={setWatched}
            error={watchedError}
          />
          <button type="submit" disabled={pending}>
            {pending ? 'Saving' : 'Save'}
          </button>
          {problem !== undefined && (
            <p className="form-error" role="alert">
              <span className="error-prefix">Error: </span>
              {problem}
            </p>
          )}
        </form>
      )}
    </li>
  );
}
