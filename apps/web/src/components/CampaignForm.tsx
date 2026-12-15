import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  CAMPAIGN_STAGES,
  CAMPAIGN_STAGE_LABELS,
  CAMPAIGN_STATUSES,
  CAMPAIGN_STATUS_LABELS,
  createCampaignRequestSchema,
} from '@sp/contracts';
import type {
  BrandDto,
  CampaignDto,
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
  'goal',
  'audience',
  'callToAction',
  'watchFor',
];

const isStage = (value: string): value is CampaignStage =>
  (CAMPAIGN_STAGES as readonly string[]).includes(value);
const isStatus = (value: string): value is CampaignStatus =>
  (CAMPAIGN_STATUSES as readonly string[]).includes(value);

function valuesOf(campaign: CampaignDto | undefined, brandId: string): Values {
  return {
    brandId: campaign?.brandId ?? brandId,
    name: campaign?.name ?? '',
    stage: campaign?.stage ?? '',
    type: campaign?.type ?? '',
    status: campaign?.status ?? 'planned',
    goal: campaign?.goal ?? '',
    audience: campaign?.audience ?? '',
    callToAction: campaign?.callToAction ?? '',
    watchFor: campaign?.watchFor ?? '',
  };
}

interface Props {
  /** The campaign being edited. Undefined makes a new one. */
  readonly campaign: CampaignDto | undefined;
  readonly brands: readonly BrandDto[];
  readonly submitLabel: string;
  readonly label: string;
  readonly send: (body: CreateCampaignRequest) => Promise<void>;
}

/** The fields of a campaign, for making one and for changing one. The brand cannot change. */
export function CampaignForm({ campaign, brands, submitLabel, label, send }: Props) {
  const [values, setValues] = useState<Values>(() =>
    // A brand is chosen for the person only when the venture has exactly one.
    valuesOf(campaign, brands.length === 1 ? (brands[0]?.id ?? '') : ''),
  );
  const [saved, setSaved] = useState(false);
  const form = useFormState(KNOWN);
  const formRef = useFocusFirstError(form.errors);

  function set<K extends keyof Values>(key: K, value: Values[K]) {
    setSaved(false);
    setValues((current) => ({ ...current, [key]: value }));
  }

  function validate(): { data: CreateCampaignRequest } | { errors: FieldErrors } {
    const parsed = createCampaignRequestSchema.safeParse({
      brandId: values.brandId,
      name: values.name,
      stage: values.stage === '' ? null : values.stage,
      type: values.type,
      status: values.status,
      goal: values.goal,
      audience: values.audience,
      callToAction: values.callToAction,
      watchFor: values.watchFor,
    });
    if (parsed.success) return { data: parsed.data };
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
      if (campaign === undefined) setValues(valuesOf(undefined, values.brandId));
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
      {campaign === undefined ? (
        <SelectField
          label="Brand"
          value={values.brandId}
          onChange={(value) => set('brandId', value)}
          options={brands.map((brand) => ({ value: brand.id, label: brand.name }))}
          {...(brands.length === 1 ? {} : { placeholder: 'Choose a brand' })}
          error={form.errors['brandId']}
        />
      ) : (
        <p>Brand: {campaign.brandName}</p>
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
      <SelectField
        label="Status"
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
