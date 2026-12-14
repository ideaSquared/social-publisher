import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  PLATFORMS,
  PLATFORM_RULES,
  createSocialAccountRequestSchema,
  isManualPlatform,
} from '@sp/contracts';
import type { BrandDto, ConnectionStatus, Platform, SocialAccountDto } from '@sp/contracts';
import {
  toApiError,
  createAccount,
  deleteAccount,
  disconnectAccount,
  metaStartUrl,
} from '../api/client.js';
import { formatUtcDate } from '../format.js';
import { ConfirmAction } from './ConfirmAction.js';
import { ConfirmDelete } from './ConfirmDelete.js';
import { FormError, SelectField, TextField, useFocusFirstError } from './fields.js';
import { useFormState, validateWith } from '../forms.js';

export const CONNECTION_STATUS_LABELS: Readonly<Record<ConnectionStatus, string>> = {
  not_connected: 'Not connected',
  connected: 'Connected',
  needs_attention: 'Reconnect needed',
};

const CONNECTION_CHIP_CLASS: Readonly<Record<ConnectionStatus, string>> = {
  connected: 'status-published',
  needs_attention: 'status-failed',
  not_connected: 'status-draft',
};

/** The connection state as a chip. The word carries the meaning; the shape of the marker helps scanning. */
export function ConnectionChip({ status }: { readonly status: ConnectionStatus }) {
  return (
    <span className={`status-chip ${CONNECTION_CHIP_CLASS[status]}`}>
      <span className="status-dot" aria-hidden="true" />
      {CONNECTION_STATUS_LABELS[status]}
    </span>
  );
}

/** The chip for an account that is posted to by hand: it has no connection to show. */
export function PostedByHandChip() {
  return (
    <span className="status-chip status-ready_to_post">
      <span className="status-dot" aria-hidden="true" />
      Posted by hand
    </span>
  );
}

export function isPlatform(value: string): value is Platform {
  return (PLATFORMS as readonly string[]).includes(value);
}

const LABELS = { platform: 'Platform', handle: 'Handle', displayName: 'Display name' };
const KNOWN_FIELDS = ['platform', 'handle', 'displayName'];

type Change = (accounts: readonly SocialAccountDto[]) => readonly SocialAccountDto[];

interface AccountsSectionProps {
  readonly brand: BrandDto;
  readonly accounts: readonly SocialAccountDto[];
  readonly canManage: boolean;
  readonly onChange: (change: Change) => void;
}

/** The social accounts of one brand: the list, a form to add one, and delete. */
export function AccountsSection({ brand, accounts, canManage, onChange }: AccountsSectionProps) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  return (
    <div className="accounts">
      <h3 tabIndex={-1} ref={headingRef}>
        Social accounts for {brand.name}
      </h3>
      {accounts.length === 0 ? (
        <p>This brand has no social accounts yet.</p>
      ) : (
        <ul className="item-list">
          {accounts.map((account) => (
            <AccountItem
              key={account.id}
              account={account}
              canManage={canManage}
              onUpdated={(updated) =>
                onChange((current) =>
                  current.map((item) => (item.id === updated.id ? updated : item)),
                )
              }
              onDeleted={() => {
                onChange((current) => current.filter((item) => item.id !== account.id));
                headingRef.current?.focus();
              }}
            />
          ))}
        </ul>
      )}
      {canManage && (
        <AddAccountForm
          brand={brand}
          onAdded={(account) => onChange((current) => [...current, account])}
        />
      )}
    </div>
  );
}

function AddAccountForm({
  brand,
  onAdded,
}: {
  readonly brand: BrandDto;
  readonly onAdded: (account: SocialAccountDto) => void;
}) {
  const [platform, setPlatform] = useState<Platform>(PLATFORMS[0]);
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [added, setAdded] = useState<string | undefined>(undefined);
  const form = useFormState(KNOWN_FIELDS);
  const formRef = useFocusFirstError(form.errors);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await form.submit({
      validate: () => {
        setAdded(undefined);
        return validateWith(
          createSocialAccountRequestSchema,
          { platform, handle, ...(displayName.trim() !== '' ? { displayName } : {}) },
          LABELS,
        );
      },
      send: async (data) => {
        const account = await createAccount(brand.id, data);
        onAdded(account);
        setAdded(`@${account.handle}`);
      },
      conflict: {
        field: 'handle',
        message: 'This handle has already been added to a brand. Each handle can be added once.',
      },
    });
    if (saved) {
      setHandle('');
      setDisplayName('');
    }
  }

  return (
    <>
      <h4>Add social account to {brand.name}</h4>
      {added !== undefined && <p role="status">Account {added} added.</p>}
      <form
        noValidate
        ref={formRef}
        aria-label={`Add social account to ${brand.name}`}
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <FormError errors={form.errors} />
        <SelectField
          label="Platform"
          value={platform}
          onChange={(value) => {
            if (isPlatform(value)) setPlatform(value);
          }}
          options={PLATFORMS.map((value) => ({ value, label: PLATFORM_RULES[value].label }))}
          error={form.errors['platform']}
        />
        <TextField
          label="Handle"
          hint={`With or without the @.${
            isManualPlatform(platform)
              ? ` ${PLATFORM_RULES[platform].label} is posted to by hand.`
              : ''
          }`}
          value={handle}
          onChange={setHandle}
          error={form.errors['handle']}
        />
        <TextField
          label="Display name (optional)"
          value={displayName}
          onChange={setDisplayName}
          error={form.errors['displayName']}
        />
        <button type="submit" className="primary" disabled={form.pending}>
          Add account
        </button>
      </form>
    </>
  );
}

