import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BULK_ROW_LIMIT, parseAccountRows } from '@sp/contracts';
import type {
  BulkAccountRow,
  BulkAccountsResponse,
  BulkAddedDto,
  BulkPreviewDto,
  BulkRowResultDto,
  BulkTargetDto,
} from '@sp/contracts';
import { bulkAccounts, toApiError } from '../api/client.js';
import { TextAreaField } from '../components/fields.js';
import { useDocumentTitle } from '../hooks.js';

const EXAMPLE = 'Brand\tPlatform\tHandle\tProfile URL\tAccount status';
const EXAMPLE_ROW =
  'Example Brand\tTikTok\texamplebrand\thttps://www.tiktok.com/@examplebrand\tCreated';

const OUTCOME_LABELS: Readonly<Record<BulkRowResultDto['outcome'], string>> = {
  will_add: 'Will be added',
  exists: 'Already exists',
  not_created: 'Skipped',
  instagram: 'Skipped',
  needs_brand: 'Choose a brand',
  problem: 'Problem',
};

interface Settings {
  readonly includeNotCreated: boolean;
  readonly includeInstagram: boolean;
  readonly brandChoices: Readonly<Record<string, string>>;
}

type Step =
  | { readonly name: 'paste' }
  | { readonly name: 'preview'; readonly preview: BulkPreviewDto }
  | { readonly name: 'result'; readonly added: BulkAddedDto };

function ErrorMessage({ message }: { readonly message: string }) {
  return (
    <p className="form-error" role="alert">
      <span className="error-prefix">Error: </span>
      {message}
    </p>
  );
}

