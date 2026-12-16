import { useCallback, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  CAROUSEL_MIN_IMAGES,
  PLATFORM_RULES,
  TIKTOK_INBOX_DAILY_LIMIT,
  TIKTOK_INBOX_HOURS,
  formatPlatformAccount,
  platformOpenUrl,
  platformUrlProblem,
  sortTrends,
} from '@sp/contracts';
import type { DraftDto, TrendAccountDto, TrendItemDto, TrendListDto } from '@sp/contracts';
import {
  getTrends,
  listDrafts,
  markVariantPosted,
  sendToTiktokInbox,
  toApiError,
  undoVariantPosted,
} from '../api/client.js';
import { TrendDraftCard } from '../components/TrendDraftCard.js';
import { TextField } from '../components/fields.js';
import { ImageDownloads } from '../components/ImageDownloads.js';
import { ResultBanner } from '../components/ResultBanner.js';
import { StatusChip } from '../components/StatusChip.js';
import { TrendSoundValue } from '../components/TrendSoundValue.js';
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

/**
 * Trend drafts not made into a post yet, for the venture: ones that could not be made first, then
 * oldest first. Rejected ones are left out; a built one is a trend post under To post.
 */
function beingMade(drafts: readonly DraftDto[], workspaceId: string | undefined): DraftDto[] {
  const rank = (draft: DraftDto): number => (draft.state === 'failed' ? 0 : 1);
  return drafts
    .filter(
      (draft) =>
        draft.kind === 'trend' &&
        (draft.state === 'queued' || draft.state === 'building' || draft.state === 'failed') &&
        (workspaceId === undefined || draft.workspaceId === workspaceId),
    )
    .sort((a, b) => rank(a) - rank(b));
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
  const [banner, setBanner] = useState<Banner | undefined>(undefined);
  const [draftVersion, setDraftVersion] = useState(0);
  const drafts = useResource(
    useCallback(
      (signal: AbortSignal) => {
        void draftVersion;
        return listDrafts({}, signal);
      },
      [draftVersion],
    ),
  ).state;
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

  function draftChanged(line: string) {
    setBanner({ id: ++bannerCounter, kind: 'success', title: line });
    setDraftVersion((current) => current + 1);
    refresh();
  }

  const items = state.status === 'ready' ? state.data.items : [];
  const making = drafts.status === 'ready' ? beingMade(drafts.data.drafts, workspaceId) : [];
  const open = items.filter((item) => !item.done);
  const done = items.filter((item) => item.done);

  return (
    <>
      <h1 ref={h1} tabIndex={-1}>
        Trends
      </h1>
      <VentureNote />
      <p>
        For each trend: download the video, add the sound in the TikTok or Instagram app, post it,
        then mark each account as posted here.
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
      {making.length > 0 && (
        <section className="trend-making" aria-labelledby="trends-making">
          <h2 id="trends-making" className="trend-section-heading">
            Being made ({making.length})
          </h2>
          <p className="meta">
            Each appears under To post once its video is made. Nothing to do unless one could not be
            made, or needs footage from your PC.
          </p>
          <ul className="plain-list" aria-label="Trends being made">
            {making.map((draft) => (
              <TrendDraftCard key={draft.id} draft={draft} onChanged={draftChanged} />
            ))}
          </ul>
        </section>
      )}
      {state.status === 'ready' &&
        (items.length === 0 ? (
          <p className="empty">
            There are no trend posts{ventureName === undefined ? '' : ` in ${ventureName}`}. To make
            one, open a post and switch on Trend.
          </p>
        ) : (
          <>
            <h2 className="trend-section-heading">To post ({open.length})</h2>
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
            {item.trendUseBy !== null && (
              <p className={item.pastUseBy && !item.done ? 'trend-useby overdue' : 'trend-useby'}>
                {item.pastUseBy ? (
                  <strong>Past its use-by date ({formatDay(item.trendUseBy)})</strong>
                ) : (
                  <>Use by {formatDay(item.trendUseBy)}</>
                )}
              </p>
            )}
            <p className="trend-sound">
              <span className="trend-label">Sound to use</span>{' '}
              <TrendSoundValue sound={item.trendSound} />
            </p>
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
  const [sending, setSending] = useState(false);
  const rules = PLATFORM_RULES[account.platform];
  const name = formatPlatformAccount(account.platform, account.handle);
  // A TikTok account linked to Postiz: the video goes to its TikTok inbox from here.
  const viaPostiz =
    account.platform === 'tiktok' && account.postizChannel !== null && item.video !== null;

  async function sendToTiktok() {
    setError(undefined);
    setSending(true);
    try {
      const { sentAt } = await sendToTiktokInbox(account.variantId);
      onChanged(
        { ...account, sentToInboxAt: sentAt },
        `Sent to the TikTok inbox: ${name}, ${title}.`,
      );
    } catch (caught) {
      setError(toApiError(caught).message);
    } finally {
      setSending(false);
    }
  }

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
      <details className="trend-caption-more">
        <summary>Show caption</summary>
        <p className="trend-caption caption-text">
          {account.caption === '' ? 'No caption.' : account.caption}
        </p>
      </details>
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
          {viaPostiz ? (
            <TiktokInbox
              account={account}
              name={name}
              timeZone={item.workspaceTimezone}
              sending={sending}
              disabled={pending}
              onSend={() => void sendToTiktok()}
            />
          ) : (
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
          )}
          <details className="trend-address" open={urlError !== undefined}>
            <summary>Add the post’s address (optional)</summary>
            <TextField
              label={`Post address on ${rules.label} (optional)`}
              hint="Paste it once it is up, if you want to keep it."
              value={postUrl}
              onChange={setPostUrl}
              error={urlError}
            />
          </details>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={pending || sending}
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

/**
 * "Send to TikTok" for a TikTok account linked to Postiz: Postiz puts the video and caption in the
 * account's TikTok inbox as a draft. The person adds the sound and posts it in the TikTok app.
 */
function TiktokInbox({
  account,
  name,
  timeZone,
  sending,
  disabled,
  onSend,
}: {
  readonly account: TrendAccountDto;
  readonly name: string;
  readonly timeZone: string;
  readonly sending: boolean;
  readonly disabled: boolean;
  readonly onSend: () => void;
}) {
  const sentAt = account.sentToInboxAt;
  return (
    <div className="trend-inbox">
      {sentAt === null ? (
        <p>
          Send to TikTok puts the video and the caption in the TikTok inbox of {name} as a draft,
          through Postiz. Then you add the sound on your phone.
        </p>
      ) : (
        <div className="notice" role="note">
          <p>Sent to the TikTok inbox at {formatWhen(sentAt, timeZone)}.</p>
          <p>On your phone:</p>
          <ol>
            <li>Open TikTok.</li>
            <li>Open the draft in your Inbox.</li>
            <li>Tap Add sound and use the sound above.</li>
            <li>Post it, then press Mark as posted here.</li>
          </ol>
          <p>
            Finish the draft within {TIKTOK_INBOX_HOURS} hours of sending it. TikTok deletes it
            after that.
          </p>
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={sending || disabled}
          aria-label={`${sentAt === null ? 'Send to TikTok' : 'Send to TikTok again'}: ${name}`}
          onClick={onSend}
        >
          {sentAt === null ? 'Send to TikTok' : 'Send to TikTok again'}
        </button>
      </div>
      {sending && (
        <p role="status">Sending the video to TikTok through Postiz. This can take a minute.</p>
      )}
      {sentAt !== null && (
        <p className="meta">
          Sending again puts another draft in the inbox. TikTok allows {TIKTOK_INBOX_DAILY_LIMIT}{' '}
          waiting drafts per account in {TIKTOK_INBOX_HOURS} hours.
        </p>
      )}
    </div>
  );
}
