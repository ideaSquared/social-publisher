import { useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  TIKTOK_BY_HAND_MESSAGE,
  TIKTOK_NOT_CONFIGURED_MESSAGE,
  TIKTOK_PRIVATE_NOTICE,
  isTiktokResult,
} from '@sp/contracts';
import type { SocialAccountDto, TiktokResult } from '@sp/contracts';
import { disconnectTiktok, getTiktokStatus, tiktokStartUrl, toApiError } from '../api/client.js';
import { useResource } from '../hooks.js';
import { ConfirmAction } from './ConfirmAction.js';

export const TIKTOK_RESULT_MESSAGES: Readonly<
  Record<TiktokResult, { readonly tone: 'status' | 'alert'; readonly text: string }>
> = {
  connected: {
    tone: 'status',
    text: 'TikTok is connected. The app can now post videos to this account.',
  },
  denied: {
    tone: 'alert',
    text: 'The TikTok login was cancelled, or TikTok did not give access. Nothing was changed.',
  },
  state_invalid: {
    tone: 'alert',
    text: 'The login link was not valid or had expired. Start the connection again.',
  },
  not_configured: { tone: 'alert', text: TIKTOK_NOT_CONFIGURED_MESSAGE },
  exchange_failed: {
    tone: 'alert',
    text: 'TikTok did not complete the login. Try again. If it keeps failing, check the TikTok app settings: the redirect address, and that Login Kit and the Content Posting API are added.',
  },
  scope_missing: {
    tone: 'alert',
    text: 'TikTok did not give this app permission to post (video.publish). Connect again and allow posting. The Content Posting API must be added to the TikTok app, with Direct Post switched on.',
  },
  already_used: {
    tone: 'alert',
    text: 'That TikTok account is already connected to another account in this app. Each TikTok account can be connected once.',
  },
};

/** The result of the last TikTok login, read from the address. Shows a fixed message only. */
export function TiktokResultNotice() {
  const [params, setParams] = useSearchParams();
  const result = params.get('tiktok');
  if (!isTiktokResult(result)) return null;
  const message = TIKTOK_RESULT_MESSAGES[result];
  return (
    <div className={message.tone === 'alert' ? 'form-error' : 'notice'} role={message.tone}>
      {message.tone === 'alert' && <span className="error-prefix">Error: </span>}
      {message.text}{' '}
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.delete('tiktok');
          setParams(next, { replace: true });
        }}
      >
        Dismiss
      </button>
    </div>
  );
}

/**
 * The TikTok connection of one account: whether TikTok can be connected at all, who the account
 * is on TikTok, and for a manager Connect, Reconnect and Disconnect. Connecting leaves the app and
 * comes back to the accounts page with the result in the address.
 */
export function TiktokControls({
  account,
  name,
  canManage,
  onUpdated,
}: {
  readonly account: SocialAccountDto;
  readonly name: string;
  readonly canManage: boolean;
  readonly onUpdated: (account: SocialAccountDto) => void;
}) {
  const { state } = useResource(useCallback((signal: AbortSignal) => getTiktokStatus(signal), []));
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const tiktok = account.tiktok;

  async function disconnect() {
    setPending(true);
    setError(undefined);
    try {
      onUpdated(await disconnectTiktok(account.id));
      setRemoving(false);
      setNotice(`${name} is disconnected from TikTok. Its posts are posted by hand.`);
    } catch (caught) {
      setError(toApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  if (state.status === 'loading')
    return <p role="status">Checking whether TikTok can be connected.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  const configured = state.data.configured;

  return (
    <div className="tiktok-connection">
      {state.data.mock && (
        <p className="meta">
          This is a stand-in TikTok (MOCK_PUBLISHING is on). Nothing is sent to TikTok.
        </p>
      )}
      {!configured && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {TIKTOK_NOT_CONFIGURED_MESSAGE}
        </p>
      )}
      {tiktok === null && <p>TikTok: not connected. {TIKTOK_BY_HAND_MESSAGE}</p>}
      {tiktok?.state === 'connected' && (
        <>
          <p>
            TikTok: connected
            {tiktok.username !== null ? ` as @${tiktok.username}` : ''}
            {tiktok.nickname !== null ? ` (${tiktok.nickname})` : ''}. The app posts videos to this
            account. Photo and text posts are posted by hand.
          </p>
          {tiktok.privateOnly === true && (
            <p className="notice" role="note">
              Sandbox: posts are private. {TIKTOK_PRIVATE_NOTICE}
            </p>
          )}
        </>
      )}
      {tiktok?.state === 'needs_attention' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {tiktok.message ?? 'This account has to be connected to TikTok again.'}
        </p>
      )}
      {notice !== undefined && <p role="status">{notice}</p>}
      {error !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
      {canManage && configured && !removing && (
        <div className="actions">
          <a
            className="button"
            href={tiktokStartUrl(account.id)}
            aria-label={`${tiktok === null ? 'Connect' : 'Reconnect'} TikTok for ${name}`}
          >
            {tiktok === null ? 'Connect TikTok' : 'Reconnect TikTok'}
          </a>
          {tiktok !== null && (
            <button
              type="button"
              aria-label={`Disconnect TikTok from ${name}`}
              onClick={() => {
                setNotice(undefined);
                setRemoving(true);
              }}
            >
              Disconnect TikTok
            </button>
          )}
        </div>
      )}
      {canManage && removing && (
        <ConfirmAction
          groupLabel={`Confirm disconnecting TikTok from ${name}`}
          question={`Disconnect ${name} from TikTok? The app will stop posting to it and ask TikTok to forget the login. Its posts will be posted by hand. The account and its past posts are not deleted.`}
          confirmLabel="Confirm disconnect"
          pending={pending}
          cancelRef={cancelRef}
          onConfirm={() => {
            void disconnect();
          }}
          onCancel={() => {
            setRemoving(false);
            setError(undefined);
          }}
        />
      )}
    </div>
  );
}