/** Paste rows from a spreadsheet, check them, then add them all at once. */
export function AddAccountsFromListPage() {
  useDocumentTitle('Add accounts from a list');
  const [text, setText] = useState('');
  const [rows, setRows] = useState<readonly BulkAccountRow[]>([]);
  const [settings, setSettings] = useState<Settings>({
    includeNotCreated: false,
    includeInstagram: false,
    brandChoices: {},
  });
  const [step, setStep] = useState<Step>({ name: 'paste' });
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  // Moves focus to the heading when the step changes, so screen reader users hear the new page.
  useEffect(() => {
    headingRef.current?.focus();
  }, [step.name]);

  async function call(
    nextRows: readonly BulkAccountRow[],
    nextSettings: Settings,
    dryRun: boolean,
    expectedIndexes?: readonly number[],
  ): Promise<BulkAccountsResponse | undefined> {
    setPending(true);
    setError(undefined);
    try {
      return await bulkAccounts({
        dryRun,
        rows: [...nextRows],
        includeNotCreated: nextSettings.includeNotCreated,
        includeInstagram: nextSettings.includeInstagram,
        brandChoices: { ...nextSettings.brandChoices },
        ...(expectedIndexes === undefined ? {} : { expectedIndexes: [...expectedIndexes] }),
      });
    } catch (caught) {
      setError(toApiError(caught).message);
      return undefined;
    } finally {
      setPending(false);
    }
  }

  async function check() {
    setNotice(undefined);
    const parsed = parseAccountRows(text).rows;
    if (parsed.length === 0) {
      setError('There are no rows to check. Paste at least one row.');
      return;
    }
    if (parsed.length > BULK_ROW_LIMIT) {
      setError(`Paste at most ${BULK_ROW_LIMIT} rows at a time. You pasted ${parsed.length}.`);
      return;
    }
    const fresh: Settings = { ...settings, brandChoices: {} };
    const response = await call(parsed, fresh, true);
    if (response === undefined) return;
    setRows(parsed);
    setSettings(fresh);
    setStep({ name: 'preview', preview: response.preview });
  }

  async function change(next: Settings) {
    const response = await call(rows, next, true);
    if (response === undefined) return;
    setSettings(next);
    setStep({ name: 'preview', preview: response.preview });
  }

  async function confirm(preview: BulkPreviewDto) {
    const indexes = preview.rows.filter((row) => row.outcome === 'will_add').map((r) => r.index);
    const response = await call(rows, settings, false, indexes);
    if (response === undefined) return;
    if (response.added !== null) {
      setNotice(undefined);
      setStep({ name: 'result', added: response.added });
      return;
    }
    setNotice(response.refused ?? 'Nothing was added.');
    setStep({ name: 'preview', preview: response.preview });
  }

  return (
    <>
      <h1 tabIndex={-1} ref={headingRef}>
        Add accounts from a list
      </h1>
      {error !== undefined && <ErrorMessage message={error} />}
      {step.name === 'paste' && (
        <section className="panel" aria-labelledby="paste-heading">
          <h2 id="paste-heading">Paste your rows</h2>
          <p>
            Copy the rows from your spreadsheet and paste them below. Nothing is added until you
            have checked the list on the next screen.
          </p>
          <p>
            The columns are Brand, Platform, Handle, Profile URL and Account status, in that order.
            Profile URL and Account status are optional. A first row naming the columns is skipped.
            Tabs (copied from a spreadsheet) or commas can separate the columns.
          </p>
          <pre
            className="example-line"
            role="region"
            tabIndex={0}
            aria-label="Example of the rows to paste"
          >
            {`${EXAMPLE}\n${EXAMPLE_ROW}`}
          </pre>
          <TextAreaField
            label="Rows"
            value={text}
            onChange={setText}
            rows={12}
            hint="One account per line."
          />
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={pending || text.trim() === ''}
              onClick={() => void check()}
            >
              Check the list
            </button>
          </div>
        </section>
      )}
      {step.name === 'preview' && (
        <Preview
          preview={step.preview}
          settings={settings}
          pending={pending}
          notice={notice}
          onChange={(next) => void change(next)}
          onConfirm={() => void confirm(step.preview)}
          onBack={() => {
            setNotice(undefined);
            setError(undefined);
            setStep({ name: 'paste' });
          }}
        />
      )}
      {step.name === 'result' && (
        <section className="panel" aria-labelledby="result-heading">
          <h2 id="result-heading">
            {step.added.total === 1 ? '1 account added' : `${step.added.total} accounts added`}
          </h2>
          <ul className="item-list">
            {step.added.byWorkspace.map((workspace) => (
              <li key={workspace.workspaceId}>
                <Link to={`/accounts?venture=${encodeURIComponent(workspace.workspaceId)}`}>
                  {workspace.workspaceName}
                </Link>
                <p>{workspace.count === 1 ? '1 account' : `${workspace.count} accounts`} added.</p>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                setText('');
                setRows([]);
                setSettings({
                  includeNotCreated: false,
                  includeInstagram: false,
                  brandChoices: {},
                });
                setStep({ name: 'paste' });
              }}
            >
              Add more accounts
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function Preview({
  preview,
  settings,
  pending,
  notice,
  onChange,
  onConfirm,
  onBack,
}: {
  readonly preview: BulkPreviewDto;
  readonly settings: Settings;
  readonly pending: boolean;
  readonly notice: string | undefined;
  readonly onChange: (settings: Settings) => void;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}) {
  const { counts } = preview;
  // One choice per Brand value, however many rows share it.
  const unresolved = new Map<string, BulkRowResultDto>();
  for (const row of preview.rows) {
    if (row.outcome === 'needs_brand' && !unresolved.has(row.brandKey)) {
      unresolved.set(row.brandKey, row);
    }
  }
  const hasNotCreated = counts.notCreated > 0 || settings.includeNotCreated;
  const hasInstagram = counts.instagram > 0 || settings.includeInstagram;
  const canAdd = counts.willAdd > 0 && counts.needsBrand === 0;

  return (
    <>
      <section className="panel" aria-labelledby="summary-heading">
        <h2 id="summary-heading">Check the list</h2>
        {notice !== undefined && <ErrorMessage message={notice} />}
        <ul className="count-list" aria-label="Summary">
          <li>{counts.willAdd} will be added</li>
          <li>{counts.exists} already exist</li>
          <li>{counts.notCreated + counts.instagram} skipped</li>
          <li>{counts.needsBrand} need a brand</li>
          <li>{counts.problems} with a problem</li>
        </ul>
        {hasNotCreated && (
          <label className="check">
            <input
              type="checkbox"
              checked={settings.includeNotCreated}
              disabled={pending}
              onChange={(event) =>
                onChange({ ...settings, includeNotCreated: event.target.checked })
              }
            />
            <span>Add accounts whose status is not Created as well</span>
          </label>
        )}
        {hasInstagram && (
          <label className="check">
            <input
              type="checkbox"
              checked={settings.includeInstagram}
              disabled={pending}
              onChange={(event) =>
                onChange({ ...settings, includeInstagram: event.target.checked })
              }
            />
            <span>Add Instagram accounts as accounts that are not connected</span>
          </label>
        )}
        {unresolved.size > 0 && (
          <>
            <h3>Choose a brand</h3>
            <p>
              Each value below matched no brand, or more than one. Your choice applies to every row
              with that value.
            </p>
            {[...unresolved.values()].map((row) => (
              <BrandChoice
                key={row.brandKey}
                row={row}
                targets={preview.targets}
                value={settings.brandChoices[row.brandKey] ?? ''}
                disabled={pending}
                onChange={(brandId) => {
                  const others = Object.fromEntries(
                    Object.entries(settings.brandChoices).filter(([key]) => key !== row.brandKey),
                  );
                  onChange({
                    ...settings,
                    brandChoices: brandId === '' ? others : { ...others, [row.brandKey]: brandId },
                  });
                }}
              />
            ))}
          </>
        )}
        <div className="table-scroll">
          <table className="data-table">
            <caption className="visually-hidden">Rows from your list</caption>
            <thead>
              <tr>
                <th scope="col">Line</th>
                <th scope="col">Brand</th>
                <th scope="col">Account</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((row) => (
                <tr key={row.index}>
                  <td>{row.line}</td>
                  <td>{row.brandValue === '' ? 'None' : row.brandValue}</td>
                  <td>{row.account === '' ? 'None' : row.account}</td>
                  <td>
                    <strong>{OUTCOME_LABELS[row.outcome]}.</strong> {row.message}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {preview.targets.length === 0 && (
          <p>You cannot add accounts to any venture that has a brand.</p>
        )}
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={pending || !canAdd}
            onClick={onConfirm}
          >
            {counts.willAdd === 1 ? 'Add 1 account' : `Add ${counts.willAdd} accounts`}
          </button>
          <button type="button" disabled={pending} onClick={onBack}>
            Back to the list
          </button>
        </div>
        {counts.needsBrand > 0 && (
          <p className="hint">Choose a brand for every value above to continue.</p>
        )}
      </section>
    </>
  );
}

function BrandChoice({
  row,
  targets,
  value,
  disabled,
  onChange,
}: {
  readonly row: BulkRowResultDto;
  readonly targets: readonly BulkTargetDto[];
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (brandId: string) => void;
}) {
  const id = useId();
  const limited = targets
    .map((target) => ({
      ...target,
      brands: target.brands.filter((brand) => row.candidateBrandIds.includes(brand.id)),
    }))
    .filter((target) => target.brands.length > 0);
  const options = row.candidateBrandIds.length > 0 && limited.length > 0 ? limited : targets;
  const name = row.brandValue === '' ? 'no brand' : `“${row.brandValue}”`;
  return (
    <div className="field">
      <label htmlFor={id}>Brand for {name}</label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose a brand</option>
        {options.map((target) => (
          <optgroup key={target.workspaceId} label={target.workspaceName}>
            {target.brands.map((brand) => (
              <option key={brand.id} value={brand.id}>
                {brand.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}
