import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import {
  APPROVAL_STATE_LABELS,
  PLATFORM_RULES,
  POST_FORMAT_LABELS,
  describePlannedSlot,
  draftShotsOf,
  plannedSlotOf,
  trendSoundLink,
} from '@sp/contracts';
import type { DraftDto, DraftState, UpdateDraftResponse } from '@sp/contracts';
import {
  deleteDraft,
  listDrafts,
  rejectDraft,
  reopenDraft,
  requeueDraft,
  toApiError,
} from '../api/client.js';
import { useAttention } from '../attention.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { ConfirmDelete } from '../components/ConfirmDelete.js';
import { DraftEditForm } from '../components/DraftEditForm.js';
import { TextAreaField } from '../components/fields.js';
import { VentureNote } from '../components/VentureNote.js';
import { formatDay } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

interface SectionDef {
  readonly id: string;
  readonly heading: string;
  readonly states: readonly DraftState[];
  readonly explain: string;
  /** Closed until asked for: nothing in it needs doing on this page. */
  readonly folded?: boolean;
}

/** In the order the person needs them: problems first, then what is queued. */
const SECTIONS: readonly SectionDef[] = [
  {
    id: 'failed',
    heading: 'Could not be built',
    states: ['failed'],
    explain:
      'The generator tried to build these and could not. Read the messages, edit the draft if it needs changing, then choose Build again.',
  },
  {
    id: 'waiting',
    heading: 'Waiting to be built',
    states: ['queued', 'building'],
    explain: 'These are queued for the generator, or are being built now.',
  },
  {
    id: 'built',
    heading: 'Built',
    states: ['built'],
    explain:
      'A post was made from each of these. Approve the post in Needs approval. A trend needs no approval: post it by hand from Trends.',
    folded: true,
  },
  {
    id: 'rejected',
    heading: 'Rejected',
    states: ['rejected'],
    explain: 'These will not be built. Reopen one to put it back in the queue.',
    folded: true,
  },
];

const STATE_CHIP: Readonly<Record<DraftState, { readonly cls: string; readonly label: string }>> = {
  failed: { cls: 'status-failed', label: 'Could not be built' },
  queued: { cls: 'status-draft', label: 'Waiting to be built' },
  building: { cls: 'status-publishing', label: 'Being built now' },
  built: { cls: 'status-published', label: 'Built' },
  rejected: { cls: 'approval-rejected', label: 'Rejected' },
};

/** The "Drafts" page: what the weekly task wrote, before a post is built from it. */
export function DraftsPage() {
  useDocumentTitle('Drafts');
  const { venture } = useVenture();
  const { refresh } = useAttention();
  const [version, setVersion] = useState(0);
  const { state } = useResource(
    useCallback(
      (signal: AbortSignal) => {
        void version;
        return listDrafts({}, signal);
      },
      [version],
    ),
  );
  const [report, setReport] = useState<readonly string[]>([]);
  const { hash } = useLocation();

  const reload = (): void => {
    setVersion((current) => current + 1);
    refresh();
  };
  const done = (line: string): void => setReport((current) => [...current, line]);

  // A link to /drafts#<id> scrolls to that draft once the list has arrived.
  useEffect(() => {
    if (state.status !== 'ready' || hash.length < 2) return;
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView?.();
  }, [state.status, hash]);

  return (
    <>
      <h1>Drafts</h1>
      <VentureNote />
      <p className="draft-intro">
        Drafts are built into posts by themselves. You only need this page when a draft could not be
        built. Approve finished posts in <Link to="/needs-approval">Needs approval</Link>. Post
        trends from <Link to="/trends">Trends</Link>.
      </p>
      {report.length > 0 && (
        <section className="panel" role="status" aria-label="What was done">
          <h2>Done</h2>
          <ul>
            {report.map((line, index) => (
              <li key={`${index}-${line}`}>{line}</li>
            ))}
          </ul>
        </section>
      )}
      {state.status === 'loading' && <p role="status">Loading drafts.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' && (
        <DraftSections
          drafts={
            venture === undefined
              ? state.data.drafts
              : state.data.drafts.filter((draft) => draft.workspaceId === venture.id)
          }
          where={venture === undefined ? '' : ` in ${venture.name}`}
          reload={reload}
          done={done}
        />
      )}
    </>
  );
}

