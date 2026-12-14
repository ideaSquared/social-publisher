import { useCallback, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { PLATFORM_RULES, isMetaResult } from '@sp/contracts';
import type {
  BrandDto,
  LinkMetaAccountsRequest,
  MetaDiscoveredAccountDto,
  MetaPendingConnectionDto,
  MetaResult,
  SocialAccountDto,
} from '@sp/contracts';
import {
  cancelMetaPending,
  linkMetaAccounts,
  listMetaPending,
  metaStartUrl,
} from '../api/client.js';
import { FormError } from './fields.js';
import { FORM_KEY, useFormState } from '../forms.js';
import { useResource } from '../hooks.js';

export const META_RESULT_MESSAGES: Readonly<
  Record<MetaResult, { readonly tone: 'status' | 'alert'; readonly text: string }>
> = {
  connected: {
    tone: 'status',
    text: 'The Instagram login is complete. Choose below which accounts belong to this workspace.',
  },
  denied: {
    tone: 'alert',
    text: 'The Instagram login was cancelled, or Meta did not give access. Nothing was connected.',
  },
  state_invalid: {
    tone: 'alert',
    text: 'The login link was not valid or had expired. Start the connection again.',
  },
  not_configured: {
    tone: 'alert',
    text: 'Meta app secret is not configured, so Instagram cannot be connected. See the Meta app set-up guide.',
  },
  exchange_failed: {
    tone: 'alert',
    text: 'Meta did not complete the login. Try again. If it keeps failing, check the Meta app settings.',
  },
  no_accounts: {
    tone: 'alert',
    text: 'The login did not share any Instagram professional accounts. Connect again and select at least one account.',
  },
};

/** The result of the last Meta login, read from the address. Shows a fixed message only. */
export function MetaResultNotice() {
  const [params, setParams] = useSearchParams();
  const result = params.get('meta');
  if (!isMetaResult(result)) return null;
  const message = META_RESULT_MESSAGES[result];
  return (
    <div className={message.tone === 'alert' ? 'form-error' : 'notice'} role={message.tone}>
      {message.tone === 'alert' && <span className="error-prefix">Error: </span>}
      {message.text}{' '}
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.delete('meta');
          setParams(next, { replace: true });
        }}
      >
        Dismiss
      </button>
    </div>
  );
}

interface MetaConnectSectionProps {
  readonly workspaceId: string;
  readonly brands: readonly BrandDto[];
  readonly accounts: readonly SocialAccountDto[];
  readonly onAccountsChange: (accounts: readonly SocialAccountDto[]) => void;
}

/** Connect Instagram, and choose which of the accounts Meta shared belong to this workspace. */
export function MetaConnectSection({
  workspaceId,
  brands,
  accounts,
  onAccountsChange,
}: MetaConnectSectionProps) {
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listMetaPending(workspaceId, signal), [workspaceId]),
  );
  const pending = state.status === 'ready' ? state.data : [];

  return (
    <section className="panel" aria-labelledby="instagram-connection-heading">
      <h2 id="instagram-connection-heading">Instagram connection</h2>
      <MetaResultNotice />
      <p>
        Connecting uses Meta&apos;s login. One login can share Instagram accounts from several
        brands, and you choose which ones belong to this workspace.
      </p>
      <p>
        <a className="button primary" href={metaStartUrl(workspaceId)}>
          Connect Instagram
        </a>
      </p>
      {state.status === 'loading' && <p role="status">Checking for a completed login.</p>}
      {pending.map((connection) => (
        <PendingConnection
          key={connection.id}
          workspaceId={workspaceId}
          connection={connection}
          brands={brands}
          accounts={accounts}
          onDone={(updated) => {
            if (updated !== undefined) onAccountsChange(updated);
            update((current) => current.filter((item) => item.id !== connection.id));
          }}
        />
      ))}
    </section>
  );
}

const SKIP = 'skip';

