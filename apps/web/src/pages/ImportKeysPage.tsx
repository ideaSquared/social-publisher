import { useCallback, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import {
  IMPORT_KEY_LIMIT,
  IMPORT_KEY_SCOPES,
  IMPORT_KEY_SCOPE_DESCRIPTIONS,
  createImportKeyRequestSchema,
} from '@sp/contracts';
import type { CreatedImportKeyDto, ImportKeyDto, ImportKeyScope } from '@sp/contracts';
import { createImportKey, listImportKeys, revokeImportKey, toApiError } from '../api/client.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { TextField } from '../components/fields.js';
import { formatUtcDate } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useManagedOrganisations } from '../session.js';

const SCOPE_LABELS: Readonly<Record<ImportKeyScope, string>> = {
  drafts: 'Drafts only',
  build: 'Build',
  full: 'Full',
};

/** Import keys: what the post generator uses to send posts to this app. */
export function ImportKeysPage() {
  useDocumentTitle('Import keys');
  const organisation = useManagedOrganisations()[0];
  return (
    <>
      <h1>Import keys</h1>
      <p className="back-link">
        <Link to="/system">Back to System status</Link>
      </p>
      <p>
        An import key lets the post generator send posts to this app. Posts it sends wait in Needs
        approval until you approve them. A key can only be used for importing: it cannot sign in,
        and it cannot read or change anything else. Each key has a scope that limits what it may do
        when importing.
      </p>
      {organisation === undefined ? (
        <p>Only an organisation owner or admin can manage import keys.</p>
      ) : (
        <ImportKeys key={organisation.id} organisationId={organisation.id} />
      )}
    </>
  );
}

function ErrorLine({ message }: { readonly message: string }) {
  return (
    <p className="form-error" role="alert">
      <span className="error-prefix">Error: </span>
      {message}
    </p>
  );
}

