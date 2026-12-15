import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import {
  CAMPAIGN_PACINGS,
  CAMPAIGN_PACING_DESCRIPTIONS,
  CAMPAIGN_PACING_LABELS,
  CAMPAIGN_STAGES,
  CAMPAIGN_STAGE_LABELS,
  CAMPAIGN_STATUSES,
  CAMPAIGN_STATUS_LABELS,
  createCampaignRequestSchema,
} from '@sp/contracts';
import type {
  BrandDto,
  CampaignDto,
  CampaignPacing,
  CampaignStage,
  CampaignStatus,
  CreateCampaignRequest,
} from '@sp/contracts';
import { useFormState } from '../forms.js';
import type { FieldErrors } from '../forms.js';
import { FormError, SelectField, TextAreaField, TextField, useFocusFirstError } from './fields.js';

interface Values {
  readonly brandId: string;
  readonly name: string;
  readonly stage: '' | CampaignStage;
  readonly type: string;
  readonly status: CampaignStatus;
  readonly paused: boolean;
  readonly startDate: string;
  readonly endDate: string;
  readonly pacing: CampaignPacing;
  readonly goal: string;
  readonly audience: string;
  readonly callToAction: string;
  readonly watchFor: string;
}

const KNOWN = [
  'brandId',
  'name',
  'stage',
  'type',
  'status',
  'startDate',
  'endDate',
  'pacing',
  'goal',
  'audience',
  'callToAction',
  'watchFor',
];

const isStage = (value: string): value is CampaignStage =>
  (CAMPAIGN_STAGES as readonly string[]).includes(value);
const isPacing = (value: string): value is CampaignPacing =>
  (CAMPAIGN_PACINGS as readonly string[]).includes(value);
const isStatus = (value: string): value is CampaignStatus =>
  (CAMPAIGN_STATUSES as readonly string[]).includes(value);

function valuesOf(campaign: CampaignDto | undefined, brandId: string): Values {
  return {
    brandId: campaign?.brandId ?? brandId,
    name: campaign?.name ?? '',
    stage: campaign?.stage ?? '',
    type: campaign?.type ?? '',
    status: campaign?.status ?? 'planned',
    paused: campaign?.paused ?? false,
    startDate: campaign?.startDate ?? '',
    endDate: campaign?.endDate ?? '',
    pacing: campaign?.pacing ?? 'even',
    goal: campaign?.goal ?? '',
    audience: campaign?.audience ?? '',
    callToAction: campaign?.callToAction ?? '',
    watchFor: campaign?.watchFor ?? '',
  };
}