function DraftSections({
  drafts,
  where,
  reload,
  done,
}: {
  readonly drafts: readonly DraftDto[];
  readonly where: string;
  readonly reload: () => void;
  readonly done: (line: string) => void;
}) {
  if (drafts.length === 0) {
    return (
      <p className="empty">
        There are no drafts{where}. A draft appears here when the weekly task writes one.
      </p>
    );
  }
  return (
    <>
      {SECTIONS.map((section) => {
        const inSection = drafts.filter((draft) => section.states.includes(draft.state));
        if (inSection.length === 0) return null;
        const cards = (
          <>
            <p className="meta">
              {inSection.length} {inSection.length === 1 ? 'draft' : 'drafts'}. {section.explain}
            </p>
            {inSection.map((draft) => (
              <DraftCard key={draft.id} draft={draft} reload={reload} done={done} />
            ))}
          </>
        );
        return (
          <section
            key={section.id}
            className="draft-section"
            aria-labelledby={`drafts-${section.id}`}
          >
            {section.folded === true ? (
              <details className="draft-section-fold">
                <summary>
                  <h2 id={`drafts-${section.id}`}>
                    {section.heading} ({inSection.length})
                  </h2>
                </summary>
                {cards}
              </details>
            ) : (
              <>
                <h2 id={`drafts-${section.id}`}>{section.heading}</h2>
                {cards}
              </>
            )}
          </section>
        );
      })}
    </>
  );
}

function platformName(platform: DraftDto['platform']): string {
  return PLATFORM_RULES[platform].label;
}

function plannedText(draft: DraftDto): string {
  const slot = plannedSlotOf(draft);
  if (slot === null) return 'No planned day';
  const text = slot.kind === 'date' ? formatDay(slot.date) : describePlannedSlot(slot);
  // A trend is posted by hand and never scheduled, so its planned day is kept but not used.
  return draft.kind === 'trend' ? `${text} (not used for a trend)` : text;
}

/** The use-by date of a trend draft. Its sound is shown on the card itself. */
function TrendFacts({ draft }: { readonly draft: DraftDto }) {
  return (
    <>
      <dt>Use by</dt>
      <dd>{draft.trendUseBy === null ? 'No date given' : formatDay(draft.trendUseBy)}</dd>
    </>
  );
}

/** The sound to use for a trend, shown on the card: it is what the owner needs when posting. */
function TrendSound({ draft }: { readonly draft: DraftDto }) {
  const link = trendSoundLink(draft.trendSound);
  return (
    <p className="draft-trend-sound">
      <strong>Sound to use:</strong>{' '}
      {draft.trendSound === null ? (
        'No sound given. Use the trend’s own sound.'
      ) : link !== null ? (
        <a href={link} target="_blank" rel="noreferrer">
          {draft.trendSound}
        </a>
      ) : (
        draft.trendSound
      )}
    </p>
  );
}

/** A number of seconds as the shot list writes it: "3", "2.5". */
function seconds(value: number): string {
  return String(Number(value.toFixed(3)));
}

/**
 * The shots of a draft that needs game footage: what to record on the owner's PC, where
 * trend_build.py builds it (the home server's builder never takes it).
 */
