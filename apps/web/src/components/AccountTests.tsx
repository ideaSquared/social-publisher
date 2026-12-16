import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Dispatch, FormEvent, SetStateAction } from 'react';
import {
  ACCOUNT_TEST_STEP_LABELS,
  DEFAULT_TEST_CAPTION,
  DEFAULT_TIKTOK_TEST_CAPTION,
  PLATFORM_RULES,
  TEST_CAPTION_MAX,
  TIKTOK_MUSIC_USAGE_URL,
  TIKTOK_TEST_NO_PRIVATE_MESSAGE,
  TIKTOK_TEST_PRIVACY,
  formatAccountName,
  formatPlatformAccount,
} from '@sp/contracts';
import type {
  AccountLastTestDto,
  AccountListItemDto,
  AccountTestDto,
  AccountTestStepDto,
  AccountTestStepStatus,
  Platform,
  StartAccountTestsResponse,
} from '@sp/contracts';
import {
  ACCOUNT_TEST_IMAGE_URL,
  ACCOUNT_TEST_VIDEO_URL,
  getTiktokCreatorInfo,
  listAccountTests,
  resolveAccountTest,
  retryTestDelete,
  startAccountTests,
  toApiError,
} from '../api/client.js';
import { useResource } from '../hooks.js';
import { formatDuration, formatUtcDateTime } from '../format.js';
import { ConfirmAction } from './ConfirmAction.js';

/** How soon a running test is looked at again: quickly at first, then less often. */
export function pollDelay(polls: number): number {
  return polls < 10 ? 1000 : 3000;
}

/**
 * An account the app can test: it posts there, it is connected, and the person manages it. A
 * TikTok account that posts through Postiz is not: its test video would be public.
 */
export function isTestable(account: AccountListItemDto, canManage: boolean): boolean {
  return (
    canManage &&
    account.publishMode === 'automatic' &&
    account.connectionStatus === 'connected' &&
    account.postiz === null
  );
}

/**
 * The last test in one line, for the account's panel. What is left to do about a test post is
 * said under Status, so it is not repeated here.
 */
export function lastTestedText(account: {
  readonly publishMode: 'automatic' | 'manual';
  readonly lastTest: AccountLastTestDto | null;
  readonly platform?: Platform;
}): string {
  if (account.publishMode === 'manual') {
    return 'The app does not post here, so there is nothing to test.';
  }
  const test = account.lastTest;
  if (test === null) return 'Not tested yet.';
  if (test.status === 'queued') return 'Waiting to be tested.';
  if (test.status === 'running') return 'Being tested now.';
  const when = test.finishedAt === null ? '' : `, ${formatUtcDateTime(test.finishedAt)}`;
  const took = test.durationMs === null ? '' : ` (${formatDuration(test.durationMs)})`;
  return `Last tested: ${test.status === 'passed' ? 'passed' : 'failed'}${when}${took}.`;
}

// ---------- The confirmation ----------

function deletionSentence(account: AccountListItemDto, ticked: boolean): string {
  const label = PLATFORM_RULES[account.platform].label;
  if (account.platform === 'tiktok') {
    return `TikTok does not let apps delete posts. The test video is posted as "Only me", and you delete it in TikTok afterwards.${ticked ? '' : ' This account is not ticked.'}`;
  }
  if (account.platform === 'youtube') {
    return 'The test video is uploaded as private, so nobody else can see it. The app deletes it itself and checks that it is gone.';
  }
  if (account.appDeletion === 'by_hand') {
    return `${label} has refused to let this app delete posts, so you would have to delete the test post on ${label} yourself. This account is not ticked.`;
  }
  if (account.appDeletion === 'unknown') {
    return `The app has not tried deleting on ${label} yet. It will try. If ${label} refuses, you will have to delete the test post on ${label} yourself.`;
  }
  return 'The app deletes the test post itself.';
}

/**
 * What the confirmation shows for a TikTok account: who it is (read from TikTok now), that the
 * video is posted as "Only me", and TikTok's consent line as a box that must be ticked. TikTok's
 * content sharing guidelines ask for the person to see and agree to this before anything is posted.
 */
