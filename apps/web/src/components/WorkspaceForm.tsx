import { useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { WORKSPACE_STATUSES } from '@sp/contracts';
import type { WorkspaceStatus } from '@sp/contracts';
import { FormError, SelectField, TextAreaField, TextField, useFocusFirstError } from './fields.js';
import { useFormState } from '../forms.js';
import type { FieldErrors } from '../forms.js';

export interface WorkspaceFormValues {
  readonly name: string;
  readonly description: string;
  readonly timezone: string;
  readonly status: WorkspaceStatus;
}

export const DEFAULT_TIME_ZONE = 'Europe/London';

export const STATUS_LABELS: Readonly<Record<WorkspaceStatus, string>> = {
  active: 'Active',
  planned: 'Planned',
  archived: 'Archived',
};

export const WORKSPACE_LABELS = {
  name: 'Name',
  description: 'Description',
  timezone: 'Time zone',
  status: 'Status',
};

const KNOWN_FIELDS = ['name', 'description', 'timezone', 'status', 'slug'];

function isStatus(value: string): value is WorkspaceStatus {
  return (WORKSPACE_STATUSES as readonly string[]).includes(value);
}

let cachedZones: readonly string[] | undefined;
function timeZoneNames(): readonly string[] {
  cachedZones ??=
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return cachedZones;
}

interface WorkspaceFormProps<T> {
  readonly initial: WorkspaceFormValues;
  readonly submitLabel: string;
  readonly buildRequest: (values: WorkspaceFormValues) => { data: T } | { errors: FieldErrors };
  readonly send: (data: T) => Promise<void>;
  /** Clear the name and description after a successful save (used for "new"). */
  readonly resetOnSuccess?: boolean;
  /** Extra controls shown above the name field, such as the organisation. */
  readonly children?: ReactNode;
}

export function WorkspaceForm<T>({
  initial,
  submitLabel,
  buildRequest,
  send,
  resetOnSuccess = false,
  children,
}: WorkspaceFormProps<T>) {
  const [values, setValues] = useState<WorkspaceFormValues>(initial);
  const form = useFormState(KNOWN_FIELDS);
  const formRef = useFocusFirstError(form.errors);
  const zoneListId = useId();

  function set<K extends keyof WorkspaceFormValues>(key: K, value: WorkspaceFormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await form.submit({
      validate: () => buildRequest(values),
      send,
      conflict: {
        field: 'name',
        message:
          'A workspace with this name, or one that gives the same web address, already exists. Choose a different name.',
      },
    });
    if (saved && resetOnSuccess) {
      setValues((current) => ({ ...current, name: '', description: '' }));
    }
  }

  return (
    <form
      noValidate
      ref={formRef}
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      <FormError errors={form.errors} />
      {children}
      <TextField
        label="Name"
        value={values.name}
        onChange={(value) => set('name', value)}
        error={form.errors['name']}
      />
      <TextAreaField
        label="Description (optional)"
        value={values.description}
        onChange={(value) => set('description', value)}
        error={form.errors['description']}
      />
      <TextField
        label="Time zone"
        hint="An IANA time zone name, for example Europe/London."
        list={zoneListId}
        value={values.timezone}
        onChange={(value) => set('timezone', value)}
        error={form.errors['timezone']}
      />
      <datalist id={zoneListId}>
        {timeZoneNames().map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      <SelectField
        label="Status"
        value={values.status}
        onChange={(value) => {
          if (isStatus(value)) set('status', value);
        }}
        options={WORKSPACE_STATUSES.map((status) => ({
          value: status,
          label: STATUS_LABELS[status],
        }))}
        error={form.errors['status']}
      />
      <button type="submit" className="primary" disabled={form.pending}>
        {submitLabel}
      </button>
    </form>
  );
}