function ShotList({ draft }: { readonly draft: DraftDto }) {
  const shots = draftShotsOf(draft.content);
  return (
    <div className="draft-shots" role="group" aria-label={`Shots to record for ${draft.title}`}>
      <h4>Shots to record</h4>
      <p className="draft-status">
        Built on the owner&apos;s PC from Muck In footage, with trend_build.py. The home server
        never builds it.
      </p>
      {shots.length === 0 ? (
        <p className="draft-status">No shots are listed in the content script.</p>
      ) : (
        <ol>
          {shots.map((shot, index) => (
            <li key={`${index}-${shot.start}`}>
              {seconds(shot.start)}–{seconds(shot.end)} s ({seconds(shot.end - shot.start)} s):{' '}
              <strong>{shot.name}</strong>
              {shot.description !== '' && <> — {shot.description}</>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

type Mode = 'view' | 'edit' | 'reject' | 'delete';

function DraftCard({
  draft,
  reload,
  done,
}: {
  readonly draft: DraftDto;
  readonly reload: () => void;
  readonly done: (line: string) => void;
}) {
  const headingId = useId();
  const [mode, setMode] = useState<Mode>('view');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [note, setNote] = useState('');
  const cancel = useRef<HTMLButtonElement | null>(null);
  const chip = STATE_CHIP[draft.state];
  const { state } = draft;

  /** Runs one change. Errors stay on the card as plain messages. */
  async function run(send: () => Promise<string>): Promise<void> {
    setPending(true);
    setProblem(undefined);
    try {
      const message = await send();
      done(`${draft.title}: ${message}`);
      reload();
    } catch (error) {
      setProblem(toApiError(error).message);
    } finally {
      setPending(false);
    }
  }

  const choose = (next: Mode): void => {
    setProblem(undefined);
    setMode(next);
    if (next === 'reject' || next === 'delete') queueMicrotask(() => cancel.current?.focus());
  };

  const saved = (response: UpdateDraftResponse): void => {
    const lines =
      response.outcome === 'unchanged'
        ? 'Nothing was changed.'
        : response.draft.state === 'rejected'
          ? 'Saved. It stays rejected.'
          : 'Saved. It is waiting to be built.';
    done(
      [
        `${draft.title}: ${lines}`,
        ...response.warnings.map((warning) => `Warning: ${warning}`),
      ].join(' '),
    );
    setMode('view');
    reload();
  };

  return (
    <article className="approval-card draft-card" id={draft.id} aria-labelledby={headingId}>
      <div className="draft-head">
        <h3 id={headingId}>{draft.title}</h3>
        {(draft.kind === 'trend' || draft.buildOn === 'local') && (
          <span className="draft-tags">
            {draft.kind === 'trend' && <span className="post-kind-tag">Trend</span>}
            {draft.buildOn === 'local' && <span className="post-kind-tag">Needs game footage</span>}
          </span>
        )}
        <span className={`status-chip ${chip.cls}`}>
          <span className="status-dot" aria-hidden="true" />
          {chip.label}
        </span>
      </div>
      <p className="meta draft-summary">
        {draft.brandName} · {[draft.platform, ...draft.alsoPostTo].map(platformName).join(', ')}
        {draft.kind === 'trend' && draft.trendUseBy !== null && (
          <> · Use by {formatDay(draft.trendUseBy)}</>
        )}
      </p>
      {draft.kind === 'trend' && <TrendSound draft={draft} />}
      {draft.buildOn === 'local' && state !== 'built' && <ShotList draft={draft} />}

      {state === 'building' && (
        <p className="draft-status" role="note">
          This draft is being built now.
          {draft.claimedBy !== null && ` Builder: ${draft.claimedBy}.`} Changing it now puts it back
          in the queue.
        </p>
      )}
      {state === 'built' && (
        <p className="draft-status">
          {draft.postId !== null ? (
            <>
              <Link to={`/posts/${encodeURIComponent(draft.postId)}`}>
                Open the post
                {draft.postApprovalState !== null &&
                  ` (${APPROVAL_STATE_LABELS[draft.postApprovalState]})`}
              </Link>
              {draft.kind === 'trend' && (
                <>
                  . Post it by hand from <Link to="/trends">Trends</Link>.
                </>
              )}
            </>
          ) : (
            'The post has not been linked to this draft yet.'
          )}
        </p>
      )}
      {state === 'rejected' && (
        <p className="draft-status">
          {draft.rejectedNote !== null && draft.rejectedNote !== ''
            ? `Reason given: ${draft.rejectedNote}`
            : 'No reason was given.'}
        </p>
      )}

      {draft.resultMessages.length > 0 && (
        <div
          className={state === 'failed' ? 'draft-messages draft-messages-error' : 'draft-messages'}
          role="group"
          aria-label={state === 'failed' ? 'Why it could not be built' : 'Messages from the build'}
        >
          <h4>{state === 'failed' ? 'Why it could not be built' : 'Messages from the build'}</h4>
          <ul>
            {draft.resultMessages.map((message, index) => (
              <li key={`${index}-${message.rule}`}>
                <strong>{message.level === 'error' ? 'Error' : 'Warning'}</strong> · Rule:{' '}
                <code>{message.rule}</code>
                {message.detail !== '' && <> · {message.detail}</>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {mode === 'edit' ? (
        <DraftEditForm draft={draft} onSaved={saved} onCancel={() => choose('view')} />
      ) : (
        <details className="draft-more">
          <summary>Details: script, sources and settings</summary>
          <dl className="draft-facts">
            <dt>Brand</dt>
            <dd>
              {draft.brandName} ({draft.workspaceName})
            </dd>
            <dt>Format</dt>
            <dd>{POST_FORMAT_LABELS[draft.format]}</dd>
            <dt>Main platform</dt>
            <dd>{platformName(draft.platform)}</dd>
            <dt>Also post to</dt>
            <dd>
              {draft.alsoPostTo.length === 0
                ? 'No other platform'
                : draft.alsoPostTo.map(platformName).join(', ')}
            </dd>
            <dt>Campaign</dt>
            <dd>{draft.campaignName ?? 'No campaign'}</dd>
            <dt>Planned day</dt>
            <dd>{plannedText(draft)}</dd>
            {draft.kind === 'trend' && <TrendFacts draft={draft} />}
            <dt>Key</dt>
            <dd>{draft.key}</dd>
            {draft.pillar !== '' && (
              <>
                <dt>Pillar</dt>
                <dd>{draft.pillar}</dd>
              </>
            )}
            {draft.link !== null && (
              <>
                <dt>Link</dt>
                <dd>
                  <a href={draft.link} target="_blank" rel="noreferrer">
                    {draft.link}
                  </a>
                </dd>
              </>
            )}
            {draft.music !== '' && (
              <>
                <dt>Music</dt>
                <dd>{draft.music}</dd>
              </>
            )}
          </dl>
          <h4>Content script</h4>
          <pre
            className="draft-content"
            tabIndex={0}
            aria-label={`Content script of ${draft.title}`}
          >
            {draft.content}
          </pre>
          {draft.checkNotes !== '' && (
            <div className="approval-notes" role="note" aria-label="Check before approving">
              <h4>Check before approving</h4>
              <p>{draft.checkNotes}</p>
            </div>
          )}
          <h4>Sources</h4>
          {draft.sources.length === 0 ? (
            <p className="draft-no-sources" role="note">
              <strong>No sources given.</strong> Nothing here shows where the claims came from.
              Check each claim yourself before you approve the post.
            </p>
          ) : (
            <div className="table-scroll">
              <table className="draft-sources">
                <caption className="visually-hidden">Sources for {draft.title}</caption>
                <thead>
                  <tr>
                    <th scope="col">Claim</th>
                    <th scope="col">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.sources.map((row, index) => (
                    <tr key={`${index}-${row.claim}`}>
                      <td>{row.claim}</td>
                      <td>{row.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      )}

      {problem !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}

      {!draft.canManage ? (
        <p className="meta">You can see this draft, but you cannot change it.</p>
      ) : mode === 'reject' ? (
        <ConfirmAction
          groupLabel={`Confirm rejecting ${draft.title}`}
          question="Reject this draft? It will not be built. It stays under Rejected, and you can reopen it."
          confirmLabel="Reject draft"
          pending={pending}
          cancelRef={cancel}
          onConfirm={() =>
            void run(async () => {
              await rejectDraft(draft.id, note.trim() === '' ? {} : { note: note.trim() });
              setMode('view');
              return 'Rejected.';
            })
          }
          onCancel={() => choose('view')}
        >
          <TextAreaField label="Reason (optional)" rows={2} value={note} onChange={setNote} />
        </ConfirmAction>
      ) : mode === 'delete' ? (
        <ConfirmDelete
          groupLabel={`Confirm deleting ${draft.title}`}
          question="Delete this draft? This cannot be undone."
          cancelRef={cancel}
          remove={() => deleteDraft(draft.id)}
          onCancel={() => choose('view')}
          onDeleted={() => {
            done(`${draft.title}: Deleted.`);
            reload();
          }}
        />
      ) : mode === 'view' ? (
        <div className="approval-actions">
          <button type="button" disabled={pending} onClick={() => choose('edit')}>
            Edit
          </button>
          {state === 'rejected' && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  await reopenDraft(draft.id);
                  return 'Reopened. It is waiting to be built.';
                })
              }
            >
              Reopen
            </button>
          )}
          {(state === 'failed' || state === 'built') && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  await requeueDraft(draft.id);
                  return 'Put back in the queue. It is waiting to be built.';
                })
              }
            >
              Build again
            </button>
          )}
          {state !== 'rejected' && (
            <button type="button" disabled={pending} onClick={() => choose('reject')}>
              Reject
            </button>
          )}
          {draft.postId === null && (
            <button type="button" disabled={pending} onClick={() => choose('delete')}>
              Delete
            </button>
          )}
        </div>
      ) : null}
    </article>
  );
}