function ImportKeys({ organisationId }: { readonly organisationId: string }) {
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listImportKeys(organisationId, signal), [organisationId]),
  );
  const [created, setCreated] = useState<CreatedImportKeyDto | undefined>(undefined);

  if (state.status === 'loading') return <p role="status">Loading import keys.</p>;
  if (state.status === 'error') return <ErrorLine message={state.error.message} />;
  const keys = state.data;
  const inUse = keys.filter((key) => key.revokedAt === null).length;

  return (
    <>
      {created !== undefined && (
        <section className="panel" aria-labelledby="new-key-heading">
          <h2 id="new-key-heading">Your new import key</h2>
          <p>
            This is the only time the whole key is shown. Copy it now and put it in the
            generator&apos;s settings. If you lose it, revoke it and make another.
          </p>
          <p>
            <code aria-label="The new import key">{created.secret}</code>
          </p>
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setCreated(undefined)}>
              I have copied it
            </button>
          </div>
        </section>
      )}
      <CreateForm
        organisationId={organisationId}
        full={inUse >= IMPORT_KEY_LIMIT}
        onCreated={(result) => {
          setCreated(result);
          update((current) => [...current, result.key]);
        }}
      />
      <section className="panel" aria-labelledby="keys-heading">
        <h2 id="keys-heading">Keys</h2>
        {keys.length === 0 ? (
          <p>There are no import keys yet.</p>
        ) : (
          <div className="table-scroll" role="region" aria-label="Import keys table" tabIndex={0}>
            <table className="data-table keys-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Scope</th>
                  <th scope="col">Starts with</th>
                  <th scope="col">Created</th>
                  <th scope="col">Last used</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => (
                  <KeyRow
                    key={key.id}
                    item={key}
                    onRevoked={(revoked) =>
                      update((current) =>
                        current.map((item) => (item.id === revoked.id ? revoked : item)),
                      )
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function CreateForm({
  organisationId,
  full,
  onCreated,
}: {
  readonly organisationId: string;
  readonly full: boolean;
  readonly onCreated: (result: CreatedImportKeyDto) => void;
}) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ImportKeyScope | undefined>(undefined);
  const [scopeError, setScopeError] = useState<string | undefined>(undefined);
  const scopeGroup = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [nameError, setNameError] = useState<string | undefined>(undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    const parsed = createImportKeyRequestSchema.safeParse({ name, scope });
    if (!parsed.success) {
      setNameError(
        name.trim() === ''
          ? 'Enter a name.'
          : name.trim().length > 80
            ? 'The name must be at most 80 characters.'
            : undefined,
      );
      setScopeError(scope === undefined ? 'Choose what the key may do.' : undefined);
      return;
    }
    setNameError(undefined);
    setScopeError(undefined);
    setPending(true);
    try {
      onCreated(await createImportKey(organisationId, parsed.data));
      setName('');
      setScope(undefined);
    } catch (failure) {
      setError(toApiError(failure).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="make-key-heading">
      <h2 id="make-key-heading">Make a key</h2>
      <form aria-label="Make an import key" onSubmit={(event) => void submit(event)} noValidate>
        <TextField
          label="Name"
          hint="What the key is for, such as the computer the generator runs on."
          value={name}
          error={nameError}
          onChange={setName}
        />
        <fieldset aria-describedby={scopeError === undefined ? undefined : `${scopeGroup}-error`}>
          <legend>What the key may do</legend>
          {IMPORT_KEY_SCOPES.map((option) => (
            <label key={option} className="check">
              <input
                type="radio"
                name={scopeGroup}
                value={option}
                checked={scope === option}
                onChange={() => setScope(option)}
              />
              <span>
                <strong>{SCOPE_LABELS[option]}.</strong> {IMPORT_KEY_SCOPE_DESCRIPTIONS[option]}
              </span>
            </label>
          ))}
          {scopeError !== undefined && (
            <p className="form-error" id={`${scopeGroup}-error`} role="alert">
              <span className="error-prefix">Error: </span>
              {scopeError}
            </p>
          )}
        </fieldset>
        {error !== undefined && <ErrorLine message={error} />}
        {full && (
          <p>
            There are already {IMPORT_KEY_LIMIT} keys in use. Revoke one you no longer need first.
          </p>
        )}
        <div className="actions">
          <button type="submit" className="secondary" disabled={pending || full}>
            Make import key
          </button>
        </div>
      </form>
    </section>
  );
}

function KeyRow({
  item,
  onRevoked,
}: {
  readonly item: ImportKeyDto;
  readonly onRevoked: (key: ImportKeyDto) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  async function revoke() {
    setPending(true);
    setError(undefined);
    try {
      onRevoked(await revokeImportKey(item.id));
      setConfirming(false);
    } catch (failure) {
      setError(toApiError(failure).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <tr>
      <th scope="row">{item.name}</th>
      <td>{SCOPE_LABELS[item.scope]}</td>
      <td>
        <code>{item.prefix}</code>
      </td>
      <td>
        {formatUtcDate(item.createdAt)}
        {item.createdByName === null ? '' : ` by ${item.createdByName}`}
      </td>
      <td>{item.lastUsedAt === null ? 'Never' : formatUtcDate(item.lastUsedAt)}</td>
      <td>{item.revokedAt === null ? 'In use' : `Revoked ${formatUtcDate(item.revokedAt)}`}</td>
      <td>
        {item.revokedAt === null &&
          (confirming ? (
            <>
              <ConfirmAction
                groupLabel={`Confirm revoking ${item.name}`}
                question={`Revoke "${item.name}"? The generator using it stops working at once. This cannot be undone.`}
                confirmLabel="Revoke key"
                pending={pending}
                onConfirm={() => void revoke()}
                onCancel={() => setConfirming(false)}
              />
              {error !== undefined && <ErrorLine message={error} />}
            </>
          ) : (
            <button type="button" onClick={() => setConfirming(true)}>
              Revoke
            </button>
          ))}
      </td>
    </tr>
  );
}
