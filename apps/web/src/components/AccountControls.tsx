import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import {
  PLATFORMS,
  PLATFORM_RULES,
  allowedSitesText,
  createSocialAccountRequestSchema,
  formatPlatformAccount,
  platformUrlProblem,
} from '@sp/contracts';
import type {
  BrandDto,
  ConnectionStatus,
  Platform,
  SocialAccountDto,
  WorkspaceDto,
} from '@sp/contracts';
import {
  createAccount,
  deleteAccount,
  listBrands,
  toApiError,
  updateAccount,
} from '../api/client.js';
import { formatUtcDate } from '../format.js';
import { lastTestedText } from './AccountTests.js';
import { DiscordWebhookControls } from './DiscordWebhookControls.js';
import { TiktokControls } from './TiktokControls.js';
import { YoutubeControls } from './YoutubeControls.js';
import { LinkedinControls } from './LinkedinControls.js';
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
    const unless =
      rules.linkVia === 'webhook'
        ? 'a webhook is set'
        : rules.linkVia === 'tiktok_login' || rules.linkVia === 'youtube_login'
          ? 'connected'
          : rules.linkVia === 'linkedin_login'
            ? 'linked to a page'
            : 'linked';
    return `${rules.label} (posted by hand unless ${unless})`;
  }
  return rules.label;
}

/** What the add form says about how posts to the chosen platform go out. */
function publishModeHint(platform: Platform): string {
  const rules = PLATFORM_RULES[platform];
  if (rules.publishMode === 'manual') return ` ${rules.label} is posted to by hand.`;
  if (rules.publishMode === 'either') {
    if (rules.linkVia === 'tiktok_login') {
      return ` ${rules.label} is posted to by hand until you connect the account to TikTok here, after adding it. The app posts videos only.`;
    }
    if (rules.linkVia === 'youtube_login') {
      return ` ${rules.label} is posted to by hand until you connect the account to YouTube here, after adding it. The app uploads videos only.`;
    }
    if (rules.linkVia === 'linkedin_login') {
      return ` ${rules.label} is posted to by hand until the account is linked to a page on the LinkedIn connection page. Use the page name from its address as the handle (for example creatrgrid for linkedin.com/showcase/creatrgrid).`;
    }
    return rules.linkVia === 'webhook'
      ? ` ${rules.label} is posted to by hand until you set a webhook for the account here, after adding it.`
      : ` ${rules.label} is posted to by hand until you link it to a Page on the Instagram and Facebook connection page.`;
  }
  return '';
}

/**
 * The form that adds one account: the venture, then the brand, then the account itself. The
 * venture starts as the chosen one. The brand is only filled in for a venture with one brand.
 */
