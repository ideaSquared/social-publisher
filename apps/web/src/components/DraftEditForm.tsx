import { useCallback, useId, useState } from 'react';
import type { FormEvent } from 'react';
import {
  DRAFT_FORMATS,
  DRAFT_SOURCES_MAX,
  PLATFORMS,
  PLATFORM_RULES,
  POST_FORMAT_LABELS,
  WEEKDAY_NAMES,
  updateDraftRequestSchema,
  validateDraftContent,
} from '@sp/contracts';
import type {
  BrandDto,
  CampaignDto,
  DraftContentProblem,
  DraftDto,
  Platform,
  PostFormat,
  UpdateDraftRequest,
  UpdateDraftResponse,
} from '@sp/contracts';
import { listBrands, listCampaigns, updateDraft } from '../api/client.js';
import { useResource } from '../hooks.js';
import { FORM_KEY, useFormState, validateWith } from '../forms.js';
import type { FieldErrors } from '../forms.js';
import { FormError, SelectField, TextAreaField, TextField, useFocusFirstError } from './fields.js';

interface SourceRow {
  readonly claim: string;
  readonly source: string;
}

interface Values {
  readonly brandId: string;
  readonly title: string;
  readonly format: PostFormat;
  readonly platform: Platform;
  readonly alsoPostTo: readonly Platform[];
  readonly campaign: string;
  readonly pillar: string;
  readonly plannedWeek: string;
  readonly plannedWeekday: string;
  readonly plannedDate: string;
  readonly content: string;
  readonly checkNotes: string;
  readonly link: string;
  readonly music: string;
  readonly sources: readonly SourceRow[];
  readonly trend: boolean;
  readonly trendSound: string;
  readonly trendUseBy: string;
}

const KNOWN = [
  'brandId',
  'title',
  'format',
  'platform',
  'alsoPostTo',
  'campaign',
  'pillar',
  'plannedWeek',
  'plannedWeekday',
  'plannedDate',
  'content',
  'checkNotes',
  'link',
  'music',
  'sources',
  'kind',
  'trendSound',
  'trendUseBy',
];

const LABELS: Readonly<Record<string, string>> = {
  brandId: 'Brand',
  title: 'Title',
  format: 'Format',
  platform: 'Main platform',
  alsoPostTo: 'Also post to',
  campaign: 'Campaign',
  pillar: 'Pillar',
  plannedWeek: 'Planned week',
  plannedWeekday: 'Planned weekday',
  plannedDate: 'Planned date',
  content: 'Content script',
  checkNotes: 'Check notes',
  link: 'Link',
  music: 'Music',
  sources: 'Sources',
  kind: 'Trend',
  trendSound: 'Sound to use',
  trendUseBy: 'Use by',
};

const isFormat = (value: string): value is PostFormat =>
  (DRAFT_FORMATS as readonly string[]).includes(value);
const isPlatform = (value: string): value is Platform =>
  (PLATFORMS as readonly string[]).includes(value);

function valuesOf(draft: DraftDto, campaigns: readonly CampaignDto[]): Values {
  const campaignName =
    draft.campaignName !== null && campaigns.some((c) => c.name === draft.campaignName)
      ? draft.campaignName
      : '';
  return {
    brandId: draft.brandId,
    title: draft.title,
    format: draft.format,
    platform: draft.platform,
    alsoPostTo: draft.alsoPostTo,
    campaign: campaignName,
    pillar: draft.pillar,
    plannedWeek: draft.plannedWeek === null ? '' : String(draft.plannedWeek),
    plannedWeekday: draft.plannedWeekday === null ? '' : String(draft.plannedWeekday),
    plannedDate: draft.plannedDate ?? '',
    content: draft.content,
    checkNotes: draft.checkNotes,
    link: draft.link ?? '',
    music: draft.music,
    sources: draft.sources.map((row) => ({ claim: row.claim, source: row.source })),
    trend: draft.kind === 'trend',
    trendSound: draft.trendSound ?? '',
    trendUseBy: draft.trendUseBy ?? '',
  };
}

function platformsOf(values: Values): Platform[] {
  return [values.platform, ...values.alsoPostTo.filter((platform) => platform !== values.platform)];
}

/** The number in a field, or undefined when it is empty, or NaN when it is not a whole number. */
function readNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

