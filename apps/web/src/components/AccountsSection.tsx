import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  PLATFORMS,
  PLATFORM_RULES,
  allowedSitesText,
  createSocialAccountRequestSchema,
  formatPlatformAccount,
  platformUrlProblem,
} from '@sp/contracts';
import type { BrandDto, ConnectionStatus, Platform, SocialAccountDto } from '@sp/contracts';
import { createAccount, deleteAccount, toApiError, updateAccount } from '../api/client.js';
import { formatUtcDate } from '../format.js';
import { DiscordWebhookControls } from './DiscordWebhookControls.js';
import { ConfirmDelete } from './ConfirmDelete.js';
import { FormError, SelectField, TextField, useFocusFirstError } from './fields.js';
import { useFormState, validateWith } from '../forms.js';

export const CONNECTION_STATUS_LABELS: Readonly<Record<ConnectionStatus, string>> = {
  not_connected: 'Not connected',
  connected: 'Connected',
  needs_attention: 'Reconnection needed',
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

const LABELS = {
  platform: 'Platform',
  handle: 'Name',
  displayName: 'Display name',
  profileUrl: 'Profile address',
};
const KNOWN_FIELDS = ['platform', 'handle', 'displayName', 'profileUrl'];

/**
 * The platform as listed in the Platform select. Platforms posted by hand say so, and so do
 * those decided per account (a Facebook account is by hand until it is linked to a Page).
 */
function platformOptionLabel(platform: Platform): string {
  const rules = PLATFORM_RULES[platform];
  if (rules.publishMode === 'manual') return `${rules.label} (posted by hand)`;
  if (rules.publishMode === 'either') {
    return `${rules.label} (posted by hand unless ${rules.linkVia === 'webhook' ? 'a webhook is set' : 'linked'})`;
  }
  return rules.label;
}

/** What the add form says about how posts to the chosen platform go out. */
function publishModeHint(platform: Platform): string {
  const rules = PLATFORM_RULES[platform];
  if (rules.publishMode === 'manual') return ` ${rules.label} is posted to by hand.`;
  if (rules.publishMode === 'either') {
    return rules.linkVia === 'webhook'
      ? ` ${rules.label} is posted to by hand until you set a webhook for the account here, after adding it.`
      : ` ${rules.label} is posted to by hand until you link it to a Page on the Instagram and Facebook connection page.`;
  }
  return '';
}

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
  const [profileUrl, setProfileUrl] = useState('');
  const [added, setAdded] = useState<string | undefined>(undefined);
  const form = useFormState(KNOWN_FIELDS);
  const formRef = useFocusFirstError(form.errors);
  const rules = PLATFORM_RULES[platform];

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await form.submit({
      validate: () => {
        setAdded(undefined);
        return validateWith(
          createSocialAccountRequestSchema,
          {
            platform,
            handle,
            ...(displayName.trim() !== '' ? { displayName } : {}),
            ...(profileUrl.trim() !== '' ? { profileUrl } : {}),
          },
          LABELS,
        );
      },
      send: async (data) => {
        const account = await createAccount(brand.id, data);
        onAdded(account);
        setAdded(formatPlatformAccount(account.platform, account.handle));
      },
      conflict: {
        field: 'handle',
        message: `This ${rules.label} account has already been added to a brand. Each account can be added once.`,
      },
    });
    if (saved) {
      setHandle('');
      setDisplayName('');
      setProfileUrl('');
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
          options={PLATFORMS.map((value) => ({ value, label: platformOptionLabel(value) }))}
          error={form.errors['platform']}
        />
        <TextField
          label={rules.nameLabel}
          hint={`${
            rules.nameKind === 'handle'
              ? 'With or without the @.'
              : `As it appears on ${rules.label}, with spaces and capitals if it has them.`
          }${publishModeHint(platform)}`}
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
        <TextField
          label="Profile address (optional)"
          hint={`The address of the page on ${allowedSitesText(platform)}. It must start with https://.`}
          value={profileUrl}
          onChange={setProfileUrl}
          error={form.errors['profileUrl']}
        />
        <button type="submit" className="secondary" disabled={form.pending}>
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
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const name = formatPlatformAccount(account.platform, account.handle);

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancelButton.current?.focus();
      else deleteButton.current?.focus();
      previous.current = confirming;
    }
  }, [confirming]);

  const byHand = account.publishMode === 'manual';
  const label = PLATFORM_RULES[account.platform].label;

  return (
    <li id={`account-${account.id}`} tabIndex={-1}>
      <p className="item-name">{name}</p>
      {account.displayName !== '' && <p>{account.displayName}</p>}
      {account.profileUrl !== null && (
        <p>
          Profile:{' '}
          <a href={account.profileUrl} target="_blank" rel="noreferrer noopener">
            {account.profileUrl}
          </a>
        </p>
      )}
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
      {!byHand &&
        account.connectionStatus === 'needs_attention' &&
        account.platform === 'discord' && (
          <p>
            Discord no longer accepts this account's webhook. It may have been deleted. Replace it
            to publish to this account.
          </p>
        )}
      {!byHand &&
        account.connectionStatus === 'needs_attention' &&
        account.platform !== 'discord' && (
          <p>
            {label} no longer accepts this connection, or it has expired
            {account.connectionExpiresAt !== null &&
              ` (expiry date: ${formatUtcDate(account.connectionExpiresAt)})`}
            .{' '}
            {account.platform === 'instagram'
              ? 'Connect Instagram again'
              : 'Reconnect Meta on the Instagram and Facebook connection page'}{' '}
            to publish to this account.
          </p>
        )}
      {PLATFORM_RULES[account.platform].linkVia === 'webhook' && (
        <DiscordWebhookControls
          account={account}
          name={name}
          canManage={canManage && !confirming}
          onUpdated={onUpdated}
        />
      )}
      {canManage && !confirming && (
        <ProfileAddressForm account={account} name={name} onUpdated={onUpdated} />
      )}
      {canManage && !confirming && (
        <div className="actions">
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

/** Changes or clears the profile address of one account. */
function ProfileAddressForm({
  account,
  name,
  onUpdated,
}: {
  readonly account: SocialAccountDto;
  readonly name: string;
  readonly onUpdated: (account: SocialAccountDto) => void;
}) {
  const [value, setValue] = useState(account.profileUrl ?? '');
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaved(false);
    const problem = platformUrlProblem(account.platform, value);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setError(undefined);
    setPending(true);
    try {
      const updated = await updateAccount(account.id, { profileUrl: value.trim() });
      setValue(updated.profileUrl ?? '');
      setSaved(true);
      onUpdated(updated);
    } catch (caught) {
      const failure = toApiError(caught);
      setError(
        failure.fields.find((field) => field.path === 'profileUrl')?.message ?? failure.message,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      noValidate
      aria-label={`Profile address for ${name}`}
      onSubmit={(event) => {
        void save(event);
      }}
    >
      <TextField
        label={`Profile address for ${name}`}
        hint={`An https address on ${allowedSitesText(account.platform)}. Leave empty to remove it.`}
        value={value}
        onChange={(next) => {
          setValue(next);
          setSaved(false);
        }}
        error={error}
      />
      <div className="actions">
        <button type="submit" disabled={pending || value.trim() === (account.profileUrl ?? '')}>
          Save profile address
        </button>
      </div>
      {saved && <p role="status">Profile address saved.</p>}
    </form>
  );
}
