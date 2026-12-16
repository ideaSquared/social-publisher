import { useId, useRef, useState } from 'react';
import { PLATFORM_RULES, draftShotsOf } from '@sp/contracts';
import type { DraftDto } from '@sp/contracts';
import { deleteDraft, requeueDraft, toApiError } from '../api/client.js';
import { formatDay } from '../format.js';
import { ConfirmDelete } from './ConfirmDelete.js';
import { TrendSoundValue } from './TrendSoundValue.js';

/** A number of seconds as the shot list writes it: "3", "2.5". */
function seconds(value: number): string {
  return String(Number(value.toFixed(3)));
}

/**
 * The shots of a draft that needs game footage: what trend_build.py records in Muck In on the
 * owner's PC (the home server's builder never takes it).
 */
export function ShotList({ draft }: { readonly draft: DraftDto }) {
  const shots = draftShotsOf(draft.content);
  return (
    <div className="draft-shots" role="group" aria-label={`Shots to record for ${draft.title}`}>
      <h4>Made on your PC from Muck In footage</h4>
      <p className="draft-status">
        In the <code>social-generator</code> folder, run <code>python trend_build.py --game</code>.
        It records these shots in the game and builds the video. The home server never builds it.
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

const STATE_TEXT: Readonly<Record<'queued' | 'building' | 'failed', string>> = {
  queued: 'Waiting to be made',
  building: 'Being made now',
  failed: 'Could not be made',
};

/**
 * A trend that is still being made, on the Trends page: what it is, its sound and use-by date,
 * and, when it could not be made, why and a button to try again. Once made, it is a trend post.
 */
export function TrendDraftCard({
  draft,
  onChanged,
}: {
  readonly draft: DraftDto;
  readonly onChanged: (line: string) => void;
}) {
  const headingId = useId();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const state = draft.state === 'failed' || draft.state === 'building' ? draft.state : 'queued';
  const local = draft.buildOn === 'local';

  async function buildAgain() {
    setPending(true);
    setProblem(undefined);
    try {
      await requeueDraft(draft.id);
      onChanged(`${draft.title}: put back in the queue to be made.`);
    } catch (error) {
      setProblem(toApiError(error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="trend-draft">
      <article aria-labelledby={headingId}>
        <div className="draft-head">
          <h3 id={headingId}>{draft.title}</h3>
          <span
            className={`status-chip ${state === 'failed' ? 'status-failed' : state === 'building' ? 'status-publishing' : 'status-draft'}`}
          >
            <span className="status-dot" aria-hidden="true" />
            {STATE_TEXT[state]}
          </span>
        </div>
        <p className="meta">
          {draft.brandName} ·{' '}
          {[draft.platform, ...draft.alsoPostTo].map((p) => PLATFORM_RULES[p].label).join(', ')}
          {draft.trendUseBy !== null && <> · Use by {formatDay(draft.trendUseBy)}</>}
        </p>
        <p>
          <strong>Sound to use:</strong> <TrendSoundValue sound={draft.trendSound} />
        </p>
        {local && state !== 'failed' && <ShotList draft={draft} />}
        {!local && state !== 'failed' && (
          <p className="meta">The server makes the video by itself, within 30 minutes.</p>
        )}
        {state === 'failed' && (
          <div
            className="draft-messages draft-messages-error"
            role="group"
            aria-label="Why it could not be made"
          >
            <h4>Why it could not be made</h4>
            {draft.resultMessages.length === 0 ? (
              <p>No reason was given.</p>
            ) : (
              <ul>
                {draft.resultMessages.map((message, index) => (
                  <li key={`${index}-${message.rule}`}>
                    <strong>{message.level === 'error' ? 'Error' : 'Warning'}</strong> ·{' '}
                    <code>{message.rule}</code>
                    {message.detail !== '' && <> · {message.detail}</>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {problem !== undefined && (
          <p className="form-error" role="alert">
            <span className="error-prefix">Error: </span>
            {problem}
          </p>
        )}
        {draft.canManage &&
          (deleting ? (
            <ConfirmDelete
              groupLabel={`Confirm deleting ${draft.title}`}
              question="Delete this trend? It will not be made. This cannot be undone."
              cancelRef={cancel}
              remove={() => deleteDraft(draft.id)}
              onCancel={() => setDeleting(false)}
              onDeleted={() => onChanged(`${draft.title}: deleted.`)}
            />
          ) : (
            <div className="actions">
              {state === 'failed' && (
                <button type="button" disabled={pending} onClick={() => void buildAgain()}>
                  Try again
                </button>
              )}
              {draft.postId === null && (
                <button
                  type="button"
                  className="secondary"
                  disabled={pending}
                  onClick={() => {
                    setDeleting(true);
                    queueMicrotask(() => cancel.current?.focus());
                  }}
                >
                  Delete
                </button>
              )}
            </div>
          ))}
      </article>
    </li>
  );
}