function TiktokTestRow({
  account,
  ticked,
  consent,
  onConsent,
  onUsable,
}: {
  readonly account: AccountListItemDto;
  readonly ticked: boolean;
  readonly consent: boolean;
  readonly onConsent: (value: boolean) => void;
  readonly onUsable: (usable: boolean) => void;
}) {
  const consentId = useId();
  const { state } = useResource(
    useCallback((signal: AbortSignal) => getTiktokCreatorInfo(account.id, signal), [account.id]),
  );
  const creator = state.status === 'ready' ? state.data : undefined;
  const offersPrivate = creator?.privacyOptions.includes(TIKTOK_TEST_PRIVACY) ?? false;
  const usable = creator !== undefined && offersPrivate;
  useEffect(() => {
    onUsable(usable);
    // The parent keeps a map keyed by account: report again only when the answer changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usable]);
  return (
    <div className="test-tiktok">
      {state.status === 'loading' && <p className="meta">Reading this account from TikTok.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message} This account cannot be tested until TikTok answers.
        </p>
      )}
      {creator !== undefined && (
        <>
          <p>
            Posting as{' '}
            <strong>
              {creator.nickname === ''
                ? formatAccountName('tiktok', account.handle)
                : creator.nickname}
            </strong>
            {creator.username !== '' && ` (@${creator.username})`}.
          </p>
          {offersPrivate ? (
            <p>
              Who can view it: <strong>Only me</strong>. Comments, Duet and Stitch are off. It is
              not commercial content.
            </p>
          ) : (
            <p className="form-error" role="alert">
              <span className="error-prefix">Error: </span>
              {TIKTOK_TEST_NO_PRIVATE_MESSAGE}
            </p>
          )}
        </>
      )}
      {usable && (
        <label className="check" htmlFor={consentId}>
          <input
            id={consentId}
            type="checkbox"
            checked={consent}
            disabled={!ticked}
            onChange={(event) => onConsent(event.target.checked)}
          />{' '}
          <span>
            By posting, you agree to TikTok&rsquo;s{' '}
            <a href={TIKTOK_MUSIC_USAGE_URL} target="_blank" rel="noreferrer noopener">
              Music Usage Confirmation
            </a>
          </span>
        </label>
      )}
    </div>
  );
}

