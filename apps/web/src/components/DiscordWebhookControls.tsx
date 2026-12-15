import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { DISCORD_WEBHOOK_PROBLEM, setDiscordWebhookRequestSchema } from '@sp/contracts';
import type { SocialAccountDto } from '@sp/contracts';
import { removeDiscordWebhook, setDiscordWebhook } from '../api/client.js';
import { FORM_KEY, useFormState, validateWith } from '../forms.js';
import { ConfirmAction } from './ConfirmAction.js';
import { FormError, TextField } from './fields.js';

interface Props {
  readonly account: SocialAccountDto;
  /** The account as shown, for example "Discord Wellyboot Games". */
  readonly name: string;
  readonly canManage: boolean;
  readonly onUpdated: (account: SocialAccountDto) => void;
}

/**
 * The Discord webhook of one account: whether there is one, its own name and channel (never the
 * address, which the server does not return), and for a manager the actions to set, replace and
 * remove it. Removing returns the account to being posted by hand.
 */
export function DiscordWebhookControls({ account, name, canManage, onUpdated }: Props) {
  const webhook = account.discordWebhook;
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [address, setAddress] = useState('');
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const form = useFormState(['url']);
  const removal = useFormState([]);
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(undefined);
    const saved = await form.submit({
      validate: () =>
        validateWith(setDiscordWebhookRequestSchema, { url: address }, { url: 'The address' }),
      send: async (data) => {
        const updated = await setDiscordWebhook(account.id, data);
        onUpdated(updated);
      },
    });
    if (saved) {
      // The address is cleared as soon as it is saved: it is a secret and is not shown again.
      setAddress('');
      setEditing(false);
      setNotice(`Webhook saved for ${name}.`);
    }
  }

  async function remove() {
    setNotice(undefined);
    const removed = await removal.submit({
      validate: () => ({ data: undefined }),
      send: async () => {
        onUpdated(await removeDiscordWebhook(account.id));
      },
      onError: (error) => (error.code === 'conflict' ? { [FORM_KEY]: error.message } : undefined),
    });
    if (removed) {
      setRemoving(false);
      setNotice(`Webhook removed from ${name}. Posts for it are posted by hand.`);
    }
  }

  return (
    <div className="discord-webhook">
      <p>
        Discord webhook:{' '}
        {webhook === null
          ? 'none. Posts for this account are posted by hand.'
          : `${webhook.name}, channel ${webhook.channelId}. Posts are sent to Discord by the app.`}
      </p>
      {notice !== undefined && <p role="status">{notice}</p>}
      {canManage && !editing && !removing && (
        <div className="actions">
          <button
            type="button"
            aria-label={`${webhook === null ? 'Set' : 'Replace'} webhook for ${name}`}
            onClick={() => {
              setNotice(undefined);
              setEditing(true);
            }}
          >
            {webhook === null ? 'Set webhook' : 'Replace webhook'}
          </button>
          {webhook !== null && (
            <button
              type="button"
              aria-label={`Remove webhook for ${name}`}
              onClick={() => {
                setNotice(undefined);
                setRemoving(true);
              }}
            >
              Remove webhook
            </button>
          )}
        </div>
      )}
      {canManage && editing && (
        <form
          noValidate
          aria-label={`${webhook === null ? 'Set' : 'Replace'} webhook for ${name}`}
          onSubmit={(event) => {
            void save(event);
          }}
        >
          <FormError errors={form.errors} />
          <TextField
            label="Discord webhook address"
            type="password"
            autoComplete="off"
            hint={`${DISCORD_WEBHOOK_PROBLEM} In Discord: Server Settings, Integrations, Webhooks, then Copy Webhook URL. This address is a secret: anyone who has it can post to the channel. It is stored encrypted and is not shown again.`}
            value={address}
            onChange={setAddress}
            error={form.errors['url']}
          />
          <div className="actions">
            <button type="submit" className="secondary" disabled={form.pending}>
              Save webhook
            </button>
            <button
              type="button"
              disabled={form.pending}
              onClick={() => {
                setEditing(false);
                setAddress('');
                form.clearErrors();
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {canManage && removing && (
        <ConfirmAction
          groupLabel={`Confirm removing the webhook for ${name}`}
          question={`Remove the webhook for ${name}? The app will stop posting to Discord for this account, and its posts will be posted by hand. The webhook itself stays in Discord until you delete it there.`}
          confirmLabel="Confirm remove webhook"
          pending={removal.pending}
          cancelRef={cancelRef}
          onConfirm={() => {
            void remove();
          }}
          onCancel={() => {
            setRemoving(false);
            removal.clearErrors();
          }}
        >
          <FormError errors={removal.errors} />
        </ConfirmAction>
      )}
    </div>
  );
}