interface Props {
  readonly draft: DraftDto;
  readonly onSaved: (response: UpdateDraftResponse) => void;
  readonly onCancel: () => void;
}

/** Loads the draft's brands and campaigns, then shows the form. */
export function DraftEditForm(props: Props) {
  const { draft } = props;
  const { state } = useResource(
    useCallback(
      async (signal: AbortSignal) => {
        const [brands, campaigns] = await Promise.all([
          listBrands(draft.workspaceId, signal),
          listCampaigns(draft.workspaceId, signal),
        ]);
        return { brands, campaigns };
      },
      [draft.workspaceId],
    ),
  );
  if (state.status === 'loading') return <p role="status">Loading brands and campaigns.</p>;
  if (state.status === 'error') {
    return (
      <>
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </>
    );
  }
  return <Form {...props} brands={state.data.brands} campaigns={state.data.campaigns} />;
}

function Form({
  draft,
  brands,
  campaigns,
  onSaved,
  onCancel,
}: Props & { readonly brands: readonly BrandDto[]; readonly campaigns: readonly CampaignDto[] }) {
  const [values, setValues] = useState<Values>(() => valuesOf(draft, campaigns));
  const [problems, setProblems] = useState<readonly DraftContentProblem[]>([]);
  const form = useFormState(KNOWN);
  const formRef = useFocusFirstError(form.errors);
  const problemsId = useId();
  const trendHintId = useId();
  const set = <K extends keyof Values>(key: K, value: Values[K]): void =>
    setValues((current) => ({ ...current, [key]: value }));

  const brandCampaigns = campaigns.filter((campaign) => campaign.brandId === values.brandId);
  const requeues = draft.state !== 'queued' && draft.state !== 'rejected';

  function validate(): { data: UpdateDraftRequest } | { errors: FieldErrors } {
    const week = readNumber(values.plannedWeek);
    const weekday = readNumber(values.plannedWeekday);
    const raw = {
      brandId: values.brandId,
      title: values.title,
      format: values.format,
      platform: values.platform,
      alsoPostTo: values.alsoPostTo.filter((platform) => platform !== values.platform),
      campaign: values.campaign === '' ? null : values.campaign,
      pillar: values.pillar,
      content: values.content,
      checkNotes: values.checkNotes,
      link: values.link,
      plannedWeek: week,
      plannedWeekday: weekday,
      plannedDate: values.plannedDate === '' ? null : values.plannedDate,
      music: values.music,
      sources: values.sources,
      // The sound and the date belong to a trend: a normal draft keeps neither.
      kind: values.trend ? 'trend' : 'standard',
      trendSound: values.trend ? values.trendSound : null,
      trendUseBy: values.trend && values.trendUseBy !== '' ? values.trendUseBy : null,
    };
    const checked = validateWith(updateDraftRequestSchema, raw, LABELS);
    const errors: Record<string, string> = 'errors' in checked ? { ...checked.errors } : {};
    if (Number.isNaN(week)) errors['plannedWeek'] = 'Planned week must be a whole number.';
    if (Number.isNaN(weekday)) errors['plannedWeekday'] = 'Planned weekday is not valid.';
    // Same check as the server's, so the person sees every problem before anything is sent.
    const found = validateDraftContent({
      format: values.format,
      content: values.content,
      platforms: platformsOf(values),
    });
    setProblems(found);
    if (found.length > 0) {
      errors['content'] =
        found.length === 1
          ? 'The content script has 1 problem.'
          : `The content script has ${found.length} problems.`;
    }
    const hasDate = values.plannedDate !== '';
    if ((week === null) !== (weekday === null) && errors['plannedWeek'] === undefined) {
      errors[week === null ? 'plannedWeek' : 'plannedWeekday'] =
        'Give both the week and the weekday, or neither.';
    }
    if (hasDate && (week !== null || weekday !== null)) {
      errors['plannedDate'] = 'Use a week and weekday, or a date, not both.';
    }
    if (Object.keys(errors).length > 0 || 'errors' in checked) {
      return { errors: 'errors' in checked ? { ...checked.errors, ...errors } : errors };
    }
    return { data: checked.data };
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    await form.submit({
      validate,
      send: async (data) => onSaved(await updateDraft(draft.id, data)),
      onError: (error) => {
        if (error.fields.length === 0) return undefined;
        const errors: Record<string, string> = {};
        const contentProblems: DraftContentProblem[] = [];
        for (const field of error.fields) {
          if (field.path === 'content') {
            contentProblems.push({ rule: 'empty', message: field.message });
            continue;
          }
          const key = KNOWN.includes(field.path) ? field.path : FORM_KEY;
          errors[key] =
            errors[key] === undefined ? field.message : `${errors[key]} ${field.message}`;
        }
        if (contentProblems.length > 0) {
          setProblems(contentProblems);
          errors['content'] = 'The server did not accept the content script.';
        }
        if (Object.keys(errors).length === 0) return undefined;
        return errors;
      },
    });
  }

  const changeSource = (index: number, patch: Partial<SourceRow>): void =>
    set(
      'sources',
      values.sources.map((row, at) => (at === index ? { ...row, ...patch } : row)),
    );

  return (
    <form
      noValidate
      ref={formRef}
      aria-label={`Edit ${draft.title}`}
      className="draft-form"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {requeues && (
        <p className="meta">
          Saving a change puts this draft back in the queue to be built again.
          {draft.state === 'built' &&
            ' The post that was built from it is kept until it is rebuilt.'}
        </p>
      )}
      <FormError errors={form.errors} />
      <SelectField
        label="Brand"
        value={values.brandId}
        onChange={(value) => {
          setValues((current) => ({ ...current, brandId: value, campaign: '' }));
        }}
        options={brands.map((brand) => ({ value: brand.id, label: brand.name }))}
        error={form.errors['brandId']}
        fieldKey="brandId"
      />
      <TextField
        label="Title"
        value={values.title}
        onChange={(value) => set('title', value)}
        error={form.errors['title']}
        fieldKey="title"
      />
      <SelectField
        label="Format"
        value={values.format}
        onChange={(value) => {
          if (isFormat(value)) set('format', value);
        }}
        options={DRAFT_FORMATS.map((format) => ({
          value: format,
          label: POST_FORMAT_LABELS[format],
        }))}
        error={form.errors['format']}
        fieldKey="format"
      />
      <SelectField
        label="Main platform"
        value={values.platform}
        onChange={(value) => {
          if (isPlatform(value)) set('platform', value);
        }}
        options={PLATFORMS.map((platform) => ({
          value: platform,
          label: PLATFORM_RULES[platform].label,
        }))}
        error={form.errors['platform']}
        fieldKey="platform"
      />
      <fieldset className="draft-platforms">
        <legend>Also post to</legend>
        {PLATFORMS.filter((platform) => platform !== values.platform).map((platform) => (
          <label className="check" key={platform}>
            <input
              type="checkbox"
              checked={values.alsoPostTo.includes(platform)}
              onChange={(event) =>
                set(
                  'alsoPostTo',
                  event.target.checked
                    ? [...values.alsoPostTo, platform]
                    : values.alsoPostTo.filter((other) => other !== platform),
                )
              }
            />
            <span>{PLATFORM_RULES[platform].label}</span>
          </label>
        ))}
        {form.errors['alsoPostTo'] !== undefined && (
          <p className="field-error" role="alert">
            <span className="error-prefix">Error: </span>
            {form.errors['alsoPostTo']}
          </p>
        )}
      </fieldset>
      <SelectField
        label="Campaign"
        hint="Only campaigns that already exist for this brand. Make a new one on the Campaigns page."
        value={values.campaign}
        onChange={(value) => set('campaign', value)}
        options={[
          { value: '', label: 'No campaign' },
          ...brandCampaigns.map((campaign) => ({ value: campaign.name, label: campaign.name })),
        ]}
        error={form.errors['campaign']}
        fieldKey="campaign"
      />
      <TextField
        label="Pillar"
        value={values.pillar}
        onChange={(value) => set('pillar', value)}
        error={form.errors['pillar']}
        fieldKey="pillar"
      />
      <fieldset className="draft-trend">
        <legend>Trend</legend>
        <label className="check">
          <input
            type="checkbox"
            role="switch"
            checked={values.trend}
            aria-describedby={trendHintId}
            onChange={(event) => set('trend', event.target.checked)}
          />
          <span>Trend</span>
        </label>
        <p className="hint" id={trendHintId}>
          For a trend that needs the platform’s trending sound. The post built from it goes to
          Trends, with no approval and no schedule: someone adds the sound in the app and posts it
          by hand.
        </p>
        {values.trend && (
          <>
            <TextField
              label="Sound to use (optional)"
              hint="The name of the trending sound, or a link to it."
              value={values.trendSound}
              onChange={(value) => set('trendSound', value)}
              error={form.errors['trendSound']}
              fieldKey="trendSound"
            />
            <TextField
              label="Use by (optional)"
              hint="The last day the trend is worth posting."
              type="date"
              value={values.trendUseBy}
              onChange={(value) => set('trendUseBy', value)}
              error={form.errors['trendUseBy']}
              fieldKey="trendUseBy"
            />
          </>
        )}
      </fieldset>
      <fieldset className="draft-slot">
        <legend>Planned day</legend>
        <p className="hint">
          Give a week and a weekday, or a date. Not both. Leave all empty for none.
          {values.trend && ' A trend is never scheduled, so a planned day is kept but not used.'}
        </p>
        <TextField
          label="Planned week"
          type="number"
          value={values.plannedWeek}
          onChange={(value) => set('plannedWeek', value)}
          error={form.errors['plannedWeek']}
          fieldKey="plannedWeek"
        />
        <SelectField
          label="Planned weekday"
          value={values.plannedWeekday}
          onChange={(value) => set('plannedWeekday', value)}
          options={[
            { value: '', label: 'No weekday' },
            ...WEEKDAY_NAMES.map((name, index) => ({ value: String(index + 1), label: name })),
          ]}
          error={form.errors['plannedWeekday']}
          fieldKey="plannedWeekday"
        />
        <TextField
          label="Planned date"
          type="date"
          value={values.plannedDate}
          onChange={(value) => set('plannedDate', value)}
          error={form.errors['plannedDate']}
          fieldKey="plannedDate"
        />
      </fieldset>
      <TextAreaField
        label="Content script"
        rows={14}
        hint="Keep the headings such as Hook:, Beats:, Slides: and Caption:. They are checked against the format."
        value={values.content}
        onChange={(value) => set('content', value)}
        error={form.errors['content']}
        describedById={problemsId}
        fieldKey="content"
      />
      {problems.length > 0 && (
        <ul className="draft-problems" id={problemsId}>
          {problems.map((problem) => (
            <li key={problem.message}>{problem.message}</li>
          ))}
        </ul>
      )}
      <TextAreaField
        label="Check notes"
        rows={3}
        value={values.checkNotes}
        onChange={(value) => set('checkNotes', value)}
        error={form.errors['checkNotes']}
        fieldKey="checkNotes"
      />
      <TextField
        label="Link"
        hint="An https address, or empty."
        value={values.link}
        onChange={(value) => set('link', value)}
        error={form.errors['link']}
        fieldKey="link"
      />
      <TextField
        label="Music"
        value={values.music}
        onChange={(value) => set('music', value)}
        error={form.errors['music']}
        fieldKey="music"
      />
      <fieldset className="draft-sources-edit">
        <legend>Sources</legend>
        {values.sources.length === 0 && <p className="meta">No sources yet.</p>}
        {values.sources.map((row, index) => (
          <div className="draft-source-row" key={index}>
            <TextAreaField
              label={`Claim ${index + 1}`}
              rows={2}
              value={row.claim}
              onChange={(value) => changeSource(index, { claim: value })}
            />
            <TextAreaField
              label={`Source ${index + 1}`}
              rows={2}
              value={row.source}
              onChange={(value) => changeSource(index, { source: value })}
            />
            <button
              type="button"
              className="sm"
              onClick={() =>
                set(
                  'sources',
                  values.sources.filter((_, at) => at !== index),
                )
              }
            >
              {`Remove source ${index + 1}`}
            </button>
          </div>
        ))}
        {form.errors['sources'] !== undefined && (
          <p className="field-error" role="alert">
            <span className="error-prefix">Error: </span>
            {form.errors['sources']}
          </p>
        )}
        <button
          type="button"
          className="sm"
          disabled={values.sources.length >= DRAFT_SOURCES_MAX}
          onClick={() => set('sources', [...values.sources, { claim: '', source: '' }])}
        >
          Add a source
        </button>
      </fieldset>
      <div className="actions">
        <button type="submit" className="secondary" disabled={form.pending}>
          Save changes
        </button>
        <button type="button" disabled={form.pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