/** What a new campaign starts with, when it comes from a suggestion. The brand cannot be changed. */
export interface CampaignPrefill {
  readonly brandId: string;
  readonly brandName: string;
  readonly name: string;
  readonly goal: string;
  readonly audience: string;
  readonly callToAction: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

interface Props {
  /** The campaign being edited. Undefined makes a new one. */
  readonly campaign: CampaignDto | undefined;
  /** Starts a new campaign from these values, with the brand fixed. Ignored when editing. */
  readonly prefill?: CampaignPrefill;
  readonly brands: readonly BrandDto[];
  /** The workspace time zone, named in the hint under the dates. */
  readonly timeZone: string;
  readonly submitLabel: string;
  readonly label: string;
  readonly send: (body: CreateCampaignRequest) => Promise<void>;
}

/** The fields of a campaign, for making one and for changing one. The brand cannot change. */
export function CampaignForm({
  campaign,
  prefill,
  brands,
  timeZone,
  submitLabel,
  label,
  send,
}: Props) {
  const [values, setValues] = useState<Values>(() => ({
    // A brand is chosen for the person only when the venture has exactly one.
    ...valuesOf(campaign, brands.length === 1 ? (brands[0]?.id ?? '') : ''),
    ...(campaign === undefined && prefill !== undefined
      ? {
          brandId: prefill.brandId,
          name: prefill.name,
          goal: prefill.goal,
          audience: prefill.audience,
          callToAction: prefill.callToAction,
          startDate: prefill.startDate ?? '',
          endDate: prefill.endDate ?? '',
        }
      : {}),
  }));
  const [saved, setSaved] = useState(false);
  const form = useFormState(KNOWN);
  const formRef = useFocusFirstError(form.errors);

  function set<K extends keyof Values>(key: K, value: Values[K]) {
    setSaved(false);
    setValues((current) => ({ ...current, [key]: value }));
  }

  /** A campaign that already has dates takes only a pause or a resume as a status. */
  const hasDates =
    campaign !== undefined && campaign.startDate !== null && campaign.endDate !== null;
  const datesEntered = values.startDate !== '' && values.endDate !== '';

  /**
   * The status to send. For a dated campaign: only when the Paused box changed. For one that is
   * getting its dates now: only a pause chosen before the dates were entered, since the dates
   * decide the rest. Never `planned` or `finished`, which the dates decide.
   */
  function statusToSend(): CampaignStatus | undefined {
    if (hasDates) {
      if (values.paused === campaign?.paused) return undefined;
      return values.paused ? 'paused' : 'active';
    }
    return values.status === 'paused' ? 'paused' : undefined;
  }

  function validate(): { data: CreateCampaignRequest } | { errors: FieldErrors } {
    const parsed = createCampaignRequestSchema.safeParse({
      brandId: values.brandId,
      name: values.name,
      stage: values.stage === '' ? null : values.stage,
      type: values.type,
      startDate: values.startDate,
      endDate: values.endDate,
      pacing: values.pacing,
      goal: values.goal,
      audience: values.audience,
      callToAction: values.callToAction,
      watchFor: values.watchFor,
    });
    if (parsed.success) {
      const status = statusToSend();
      return { data: status === undefined ? parsed.data : { ...parsed.data, status } };
    }
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? '');
      if (errors[key] !== undefined) continue;
      errors[key] =
        key === 'name'
          ? 'Enter a name for the campaign.'
          : key === 'brandId'
            ? 'Choose a brand.'
            : issue.message;
    }
    return { errors };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await form.submit({
      validate,
      send,
      conflict: { field: 'name', message: 'This brand already has a campaign with that name.' },
    });
    if (ok) {
      setSaved(true);
      if (campaign === undefined && prefill === undefined) {
        setValues(valuesOf(undefined, values.brandId));
      }
    }
  }

  return (
    <form
      noValidate
      ref={formRef}
      aria-label={label}
      className="campaign-fields"
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      <FormError errors={form.errors} />
      {campaign === undefined && prefill === undefined ? (
        <SelectField
          label="Brand"
          value={values.brandId}
          onChange={(value) => set('brandId', value)}
          options={brands.map((brand) => ({ value: brand.id, label: brand.name }))}
          {...(brands.length === 1 ? {} : { placeholder: 'Choose a brand' })}
          error={form.errors['brandId']}
        />
      ) : (
        <p>Brand: {campaign?.brandName ?? prefill?.brandName}</p>
      )}
      <TextField
        label="Name"
        hint="Each brand can use a name once, whatever the capitals."
        value={values.name}
        onChange={(value) => set('name', value)}
        error={form.errors['name']}
      />
      <SelectField
        label="Stage"
        value={values.stage}
        onChange={(value) => {
          if (value === '' || isStage(value)) set('stage', value);
        }}
        options={[
          { value: '', label: 'Not set' },
          ...CAMPAIGN_STAGES.map((stage) => ({
            value: stage,
            label: CAMPAIGN_STAGE_LABELS[stage],
          })),
        ]}
        error={form.errors['stage']}
      />
      <TextField
        label="Type (optional)"
        hint="For example Always-on or Direct ask."
        value={values.type}
        onChange={(value) => set('type', value)}
        error={form.errors['type']}
      />
      <TextField
        label="Start date"
        hint={`The campaign runs from the start date to the end date, including both days, in ${timeZone} time.`}
        type="date"
        value={values.startDate}
        onChange={(value) => set('startDate', value)}
        error={form.errors['startDate']}
      />
      <TextField
        label="End date"
        type="date"
        value={values.endDate}
        onChange={(value) => set('endDate', value)}
        error={form.errors['endDate']}
      />
      <SelectField
        label="Pacing"
        hint={CAMPAIGN_PACING_DESCRIPTIONS[values.pacing]}
        value={values.pacing}
        onChange={(value) => {
          if (isPacing(value)) set('pacing', value);
        }}
        options={CAMPAIGN_PACINGS.map((pacing) => ({
          value: pacing,
          label: CAMPAIGN_PACING_LABELS[pacing],
        }))}
        error={form.errors['pacing']}
      />
      {hasDates ? (
        <PausedField
          checked={values.paused}
          onChange={(value) => set('paused', value)}
          error={form.errors['status']}
        />
      ) : (
        !datesEntered && (
          <SelectField
            label="Status"
            hint="Once you enter both dates, the status follows the dates. Only Paused is kept."
            value={values.status}
            onChange={(value) => {
              if (isStatus(value)) set('status', value);
            }}
            options={CAMPAIGN_STATUSES.map((status) => ({
              value: status,
              label: CAMPAIGN_STATUS_LABELS[status],
            }))}
            error={form.errors['status']}
          />
        )
      )}
      <TextAreaField
        label="Goal (optional)"
        value={values.goal}
        onChange={(value) => set('goal', value)}
        error={form.errors['goal']}
      />
      <TextAreaField
        label="Who it is for (optional)"
        value={values.audience}
        onChange={(value) => set('audience', value)}
        error={form.errors['audience']}
      />
      <TextField
        label="Main call to action (optional)"
        value={values.callToAction}
        onChange={(value) => set('callToAction', value)}
        error={form.errors['callToAction']}
      />
      <TextAreaField
        label="What to watch (optional)"
        value={values.watchFor}
        onChange={(value) => set('watchFor', value)}
        error={form.errors['watchFor']}
      />
      {saved && campaign !== undefined && <p role="status">Campaign saved.</p>}
      <button type="submit" className="secondary" disabled={form.pending}>
        {submitLabel}
      </button>
    </form>
  );
}

/** The pause note of a campaign that has dates. Its status otherwise follows the dates. */
function PausedField({
  checked,
  onChange,
  error,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly error: string | undefined;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label className="check" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={checked}
          aria-invalid={error !== undefined ? true : undefined}
          aria-describedby={error !== undefined ? `${hintId} ${errorId}` : hintId}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>Paused</span>
      </label>
      <p className="hint" id={hintId}>
        Pausing is a note for you. It does not stop any scheduled post. The status otherwise follows
        the dates: planned before the start date, active during, finished after the end date.
      </p>
      {error !== undefined && (
        <p className="field-error" id={errorId} role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
    </div>
  );
}
