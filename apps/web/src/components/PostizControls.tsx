import { useCallback, useState } from 'react';
import type { FormEvent } from 'react';
import { POSTIZ_LINK_EXPLANATION, POSTIZ_NOT_CONFIGURED_MESSAGE } from '@sp/contracts';
import type { PostizChannelDto, SocialAccountDto } from '@sp/contracts';
import {
  getPostizStatus,
  linkPostiz,
  listPostizChannels,
  toApiError,
  unlinkPostiz,
} from '../api/client.js';
import { useResource } from '../hooks.js';
import { HowThisWorks } from './HowThisWorks.js';
import { SelectField } from './fields.js';

/** The value of "Do not use Postiz" in the select. Postiz IDs are never empty. */
const NONE = '';

/** What a channel is called in the select. */
export function channelLabel(channel: PostizChannelDto): string {
  const handle = channel.profile === null || channel.profile === '' ? '' : ` (@${channel.profile})`;
  return `${channel.name}${handle}${channel.disabled ? ', switched off in Postiz' : ''}`;
}

/**
 * A TikTok account's link to a TikTok channel in Postiz. Shown only when the server has a Postiz
 * API key, or when the account is still linked from before the key was removed. A linked account
 * is published through Postiz.
 */
export function PostizControls({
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
  const { state } = useResource(useCallback((signal: AbortSignal) => getPostizStatus(signal), []));
  const configured = state.status === 'ready' && state.data.configured;
  const linked = account.postiz;
  // Kept for the page's life, so the "no longer posts through Postiz" notice stays after an
  // unlink made without the key.
  const [wasLinked] = useState(linked !== null);

  if (state.status === 'loading' || state.status === 'error') return null;
  // Without the key, Postiz is not offered at all.
  if (!configured && linked === null && !wasLinked) return null;

  return (
    <div className="postiz-connection">
      <h3>Publish through Postiz</h3>
      {linked !== null && (
        <p>
          Postiz: linked to the channel{' '}
          {linked.channelName === '' ? 'with no name' : linked.channelName}. The app publishes this
          account’s videos through Postiz.
        </p>
      )}
      {!configured && linked !== null && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {POSTIZ_NOT_CONFIGURED_MESSAGE} Posts to {name} fail until the key is set again, or until
          you unlink it from Postiz.
        </p>
      )}
      {canManage && (
        <PostizLinkForm
          account={account}
          name={name}
          configured={configured}
          onUpdated={onUpdated}
        />
      )}
      {!canManage && linked === null && <p>A venture admin links accounts to Postiz.</p>}
      <HowThisWorks>
        <p>{POSTIZ_LINK_EXPLANATION}</p>
        <p>
          Each TikTok account is first connected to Postiz in Postiz itself. Then choose its channel
          here. To stop, choose “Do not use Postiz”.
        </p>
        {state.data.mock && (
          <p className="meta">
            This is a stand-in Postiz (MOCK_PUBLISHING is on). Nothing is sent to Postiz.
          </p>
        )}
      </HowThisWorks>
    </div>
  );
}

function PostizLinkForm({
  account,
  name,
  configured,
  onUpdated,
}: {
  readonly account: SocialAccountDto;
  readonly name: string;
  readonly configured: boolean;
  readonly onUpdated: (account: SocialAccountDto) => void;
}) {
  const linkedId = account.postiz?.integrationId ?? NONE;
  const [choice, setChoice] = useState(linkedId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const channels = useResource(
    useCallback(
      (signal: AbortSignal) =>
        configured ? listPostizChannels(signal) : Promise.resolve<PostizChannelDto[]>([]),
      [configured],
    ),
  ).state;

  async function save(event: FormEvent) {
    event.preventDefault();
    await apply(choice);
  }

  async function apply(target: string) {
    if (target === linkedId) return;
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    try {
      if (target === NONE) {
        onUpdated(await unlinkPostiz(account.id));
        setNotice(`${name} no longer posts through Postiz.`);
      } else {
        const updated = await linkPostiz(account.id, target);
        onUpdated(updated);
        setNotice(
          `${name} now posts through the Postiz channel ${updated.postiz?.channelName ?? ''}.`,
        );
      }
    } catch (caught) {
      setError(toApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  if (!configured) {
    // Only unlinking is possible without the key.
    return (
      <div>
        {notice !== undefined && <p role="status">{notice}</p>}
        {error !== undefined && (
          <p className="form-error" role="alert">
            <span className="error-prefix">Error: </span>
            {error}
          </p>
        )}
        {linkedId !== NONE && (
          <div className="actions">
            <button
              type="button"
              className="sm"
              disabled={pending}
              onClick={() => void apply(NONE)}
              aria-label={`Unlink ${name} from Postiz`}
            >
              Unlink from Postiz
            </button>
          </div>
        )}
      </div>
    );
  }

  if (channels.status === 'loading') return <p role="status">Loading the Postiz channels.</p>;
  if (channels.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        The Postiz channels could not be loaded. {channels.error.message}
      </p>
    );
  }
  const list = channels.data;
  const options = [
    { value: NONE, label: 'Do not use Postiz' },
    ...list.map((channel) => ({ value: channel.id, label: channelLabel(channel) })),
  ];
  // A link to a channel Postiz no longer lists still shows, so the select says what is saved.
  if (linkedId !== NONE && !list.some((channel) => channel.id === linkedId)) {
    options.push({
      value: linkedId,
      label: `${account.postiz?.channelName ?? 'Unknown channel'} (no longer in Postiz)`,
    });
  }

  return (
    <form onSubmit={(event) => void save(event)}>
      <SelectField
        label="Publish through Postiz"
        hint={
          list.length === 0
            ? 'Postiz has no TikTok channels. Connect the TikTok account in Postiz first.'
            : 'Choose the TikTok channel in Postiz that is this account.'
        }
        value={choice}
        onChange={setChoice}
        options={options}
      />
      {notice !== undefined && <p role="status">{notice}</p>}
      {error !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="sm" disabled={pending || choice === linkedId}>
          Save
        </button>
      </div>
    </form>
  );
}