/** Says plainly what a test does and asks which accounts to test. Nothing is posted before Confirm. */
export function TestConfirmation({
  accounts,
  onStarted,
  onCancel,
}: {
  readonly accounts: readonly AccountListItemDto[];
  readonly onStarted: (response: StartAccountTestsResponse) => void;
  readonly onCancel: () => void;
}) {
  const headingId = useId();
  const captionId = useId();
  const section = useRef<HTMLElement | null>(null);
  const [caption, setCaption] = useState(
    accounts.length === 1 && accounts[0]?.platform === 'tiktok'
      ? DEFAULT_TIKTOK_TEST_CAPTION
      : DEFAULT_TEST_CAPTION,
  );
  // TikTok accounts the person agreed to TikTok's Music Usage Confirmation for, and the ones TikTok
  // said can be tested ("Only me" offered, creator info read).
  const [consented, setConsented] = useState<ReadonlySet<string>>(new Set());
  const [usable, setUsable] = useState<ReadonlySet<string>>(new Set());
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(accounts.filter((account) => account.appDeletion !== 'by_hand').map((a) => a.id)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const single = accounts.length === 1 ? accounts[0] : undefined;

  // The confirmation takes focus, and gives it back to the button that opened it.
  useEffect(() => {
    const opener = document.activeElement;
    section.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const flag = (
    set: Dispatch<SetStateAction<ReadonlySet<string>>>,
    id: string,
    on: boolean,
  ): void =>
    set((current) => {
      if (current.has(id) === on) return current;
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const toggle = (id: string): void =>
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const chosen = accounts.filter((account) => ticked.has(account.id));
    if (chosen.length === 0 || busy || !ready) return;
    setBusy(true);
    setError(undefined);
    startAccountTests({
      accountIds: chosen.map((account) => account.id),
      caption: caption.trim(),
      confirmManualDeletion: chosen
        .filter((account) => account.appDeletion === 'by_hand')
        .map((account) => account.id),
      tiktokConsent: chosen
        .filter((account) => account.platform === 'tiktok' && consented.has(account.id))
        .map((account) => account.id),
    }).then(
      (response) => onStarted(response),
      (failure: unknown) => {
        setError(toApiError(failure).message);
        setBusy(false);
      },
    );
  };

  const chosenTiktok = accounts.filter((a) => ticked.has(a.id) && a.platform === 'tiktok');
  const chosenYoutube = accounts.filter((a) => ticked.has(a.id) && a.platform === 'youtube');
  const chosenOther = accounts.filter(
    (a) => ticked.has(a.id) && a.platform !== 'tiktok' && a.platform !== 'youtube',
  );
  const hasTiktok = accounts.some((a) => a.platform === 'tiktok');
  const hasYoutube = accounts.some((a) => a.platform === 'youtube');
  const hasOther = accounts.some((a) => a.platform !== 'tiktok' && a.platform !== 'youtube');
  // A ticked TikTok account needs creator info that offers "Only me", and the consent ticked.
  const ready = chosenTiktok.every((a) => usable.has(a.id) && consented.has(a.id));
  const platforms = [
    ...new Set(
      accounts.filter((a) => ticked.has(a.id)).map((a) => PLATFORM_RULES[a.platform].label),
    ),
  ];
  const limits =
    platforms.length === 0
      ? 'the platform'
      : platforms.length === 1
        ? `${platforms[0] ?? ''}`
        : 'each platform';

  return (
    <section ref={section} tabIndex={-1} className="panel test-confirm" aria-labelledby={headingId}>
      <h2 id={headingId}>
        {single === undefined
          ? 'Test all connected accounts'
          : `Test ${formatPlatformAccount(single.platform, single.handle)}`}
      </h2>
      {(chosenOther.length > 0 || (chosenTiktok.length === 0 && chosenYoutube.length === 0)) && (
        <p>
          <strong>A real post will appear publicly</strong> on{' '}
          {single === undefined ? 'each account you tick' : 'this account'} for a short time.
          Followers may see it, or be notified. The app then deletes it and checks that it is gone.
        </p>
      )}
      {chosenTiktok.length > 0 && (
        <p>
          <strong>A test video will be posted to TikTok as &ldquo;Only me&rdquo;</strong>, so only
          the TikTok account itself can see it. The app cannot delete TikTok posts: you delete the
          test video in TikTok afterwards.
        </p>
      )}
      {chosenYoutube.length > 0 && (
        <p>
          <strong>A test video will be uploaded to YouTube as private</strong>, so only the channel
          itself can see it. The app then deletes it and checks that it is gone. An upload uses one
          of the app&rsquo;s 100 YouTube uploads a day, and the checks and the delete use a little
          of its daily quota.
        </p>
      )}
      <p>
        It counts toward {limits}&apos;s posting limits like any other post.
        {single === undefined &&
          ' The accounts are tested one after another, not at the same time.'}
      </p>
      <form onSubmit={submit}>
        {hasOther && (
          <figure className="test-preview">
            <img
              src={ACCOUNT_TEST_IMAGE_URL}
              alt="The test image: the words Connection test on a plain background"
              width={216}
              height={216}
            />
            <figcaption>The image that will be posted.</figcaption>
          </figure>
        )}
        {(hasTiktok || hasYoutube) && (
          <figure className="test-preview">
            <video
              controls
              preload="metadata"
              src={ACCOUNT_TEST_VIDEO_URL}
              width={162}
              aria-label="The test video: the words Connection test, Social Publisher and This post will be deleted on a plain background"
            >
              <track kind="captions" />
            </video>
            <figcaption>
              The video that will be posted to{' '}
              {hasTiktok && hasYoutube ? 'TikTok and YouTube' : hasYoutube ? 'YouTube' : 'TikTok'}{' '}
              (4 seconds, no picture added).
            </figcaption>
          </figure>
        )}
        <div className="field">
          <label htmlFor={captionId}>Caption of the test post</label>
          <textarea
            id={captionId}
            value={caption}
            rows={3}
            maxLength={TEST_CAPTION_MAX}
            onChange={(event) => setCaption(event.target.value)}
          />
        </div>
        <fieldset>
          <legend>{single === undefined ? 'Accounts to test' : 'Account'}</legend>
          <ul className="plain-list test-accounts">
            {accounts.map((account) => (
              <li key={account.id}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={ticked.has(account.id)}
                    onChange={() => toggle(account.id)}
                  />{' '}
                  {formatPlatformAccount(account.platform, account.handle)}
                  {single === undefined && ` (${account.workspaceName})`}
                </label>
                <p className="meta">{deletionSentence(account, ticked.has(account.id))}</p>
                {account.platform === 'tiktok' && (
                  <TiktokTestRow
                    account={account}
                    ticked={ticked.has(account.id)}
                    consent={consented.has(account.id)}
                    onConsent={(value) => flag(setConsented, account.id, value)}
                    onUsable={(value) => flag(setUsable, account.id, value)}
                  />
                )}
              </li>
            ))}
          </ul>
        </fieldset>
        {error !== undefined && (
          <p className="form-error" role="alert">
            <span className="error-prefix">Error: </span>
            {error}
          </p>
        )}
        <div className="actions">
          <button
            type="submit"
            disabled={busy || ticked.size === 0 || caption.trim() === '' || !ready}
          >
            {busy
              ? 'Starting.'
              : (hasTiktok || hasYoutube) && !hasOther
                ? 'Post a private test video'
                : 'Post a test and delete it'}
          </button>
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}

// ---------- A run ----------

const STEP_STATUS_WORDS: Readonly<Record<AccountTestStepStatus, string>> = {
  pending: 'Waiting',
  running: 'In progress',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  not_possible: 'Not possible',
};

const STEP_CHIP_CLASS: Readonly<Record<AccountTestStepStatus, string>> = {
  pending: 'status-draft',
  running: 'status-publishing',
  done: 'status-published',
  failed: 'status-failed',
  skipped: 'status-draft',
  not_possible: 'status-draft',
};

function stepLabel(step: AccountTestStepDto, test: AccountTestDto): string {
  if (step.step === 'on_platform') return `On ${PLATFORM_RULES[test.platform].label}`;
  if (step.step === 'processing') return `Processing at ${PLATFORM_RULES[test.platform].label}`;
  return ACCOUNT_TEST_STEP_LABELS[step.step];
}

function resultLine(test: AccountTestDto): string {
  if (test.status === 'queued') return 'Waiting for the test before it to finish.';
  if (test.status === 'running') return 'Testing now.';
  const took = test.durationMs === null ? '' : ` Took ${formatDuration(test.durationMs)}.`;
  if (test.status === 'passed' && test.platform === 'tiktok') {
    return test.leftForYou
      ? `Passed. ${test.message ?? ''}${took}`.trim()
      : `Passed. The test video was posted to TikTok as private. You said you deleted it.${took}`;
  }
  if (test.status === 'passed' && test.platform === 'youtube') {
    return `Passed. The test video was uploaded as private, found, deleted and confirmed gone.${took}`;
  }
  if (test.status === 'passed') {
    return `Passed. The test post was posted, found, deleted and confirmed gone.${took}`;
  }
  return `${test.message ?? 'The test failed.'}${took}`;
}

/** One test: its four steps, with a literal status and the time each has taken, and what it ended with. */
export function TestRun({
  test,
  canManage,
  onChanged,
}: {
  readonly test: AccountTestDto;
  readonly canManage: boolean;
  readonly onChanged: (test: AccountTestDto) => void;
}) {
  const headingId = useId();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const markButton = useRef<HTMLButtonElement | null>(null);
  const label = PLATFORM_RULES[test.platform].label;
  const name = formatPlatformAccount(test.platform, test.handle);

  useEffect(() => {
    if (confirming) cancel.current?.focus();
  }, [confirming]);

  const act = (call: () => Promise<AccountTestDto>): void => {
    setBusy(true);
    setError(undefined);
    call().then(
      (next) => {
        setBusy(false);
        setConfirming(false);
        onChanged(next);
      },
      (failure: unknown) => {
        setBusy(false);
        setConfirming(false);
        setError(toApiError(failure).message);
        markButton.current?.focus();
      },
    );
  };

  return (
    <section className="panel test-run" aria-labelledby={headingId}>
      <h3 id={headingId}>{name}</h3>
      <ol className="test-steps" aria-label={`Steps of the test of ${name}`}>
        {test.steps.map((step) => (
          <li key={step.step}>
            <span className="test-step-name">{stepLabel(step, test)}</span>
            <span className={`status-chip ${STEP_CHIP_CLASS[step.status]}`}>
              <span className="status-dot" aria-hidden="true" />
              {STEP_STATUS_WORDS[step.status]}
            </span>
            {step.durationMs !== null &&
              step.status !== 'skipped' &&
              step.status !== 'not_possible' && (
                <span className="meta">{formatDuration(step.durationMs)}</span>
              )}
            {step.status === 'not_possible' && step.message !== null && (
              <span className="meta">{step.message}</span>
            )}
          </li>
        ))}
      </ol>
      <p role="status" className={test.status === 'failed' ? 'test-failed' : undefined}>
        {resultLine(test)}
      </p>
      {(test.status === 'failed' || test.leftForYou) && test.address !== null && (
        <p>
          <a href={test.address} target="_blank" rel="noreferrer">
            Open the test {test.platform === 'tiktok' ? 'video' : 'post'} on {label}
          </a>
        </p>
      )}
      {error !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
      {canManage && test.leftForYou && (
        <div className="actions">
          <button
            type="button"
            ref={markButton}
            disabled={busy}
            onClick={() => act(() => resolveAccountTest(test.id))}
          >
            {busy ? 'Saving.' : 'I have deleted it'}
          </button>
        </div>
      )}
      {canManage && test.unresolved && !confirming && (
        <div className="actions">
          {test.canRetryDelete && (
            <button
              type="button"
              disabled={busy}
              onClick={() => act(() => retryTestDelete(test.id))}
            >
              Try deleting again
            </button>
          )}
          <button
            type="button"
            ref={markButton}
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            Mark as deleted
          </button>
        </div>
      )}
      {canManage && test.unresolved && confirming && (
        <ConfirmAction
          groupLabel={`Confirm marking the test post on ${name} as deleted`}
          question={`Delete the test post from ${name} on ${label} yourself, then confirm here that it is deleted. The app checks with ${label} where it can.`}
          confirmLabel="Confirm mark as deleted"
          pending={busy}
          cancelRef={cancel}
          onConfirm={() => act(() => resolveAccountTest(test.id))}
          onCancel={() => {
            setConfirming(false);
            markButton.current?.focus();
          }}
        />
      )}
    </section>
  );
}

// ---------- The section on the Accounts page ----------

/**
 * Everything about connection tests on the Accounts page. It reads the server's tests when it
 * opens, so a test started before a reload is shown running, and asks again until none is
 * queued or running. A test that needs dealing with stays until it has been.
 */
export function AccountTests({
  workspaceId,
  request,
  panel,
  canManageWorkspace,
  onCancelRequest,
  onStarted,
  onChanged,
}: {
  readonly workspaceId: string | undefined;
  /** The accounts the person asked to test, or undefined when they have not asked. */
  readonly request: readonly AccountListItemDto[] | undefined;
  /**
   * The open account panel. A request to test only that account is shown inside it, under
   * "Test this account", rather than at the top of the page behind the panel.
   */
  readonly panel?: { readonly accountId: string; readonly slot: HTMLElement | null } | undefined;
  readonly canManageWorkspace: (workspaceId: string) => boolean;
  readonly onCancelRequest: () => void;
  /** Tests were started. The caller closes the confirmation. */
  readonly onStarted: () => void;
  /** Something about the accounts may have changed (a test ended), so the list is read again. */
  readonly onChanged: () => void;
}) {
  const [tests, setTests] = useState<readonly AccountTestDto[]>([]);
  const [refused, setRefused] = useState<StartAccountTestsResponse['refused']>([]);
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [tick, setTick] = useState(0);
  const polls = useRef(0);
  const reported = useRef<ReadonlySet<string>>(new Set());

  // Read the tests when the page opens, and again after each wait while one is in flight.
  const active = tests.some((test) => test.status === 'queued' || test.status === 'running');
  useEffect(() => {
    const controller = new AbortController();
    const wait = tick === 0 ? 0 : pollDelay(polls.current);
    const timer = setTimeout(() => {
      listAccountTests(workspaceId, controller.signal).then(
        (list) => {
          if (controller.signal.aborted) return;
          setLoadError(undefined);
          setTests(list);
          // A test seen in flight stays on the page until it has ended and been read, even after
          // a reload, so its result is not lost.
          const inFlight = list.filter(
            (test) => test.status === 'queued' || test.status === 'running',
          );
          if (inFlight.length > 0) {
            setShown((current) => new Set([...current, ...inFlight.map((test) => test.id)]));
          }
          const finished = list.filter(
            (test) => test.status === 'passed' || test.status === 'failed',
          );
          const fresh = finished.filter((test) => !reported.current.has(test.id));
          if (fresh.length > 0) {
            reported.current = new Set([...reported.current, ...finished.map((test) => test.id)]);
            onChanged();
          }
          if (list.some((test) => test.status === 'queued' || test.status === 'running')) {
            polls.current += 1;
            setTick((value) => value + 1);
          }
        },
        (failure: unknown) => {
          if (controller.signal.aborted) return;
          setLoadError(toApiError(failure).message);
        },
      );
    }, wait);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
    // `tick` is what makes this run again; onChanged is read from the latest render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, tick]);

  const started = useCallback(
    (response: StartAccountTestsResponse): void => {
      setRefused(response.refused);
      setShown((current) => new Set([...current, ...response.tests.map((test) => test.id)]));
      setTests((current) => [
        ...response.tests,
        ...current.filter((test) => !response.tests.some((fresh) => fresh.id === test.id)),
      ]);
      polls.current = 0;
      setTick((value) => value + 1);
      onStarted();
    },
    [onStarted],
  );

  // On first load, show what is in flight or needs dealing with. After that, what was started here.
  const visible = tests
    .filter(
      (test) =>
        test.status === 'queued' ||
        test.status === 'running' ||
        test.unresolved ||
        test.leftForYou ||
        shown.has(test.id),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  const replace = (next: AccountTestDto): void => {
    setTests((current) => current.map((test) => (test.id === next.id ? next : test)));
    // What the person just dealt with stays on the page, now saying so.
    setShown((current) => new Set([...current, next.id]));
    polls.current = 0;
    setTick((value) => value + 1);
    onChanged();
  };

  const finishedShown = visible.filter(
    (test) =>
      (test.status === 'passed' || test.status === 'failed') &&
      !test.unresolved &&
      !test.leftForYou,
  );

  const confirmation =
    request !== undefined && request.length > 0 ? (
      <TestConfirmation accounts={request} onStarted={started} onCancel={onCancelRequest} />
    ) : null;
  const inPanel =
    confirmation !== null &&
    panel !== undefined &&
    panel.slot !== null &&
    request?.length === 1 &&
    request[0]?.id === panel.accountId;

  return (
    <>
      {inPanel && panel.slot !== null ? createPortal(confirmation, panel.slot) : confirmation}
      {refused.length > 0 && (
        <div className="notice" role="status">
          <p>Some accounts were not tested.</p>
          <ul>
            {refused.map((item) => (
              <li key={item.accountId}>{item.message}</li>
            ))}
          </ul>
        </div>
      )}
      {loadError !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {loadError}
        </p>
      )}
      {visible.length > 0 && (
        <section aria-labelledby="account-tests-heading" className="test-results">
          <h2 id="account-tests-heading" tabIndex={-1}>
            Connection tests
          </h2>
          {visible.map((test) => (
            <TestRun
              key={test.id}
              test={test}
              canManage={canManageWorkspace(test.workspaceId)}
              onChanged={replace}
            />
          ))}
          {finishedShown.length > 0 && !active && (
            <div className="actions">
              <button
                type="button"
                onClick={() => {
                  setShown(new Set());
                  setRefused([]);
                }}
              >
                Close the results
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}

/** The name of an account in a sentence about a test. */
export function testName(account: AccountListItemDto): string {
  return formatAccountName(account.platform, account.handle);
}