function AccountItem({
  account,
  canManage,
  onUpdated,
  onDeleted,
}: {
  readonly account: SocialAccountDto;
  readonly canManage: boolean;
  readonly onUpdated: (account: SocialAccountDto) => void;
  readonly onDeleted: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const disconnectButton = useRef<HTMLButtonElement | null>(null);
  const disconnectCancel = useRef<HTMLButtonElement | null>(null);
  const disconnectPrevious = useRef(false);
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const name = `${PLATFORM_RULES[account.platform].label} @${account.handle}`;

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancelButton.current?.focus();
      else deleteButton.current?.focus();
      previous.current = confirming;
    }
  }, [confirming]);

  useEffect(() => {
    if (disconnectPrevious.current !== disconnecting) {
      if (disconnecting) disconnectCancel.current?.focus();
      else disconnectButton.current?.focus();
      disconnectPrevious.current = disconnecting;
    }
  }, [disconnecting]);

  async function handleDisconnect() {
    setPending(true);
    setDisconnectError(undefined);
    try {
      onUpdated(await disconnectAccount(account.id));
      setDisconnecting(false);
    } catch (error) {
      setDisconnectError(toApiError(error).message);
    } finally {
      setPending(false);
    }
  }

  const byHand = isManualPlatform(account.platform);
  const connected = !byHand && account.connectionStatus !== 'not_connected';

  return (
    <li>
      <p className="item-name">{name}</p>
      {account.displayName !== '' && <p>{account.displayName}</p>}
      <p>
        Status:{' '}
        {byHand ? <PostedByHandChip /> : <ConnectionChip status={account.connectionStatus} />}
      </p>
      {byHand && (
        <p>
          Posts for this account are not sent by the app. When one is due it appears under Ready to
          post, and you post it on {PLATFORM_RULES[account.platform].label} yourself.
        </p>
      )}
      {!byHand &&
        account.connectionStatus === 'connected' &&
        account.connectionExpiresAt !== null && (
          <p>Connection expires on {formatUtcDate(account.connectionExpiresAt)}.</p>
        )}
      {!byHand && account.connectionStatus === 'needs_attention' && (
        <p>
          Instagram no longer accepts this connection, or it has expired
          {account.connectionExpiresAt !== null &&
            ` (expiry date: ${formatUtcDate(account.connectionExpiresAt)})`}
          . Connect again to publish to this account.
        </p>
      )}
      {canManage && !confirming && !disconnecting && (
        <div className="actions">
          {!byHand && account.connectionStatus === 'needs_attention' && (
            <a
              className="button primary"
              href={metaStartUrl(account.workspaceId)}
              aria-label={`Reconnect ${name}`}
            >
              Reconnect Instagram
            </a>
          )}
          {connected && (
            <button
              type="button"
              ref={disconnectButton}
              aria-label={`Disconnect ${name}`}
              onClick={() => setDisconnecting(true)}
            >
              Disconnect
            </button>
          )}
          <button
            type="button"
            ref={deleteButton}
            aria-label={`Delete ${name}`}
            onClick={() => setConfirming(true)}
          >
            Delete
          </button>
        </div>
      )}
      {canManage && disconnecting && (
        <ConfirmAction
          groupLabel={`Confirm disconnecting ${name}`}
          question={`Disconnect ${name} from Instagram? Scheduled posts for it will fail until it is connected again.`}
          confirmLabel="Confirm disconnect"
          pending={pending}
          cancelRef={disconnectCancel}
          onConfirm={() => {
            void handleDisconnect();
          }}
          onCancel={() => {
            setDisconnecting(false);
            setDisconnectError(undefined);
          }}
        >
          {disconnectError !== undefined && (
            <p className="form-error" role="alert">
              <span className="error-prefix">Error: </span>
              {disconnectError}
            </p>
          )}
        </ConfirmAction>
      )}
      {canManage && confirming && (
        <ConfirmDelete
          groupLabel={`Confirm deleting ${name}`}
          question={`Delete the account ${name}? This cannot be undone.`}
          conflictMessage="Posts still use this account, so it cannot be deleted. Delete those posts or remove the account from them first."
          cancelRef={cancelButton}
          remove={() => deleteAccount(account.id)}
          onCancel={() => setConfirming(false)}
          onDeleted={onDeleted}
        />
      )}
    </li>
  );
}