export function AddAccountForm({
  ventures,
  initialVentureId,
  onAdded,
  onClose,
}: {
  readonly ventures: readonly WorkspaceDto[];
  readonly initialVentureId: string;
  readonly onAdded: (account: SocialAccountDto, ventureName: string) => void;
  readonly onClose: () => void;
}) {
  const [ventureId, setVentureId] = useState(initialVentureId);
  const [brandId, setBrandId] = useState('');
  const [loaded, setLoaded] = useState<
    | { readonly ventureId: string; readonly brands: readonly BrandDto[] }
    | { readonly ventureId: string; readonly error: string }
    | undefined
  >(undefined);
  const [platform, setPlatform] = useState<Platform>(PLATFORMS[0]);
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [profileUrl, setProfileUrl] = useState('');
  const [added, setAdded] = useState<string | undefined>(undefined);
  const [choiceErrors, setChoiceErrors] = useState<Readonly<Record<string, string>>>({});
  const form = useFormState(KNOWN_FIELDS);
  const formRef = useFocusFirstError({ ...choiceErrors, ...form.errors });
  const rules = PLATFORM_RULES[platform];
  const ventureName = ventures.find((venture) => venture.id === ventureId)?.name ?? '';

  // The brands of the chosen venture. Answers for another venture are ignored.
  const current = loaded?.ventureId === ventureId ? loaded : undefined;
  const brands = current !== undefined && 'brands' in current ? current.brands : undefined;
  const brandsError = current !== undefined && 'error' in current ? current.error : undefined;

  useEffect(() => {
    if (ventureId === '') return;
    const controller = new AbortController();
    listBrands(ventureId, controller.signal).then(
      (list) => {
        if (controller.signal.aborted) return;
        setLoaded({ ventureId, brands: list });
        const only = list.length === 1 ? list[0] : undefined;
        if (only !== undefined) setBrandId(only.id);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ ventureId, error: toApiError(error).message });
        }
      },
    );
    return () => controller.abort();
  }, [ventureId]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await form.submit({
      validate: () => {
        setAdded(undefined);
        const missing: Record<string, string> = {};
        if (ventureId === '') missing['ventureId'] = 'Choose a venture.';
        else if (brandId === '') missing['brandId'] = 'Choose a brand.';
        setChoiceErrors(missing);
        if (Object.keys(missing).length > 0) return { errors: missing };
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
        const account = await createAccount(brandId, data);
        onAdded(account, ventureName);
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
    <section className="panel account-panel" aria-labelledby="add-account-heading">
      <h2 id="add-account-heading">Add an account</h2>
      {added !== undefined && <p role="status">Account {added} added.</p>}
      <form
        noValidate
        ref={formRef}
        aria-label="Add an account"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <FormError errors={form.errors} />
        <SelectField
          label="Venture"
          value={ventureId}
          onChange={(value) => {
            setVentureId(value);
            setBrandId('');
          }}
          options={ventures.map((venture) => ({ value: venture.id, label: venture.name }))}
          {...(ventureId === '' || ventures.length > 1 ? { placeholder: 'Choose a venture' } : {})}
          error={choiceErrors['ventureId']}
        />
        {brandsError !== undefined && (
          <p className="form-error" role="alert">
            <span className="error-prefix">Error: </span>
            {brandsError}
          </p>
        )}
        {ventureId !== '' && brands !== undefined && brands.length === 0 && (
          <p>
            {ventureName} has no brands yet.{' '}
            <Link to={`/ventures/${encodeURIComponent(ventureId)}`}>Add a brand first</Link>.
          </p>
        )}
        {brands !== undefined && brands.length > 0 && (
          <SelectField
            label="Brand"
            value={brandId}
            onChange={setBrandId}
            options={brands.map((brand) => ({ value: brand.id, label: brand.name }))}
            {...(brands.length > 1 ? { placeholder: 'Choose a brand' } : {})}
            error={choiceErrors['brandId']}
          />
        )}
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
        <div className="actions">
          <button type="submit" className="secondary" disabled={form.pending}>
            Add account
          </button>
          <button type="button" disabled={form.pending} onClick={onClose}>
            Close
          </button>
        </div>
      </form>
    </section>
  );
}

/**
 * Everything to know and do about one existing account: its details and status in words, what to
 * do when it needs reconnecting, the Discord webhook, the profile address and delete.
 */
export function AccountPanel({
  account,
  canManage,
  managesOrganisation,
  note,
  onUpdated,
  onTest,
  onDeleted,
  onClose,
}: {
  readonly account: SocialAccountDto;
  readonly canManage: boolean;
  readonly managesOrganisation: boolean;
  /** Said under the heading, for example which venture the account is in. */
  readonly note?: string | undefined;
  readonly onUpdated: (account: SocialAccountDto) => void;
  /** Opens the connection test for this account. Undefined when it cannot be tested now. */
  readonly onTest?: (() => void) | undefined;
  readonly onDeleted: () => void;
  readonly onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const panel = useRef<HTMLElement | null>(null);
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const name = formatPlatformAccount(account.platform, account.handle);

  // Opening the panel moves focus to it and brings it into view.
  useEffect(() => {
    const element = panel.current;
    if (element === null) return;
    if (typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'nearest' });
    element.focus();
  }, [account.id]);

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancelButton.current?.focus();
      else deleteButton.current?.focus();
      previous.current = confirming;
    }
  }, [confirming]);

  // Escape closes the panel when focus is in it, or nowhere in particular (a button that
  // disabled itself lets focus fall back to the page).
  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const active = document.activeElement;
      if (active === document.body || (active !== null && panel.current?.contains(active))) {
        onClose();
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const byHand = account.publishMode === 'manual';
  // TikTok, YouTube and LinkedIn accounts show their login with their own controls below.
  const ownLogin =
    account.platform === 'tiktok' ||
    account.platform === 'youtube' ||
    account.platform === 'linkedin';
  const label = PLATFORM_RULES[account.platform].label;

  return (
    <section
      ref={panel}
      tabIndex={-1}
      className="panel account-panel"
      aria-labelledby={`account-panel-${account.id}`}
    >
      <h2 id={`account-panel-${account.id}`}>{name}</h2>
      {note !== undefined && <p>{note}</p>}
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
      <p>{lastTestedText(account)}</p>
      {byHand && !ownLogin && (
        <p>
          Posts for this account are not sent by the app. When one is due it appears under Ready to
          post, and you post it on {PLATFORM_RULES[account.platform].label} yourself.
        </p>
      )}
      {!byHand &&
        !ownLogin &&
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
        account.platform !== 'discord' &&
        !ownLogin && (
          <p>
            {label} no longer accepts this connection, or it has expired
            {account.connectionExpiresAt !== null &&
              ` (expiry date: ${formatUtcDate(account.connectionExpiresAt)})`}
            .{' '}
            {account.platform === 'instagram'
              ? 'Connect Instagram again'
              : 'Reconnect Meta on the Instagram and Facebook connection page'}{' '}
            to publish to this account.{' '}
            {managesOrganisation && (
              <Link to="/accounts/meta">Open the Instagram and Facebook connection page</Link>
            )}
          </p>
        )}
      {PLATFORM_RULES[account.platform].linkVia === 'tiktok_login' && (
        <TiktokControls
          account={account}
          name={name}
          canManage={canManage && !confirming}
          onUpdated={onUpdated}
        />
      )}
      {PLATFORM_RULES[account.platform].linkVia === 'youtube_login' && (
        <YoutubeControls
          account={account}
          name={name}
          canManage={canManage && !confirming}
          onUpdated={onUpdated}
        />
      )}
      {PLATFORM_RULES[account.platform].linkVia === 'linkedin_login' && (
        <LinkedinControls account={account} managesOrganisation={managesOrganisation} />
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
      <div className="actions">
        {onTest !== undefined && !confirming && (
          <button type="button" onClick={onTest}>
            Test this account
          </button>
        )}
        {canManage && !confirming && (
          <button type="button" ref={deleteButton} onClick={() => setConfirming(true)}>
            Delete account
          </button>
        )}
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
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
    </section>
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