/** What to do with one discovered account: "skip", "account:<id>" or "brand:<id>". */
function defaultChoice(found: MetaDiscoveredAccountDto): string {
  const target = found.linkedAccountId ?? found.matchingAccountId;
  return target === null ? SKIP : `account:${target}`;
}

function PendingConnection({
  workspaceId,
  connection,
  brands,
  accounts,
  onDone,
}: {
  readonly workspaceId: string;
  readonly connection: MetaPendingConnectionDto;
  readonly brands: readonly BrandDto[];
  readonly accounts: readonly SocialAccountDto[];
  readonly onDone: (updated: readonly SocialAccountDto[] | undefined) => void;
}) {
  const headingId = useId();
  const [choices, setChoices] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      connection.accounts.map((found) => [found.instagramUserId, defaultChoice(found)]),
    ),
  );
  const form = useFormState([]);
  const instagramAccounts = accounts.filter((account) => account.platform === 'instagram');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let saved: readonly SocialAccountDto[] | undefined;
    const ok = await form.submit<LinkMetaAccountsRequest>({
      validate: () => {
        const links: LinkMetaAccountsRequest['links'][number][] = [];
        for (const found of connection.accounts) {
          const choice = choices[found.instagramUserId] ?? SKIP;
          const [kind, target = ''] = choice.split(':');
          if (kind === 'account')
            links.push({ instagramUserId: found.instagramUserId, accountId: target });
          if (kind === 'brand')
            links.push({ instagramUserId: found.instagramUserId, brandId: target });
        }
        if (links.length === 0) {
          return { errors: { [FORM_KEY]: 'Choose at least one account to connect, or cancel.' } };
        }
        return { data: { connectionId: connection.id, links } };
      },
      send: async (data) => {
        saved = await linkMetaAccounts(workspaceId, data);
      },
    });
    if (ok) onDone(saved);
  }

  async function handleCancel() {
    await form
      .submit({
        validate: () => ({ data: undefined }),
        send: () => cancelMetaPending(workspaceId, connection.id),
      })
      .then((ok) => {
        if (ok) onDone(undefined);
      });
  }

  return (
    <form
      noValidate
      aria-labelledby={headingId}
      className="meta-picker"
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      <h3 id={headingId}>Choose Instagram accounts</h3>
      <p className="hint">
        Link each account to one already in this workspace, add it to a brand, or skip it. Accounts
        you skip are forgotten.
      </p>
      <FormError errors={form.errors} />
      {connection.accounts.map((found) => {
        const selectId = `${headingId}-${found.instagramUserId}`;
        return (
          <div className="field" key={found.instagramUserId}>
            <label htmlFor={selectId}>@{found.username}</label>
            <select
              id={selectId}
              value={choices[found.instagramUserId] ?? SKIP}
              onChange={(event) =>
                setChoices((current) => ({
                  ...current,
                  [found.instagramUserId]: event.target.value,
                }))
              }
            >
              <option value={SKIP}>Skip this account</option>
              {instagramAccounts.length > 0 && (
                <optgroup label="Link to an existing account">
                  {instagramAccounts.map((account) => (
                    <option key={account.id} value={`account:${account.id}`}>
                      {PLATFORM_RULES[account.platform].label} @{account.handle} (
                      {account.brandName})
                    </option>
                  ))}
                </optgroup>
              )}
              {brands.length > 0 && (
                <optgroup label="Add as a new account">
                  {brands.map((brand) => (
                    <option key={brand.id} value={`brand:${brand.id}`}>
                      Add to {brand.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            {found.linkedAccountId !== null && (
              <p className="hint">Already linked. Saving uses the new login for it.</p>
            )}
          </div>
        );
      })}
      <div className="actions">
        <button type="submit" className="primary" disabled={form.pending}>
          Save accounts
        </button>
        <button
          type="button"
          disabled={form.pending}
          onClick={() => {
            void handleCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
