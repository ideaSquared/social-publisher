import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { YOUTUBE_NOT_CONFIGURED_MESSAGE, isYoutubeResult } from '@sp/contracts';
import type { SocialAccountDto, YoutubeResult } from '@sp/contracts';
import { disconnectYoutube, getYoutubeStatus, toApiError, youtubeStartUrl } from '../api/client.js';
import { useResource } from '../hooks.js';
import { ConfirmAction } from './ConfirmAction.js';
import { HowThisWorks } from './HowThisWorks.js';

export const YOUTUBE_RESULT_MESSAGES: Readonly<
  Record<YoutubeResult, { readonly tone: 'status' | 'alert'; readonly text: string }>
> = {
  connected: {
    tone: 'status',
    text: 'YouTube is connected. The app can now upload videos to this channel.',
  },
  denied: {
    tone: 'alert',
    text: 'The Google login was cancelled, or Google did not give access. Nothing was changed.',
  },
  state_invalid: {
    tone: 'alert',
    text: 'The login link was not valid or had expired. Start the connection again.',
  },
  not_configured: { tone: 'alert', text: YOUTUBE_NOT_CONFIGURED_MESSAGE },
  exchange_failed: {
    tone: 'alert',
    text: 'Google did not complete the login. Try again. If it keeps failing, check the Google Cloud project: the redirect address, that YouTube Data API v3 is enabled, and that its audience lets this Google account in (an Internal app admits only members of your Google Workspace organisation).',
  },
  scope_missing: {
    tone: 'alert',
    text: 'Google did not give this app permission to manage the YouTube videos (the YouTube permission was not ticked). Connect again and tick it.',
  },
  already_used: {
    tone: 'alert',
    text: 'That YouTube channel is already connected to another account in this app. Each channel can be connected once.',
  },
  no_channel: {
    tone: 'alert',
    text: 'That Google account has no YouTube channel, so nothing was connected. Choose the Google account or Brand Account that owns the channel, or create the channel on YouTube first.',
  },
  several_channels: {
    tone: 'alert',
    text: 'That login has more than one YouTube channel and none of them has the @handle of this account, so nothing was connected. Connect again and choose the Brand Account that owns this channel.',
  },
  no_refresh_token: {
    tone: 'alert',
    text: 'Google did not give a long-lasting login (a refresh token), so nothing was connected. Connect again and agree to the consent screen.',
  },
};

/** The result of the last Google login, read from the address. Shows a fixed message only. */
export function YoutubeResultNotice() {
  const [params, setParams] = useSearchParams();
  const result = params.get('youtube');
  if (!isYoutubeResult(result)) return null;
  const message = YOUTUBE_RESULT_MESSAGES[result];
  return (
    <div className={message.tone === 'alert' ? 'form-error' : 'notice'} role={message.tone}>
      {message.tone === 'alert' && <span className="error-prefix">Error: </span>}
      {message.text}{' '}
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.delete('youtube');
          setParams(next, { replace: true });
        }}
      >
        Dismiss
      </button>
    </div>
  );
}

/**
 * The YouTube connection of one account: whether YouTube can be connected at all, which channel
 * the account is, and for a manager Reconnect and Disconnect (Connect,
 * and a needed Reconnect, are the panel's main action under Status). Connecting leaves the app
 * and comes back to the accounts page with the result in the address.
 */
export function YoutubeControls({
  account,
  name,
  canManage,
  onUpdated,
  onConfigured,
}: {
  readonly account: SocialAccountDto;
  readonly name: string;
  readonly canManage: boolean;
  readonly onUpdated: (account: SocialAccountDto) => void;
  /** Told whether the server can connect this platform at all, once that is known. */
  readonly onConfigured?: (configured: boolean) => void;
}) {
  const { state } = useResource(useCallback((signal: AbortSignal) => getYoutubeStatus(signal), []));
  const [removing, setRemoving] = useState(false);
  const known = state.status === 'ready' ? state.data.configured : undefined;
  useEffect(() => {
    if (known !== undefined) onConfigured?.(known);
  }, [known, onConfigured]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const youtube = account.youtube;

  async function disconnect() {
    setPending(true);
    setError(undefined);
    try {
      onUpdated(await disconnectYoutube(account.id));
      setRemoving(false);
      setNotice(`${name} is disconnected from YouTube. Its posts are posted by hand.`);
    } catch (caught) {
      setError(toApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  if (state.status === 'loading')
    return <p role="status">Checking whether YouTube can be connected.</p>;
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
    <div className="youtube-connection">
      {!configured && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {YOUTUBE_NOT_CONFIGURED_MESSAGE}
        </p>
      )}
      {youtube !== null && (
        <p>
          YouTube: {youtube.state === 'connected' ? 'connected to' : 'was connected to'}
          {youtube.channelTitle !== null ? ` the channel ${youtube.channelTitle}` : ' a channel'}
          {youtube.channelHandle !== null ? ` (@${youtube.channelHandle})` : ''}.
        </p>
      )}
      {notice !== undefined && <p role="status">{notice}</p>}
      {error !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
      {canManage && configured && !removing && youtube !== null && (
        <div className="actions">
          {/* Connect and a needed Reconnect are the main action under Status. */}
          {youtube.state === 'connected' && (
            <a
              className="button sm"
              href={youtubeStartUrl(account.id)}
              aria-label={`Reconnect YouTube for ${name}`}
            >
              Reconnect YouTube
            </a>
          )}
          <button
            type="button"
            className="sm"
            aria-label={`Disconnect YouTube from ${name}`}
            onClick={() => {
              setNotice(undefined);
              setRemoving(true);
            }}
          >
            Disconnect YouTube
          </button>
        </div>
      )}
      {canManage && removing && (
        <ConfirmAction
          groupLabel={`Confirm disconnecting YouTube from ${name}`}
          question={`Disconnect ${name} from YouTube? The app stops uploading to it and asks Google to forget the login. Its posts will be posted by hand. The channel, its videos and the app's past posts are not deleted.`}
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
      <HowThisWorks>
        <p>
          Each YouTube channel has its own Google login. Sign in with the Google Workspace account
          that owns the channel, then choose the channel&rsquo;s Brand Account. The app uploads
          videos only. Photo and text posts are posted by hand.
        </p>
        {state.data.mock && (
          <p className="meta">
            This is a stand-in YouTube (MOCK_PUBLISHING is on). Nothing is sent to Google.
          </p>
        )}
      </HowThisWorks>
    </div>
  );
}
