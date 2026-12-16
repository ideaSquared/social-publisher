import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link } from 'react-router';
import {
  PLATFORMS,
  PLATFORM_RULES,
  POSTIZ_NO_TEST_MESSAGE,
  allowedSitesText,
  createSocialAccountRequestSchema,
  formatAccountName,
  formatPlatformAccount,
  platformUrlProblem,
} from '@sp/contracts';
import type {
  AccountListItemDto,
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
import type { AccountView } from '../accountsView.js';
import { lastTestedText } from './AccountTests.js';
import { NextActionButton, StatusChip } from './AccountsList.js';
import { DiscordWebhookControls } from './DiscordWebhookControls.js';
import { TiktokControls } from './TiktokControls.js';
import { PostizControls } from './PostizControls.js';
import { YoutubeControls } from './YoutubeControls.js';
import { LinkedinControls } from './LinkedinControls.js';
import { ConfirmDelete } from './ConfirmDelete.js';
import { HowThisWorks } from './HowThisWorks.js';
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

/** One titled part of the account panel. */
function PanelSection({
  title,
  className,
  children,
}: {
  readonly title: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      className={className === undefined ? 'drawer-section' : `drawer-section ${className}`}
      aria-labelledby={id}
    >
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

/**
 * One existing account, opened from its row's Manage button: a side panel on wide screens and a
 * full-screen sheet on phones, so the table does not move. It is a modal dialog: focus goes to
 * its title, stays inside it, and Close, Escape or a click outside closes it. The parts are
 * always in the same order: Status, Connection, Test, Details, then Delete account.
 */
export function AccountPanel({
  account,
  view,
  now,
  canManage,
  managesOrganisation,
  note,
  testing,
  testSlot,
  openWebhookForm,
  onUpdated,
  onTest,
  onResults,
  onDeleted,
  onClose,
}: {
  readonly account: AccountListItemDto;
  /** What the account's row says: the state, the reason and the one next step. */
  readonly view: AccountView;
  /** The time the page worked the view out at. */
  readonly now: Date;
  readonly canManage: boolean;
  readonly managesOrganisation: boolean;
  /** Said under the heading, for example which venture the account is in. */
  readonly note?: string | undefined;
  /** The test confirmation for this account is open. */
  readonly testing?: boolean;
  /** Where the test confirmation is shown, under "Test this account". */
  readonly testSlot?: (element: HTMLDivElement | null) => void;
  /** Opened from the row's "Add webhook" or "Replace webhook": the webhook form opens at once. */
  readonly openWebhookForm?: boolean;
  readonly onUpdated: (account: SocialAccountDto) => void;
  /** Opens or closes the connection test for this account. Undefined when it cannot be tested now. */
  readonly onTest?: (() => void) | undefined;
  /** Closes the panel and moves to the connection test results. */
  readonly onResults: () => void;
  readonly onDeleted: () => void;
  readonly onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [webhookForm, setWebhookForm] = useState(openWebhookForm === true ? 1 : 0);
  // TikTok and YouTube cannot be connected when the server is not set up for them.
  const [loginConfigured, setLoginConfigured] = useState(true);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const title = useRef<HTMLHeadingElement | null>(null);
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const name = formatPlatformAccount(account.platform, account.handle);
  const titleId = `account-panel-${account.id}`;
  const rules = PLATFORM_RULES[account.platform];
  const byHand = account.publishMode === 'manual';
  const editable = canManage && !confirming;

  // Opening shows the dialog and puts focus on its title. The page does not scroll.
  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (!element.open) element.showModal();
    // A form that opened with the panel (the webhook form, from the row's "Add webhook") takes
    // focus. Otherwise the title does.
    const field = element.querySelector<HTMLElement>('.discord-webhook form input');
    (field ?? title.current)?.focus({ preventScroll: true });
    return () => {
      if (element.open) element.close();
    };
  }, []);

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancelButton.current?.focus();
      else deleteButton.current?.focus();
      previous.current = confirming;
    }
  }, [confirming]);

  const action = view.action;
  // "Test" is the Test part's own button, so it is not repeated under Status.
  const primary =
    action !== undefined &&
    action.kind !== 'test' &&
    !((action.kind === 'tiktok' || action.kind === 'youtube') && !loginConfigured)
      ? action
      : undefined;
  const testIsNext = action?.kind === 'test' && view.needsYou;

  return (
    <dialog
      ref={dialog}
      className="account-drawer"
      aria-labelledby={titleId}
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
      onClick={(event) => {
        // The dialog itself is only hit outside its content: on the backdrop.
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="account-drawer-body">
        <div className="account-drawer-head">
          <h2 id={titleId} ref={title} tabIndex={-1}>
            {name}
          </h2>
          <button type="button" className="sm" onClick={onClose}>
            Close
          </button>
        </div>
        {note !== undefined && <p className="meta">{note}</p>}

        <PanelSection title="Status">
          <p className="drawer-status">
            <StatusChip view={view} />
            {view.detail !== undefined && <span>{sentence(view.detail)}</span>}
          </p>
          {byHand && (
            <p>
              You post it yourself from <Link to="/ready-to-post">Ready to post</Link>.
            </p>
          )}
          {primary !== undefined && !confirming && (
            <div className="actions">
              <NextActionButton
                action={primary}
                account={account}
                className="secondary"
                onTest={() => onTest?.()}
                onPanel={() => setWebhookForm((count) => count + 1)}
                onResults={onResults}
              />
            </div>
          )}
        </PanelSection>

        {rules.linkVia !== null && (
          <PanelSection title="Connection">
            {rules.linkVia === 'meta_login' && (
              <MetaConnection
                account={account}
                managesOrganisation={managesOrganisation}
                now={now}
              />
            )}
            {rules.linkVia === 'tiktok_login' && (
              <TiktokControls
                account={account}
                name={name}
                canManage={editable}
                onUpdated={onUpdated}
                onConfigured={setLoginConfigured}
              />
            )}
            {rules.linkVia === 'tiktok_login' && (
              <PostizControls
                account={account}
                name={name}
                canManage={editable}
                onUpdated={onUpdated}
              />
            )}
            {rules.linkVia === 'youtube_login' && (
              <YoutubeControls
                account={account}
                name={name}
                canManage={editable}
                onUpdated={onUpdated}
                onConfigured={setLoginConfigured}
              />
            )}
            {rules.linkVia === 'linkedin_login' && (
              <LinkedinControls account={account} managesOrganisation={managesOrganisation} />
            )}
            {rules.linkVia === 'webhook' && (
              <DiscordWebhookControls
                account={account}
                name={name}
                canManage={editable}
                formRequest={webhookForm}
                onUpdated={onUpdated}
              />
            )}
          </PanelSection>
        )}

        {!byHand && account.postiz !== null && (
          <PanelSection title="Test">
            <p>{POSTIZ_NO_TEST_MESSAGE}</p>
          </PanelSection>
        )}

        {!byHand && account.postiz === null && (
          <PanelSection title="Test">
            <p>{lastTestedText(account)}</p>
            {onTest !== undefined && !confirming && (
              <div className="actions">
                <button
                  type="button"
                  className={testIsNext ? 'secondary' : 'sm'}
                  aria-expanded={testing === true}
                  onClick={onTest}
                >
                  Test this account
                </button>
              </div>
            )}
            <div ref={testSlot} className="drawer-test-slot" />
          </PanelSection>
        )}

        <PanelSection title="Details">
          <AccountDetails
            account={account}
            name={name}
            canManage={editable}
            onUpdated={onUpdated}
          />
        </PanelSection>

        {canManage && (
          <div className="drawer-delete">
            {!confirming && (
              <button
                type="button"
                ref={deleteButton}
                className="text danger-text"
                onClick={() => setConfirming(true)}
              >
                Delete account
              </button>
            )}
            {confirming && (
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
          </div>
        )}
      </div>
    </dialog>
  );
}

/** A reason as a sentence: with a full stop, once. */
function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** An Instagram or Facebook account: it posts through the organisation's one Meta login. */
function MetaConnection({
  account,
  managesOrganisation,
  now,
}: {
  readonly account: AccountListItemDto;
  readonly managesOrganisation: boolean;
  readonly now: Date;
}) {
  const linked = account.publishMode === 'automatic';
  const expires = account.connectionExpiresAt;
  const expired = expires !== null && new Date(expires).getTime() <= now.getTime();
  return (
    <>
      <p>{linked ? 'Through the Meta login.' : 'Not linked through the Meta login.'}</p>
      {linked && expires !== null && account.connectionStatus === 'connected' && (
        <p>Connection expires on {formatUtcDate(expires)}.</p>
      )}
      {linked && expires !== null && account.connectionStatus !== 'connected' && expired && (
        <p>The login expired on {formatUtcDate(expires)}.</p>
      )}
      {managesOrganisation ? (
        <p>
          <Link to="/accounts/meta">Open the Instagram and Facebook connection page</Link>
        </p>
      ) : (
        <p>An organisation owner or admin connects Meta.</p>
      )}
      <HowThisWorks>
        <p>
          One Meta login covers every Instagram and Facebook account. Accounts and Pages are linked
          on the Instagram and Facebook connection page.
        </p>
      </HowThisWorks>
    </>
  );
}

/** Name, display name, brand, venture and profile address. The profile address is edited here. */
function AccountDetails({
  account,
  name,
  canManage,
  onUpdated,
}: {
  readonly account: AccountListItemDto;
  readonly name: string;
  readonly canManage: boolean;
  readonly onUpdated: (account: SocialAccountDto) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const editButton = useRef<HTMLButtonElement | null>(null);
  const wasEditing = useRef(false);

  // Leaving the form puts focus back on Edit.
  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  return (
    <>
      <dl className="details drawer-details">
        <dt>{PLATFORM_RULES[account.platform].nameLabel}</dt>
        <dd>{formatAccountName(account.platform, account.handle)}</dd>
        {account.displayName !== '' && (
          <>
            <dt>Display name</dt>
            <dd>{account.displayName}</dd>
          </>
        )}
        <dt>Brand</dt>
        <dd>{account.brandName}</dd>
        <dt>Venture</dt>
        <dd>{account.workspaceName}</dd>
        <dt>Profile address</dt>
        <dd>
          {account.profileUrl === null ? (
            'None'
          ) : (
            <a href={account.profileUrl} target="_blank" rel="noreferrer noopener">
              {account.profileUrl}
              <span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          )}
          {canManage && !editing && (
            <>
              {' '}
              <button
                type="button"
                ref={editButton}
                className="text sm"
                aria-label={`Edit profile address for ${name}`}
                onClick={() => {
                  setSaved(false);
                  setEditing(true);
                }}
              >
                Edit
              </button>
            </>
          )}
        </dd>
      </dl>
      {saved && <p role="status">Profile address saved.</p>}
      {canManage && editing && (
        <ProfileAddressForm
          account={account}
          name={name}
          onUpdated={(updated) => {
            onUpdated(updated);
            setSaved(true);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      )}
    </>
  );
}

/** Changes or clears the profile address of one account. */
function ProfileAddressForm({
  account,
  name,
  onUpdated,
  onCancel,
}: {
  readonly account: SocialAccountDto;
  readonly name: string;
  readonly onUpdated: (account: SocialAccountDto) => void;
  readonly onCancel: () => void;
}) {
  const [value, setValue] = useState(account.profileUrl ?? '');
  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const field = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    field.current?.querySelector('input')?.focus();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = platformUrlProblem(account.platform, value);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setError(undefined);
    setPending(true);
    try {
      onUpdated(await updateAccount(account.id, { profileUrl: value.trim() }));
    } catch (caught) {
      const failure = toApiError(caught);
      setError(
        failure.fields.find((item) => item.path === 'profileUrl')?.message ?? failure.message,
      );
      setPending(false);
    }
  }

  return (
    <form
      noValidate
      ref={field}
      aria-label={`Profile address for ${name}`}
      onSubmit={(event) => {
        void save(event);
      }}
    >
      <TextField
        label={`Profile address for ${name}`}
        hint={`An https address on ${allowedSitesText(account.platform)}. Leave empty to remove it.`}
        value={value}
        onChange={setValue}
        error={error}
      />
      <div className="actions">
        <button type="submit" disabled={pending || value.trim() === (account.profileUrl ?? '')}>
          Save profile address
        </button>
        <button type="button" className="text" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
