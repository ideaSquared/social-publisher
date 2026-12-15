import {
  APPROVAL_STATE_LABELS,
  byHandFormatNotice,
  POST_FORMATS,
  POST_FORMAT_LABELS,
  WEEKDAY_NAMES,
  formatIsByHand,
} from '@sp/contracts';
import type { CampaignDto, PostDto } from '@sp/contracts';
import { formatInZone } from '../format.js';
import { EMPTY_DETAILS } from '../postDetails.js';
import type { PostDetailsState } from '../postDetails.js';
import type { FieldErrors } from '../forms.js';
import { SelectField, TextAreaField, TextField } from './fields.js';

/** The keys the section can show an error against. */
export const DETAILS_ERROR_KEYS = [
  'campaignId',
  'postCode',
  'pillar',
  'format',
  'checkNotes',
  'link',
  'plannedWeek',
  'plannedWeekday',
  'plannedDate',
] as const;

interface Props {
  readonly details: PostDetailsState;
  readonly onChange: (patch: Partial<PostDetailsState>) => void;
  /** The campaigns of the post's brand. */
  readonly campaigns: readonly CampaignDto[];
  readonly errors: FieldErrors;
  /** The saved post, for who approved it and when. Undefined for a new post. */
  readonly post: PostDto | undefined;
  readonly timeZone: string;
  /** How many images the post has, which decides whether a carousel has anything to send. */
  readonly imageCount: number;
  /** True when the post holds a video. */
  readonly hasVideo: boolean;
}

/** What the saved post says about its approval, in a sentence. */
function approvalSentence(post: PostDto, timeZone: string): string | null {
  const when =
    post.approvalDecidedAt === null ? '' : ` on ${formatInZone(post.approvalDecidedAt, timeZone)}`;
  const who = post.approvalDecidedByName === null ? '' : ` by ${post.approvalDecidedByName}`;
  if (post.approvalState === 'approved') return `Approved${who}${when}.`;
  if (post.approvalState === 'rejected') {
    return `Rejected${who}${when}.${post.approvalNote === null ? '' : ` Reason: ${post.approvalNote}`}`;
  }
  return null;
}

const WEEK_OPTIONS = WEEKDAY_NAMES.map((name, index) => ({
  value: String(index + 1),
  label: name,
}));

/** The compact Details section of the composer: the fields that come from the planning sheet. */
export function PostDetailsSection({
  details,
  onChange,
  campaigns,
  errors,
  post,
  timeZone,
  imageCount,
  hasVideo,
}: Props) {
  const hasContent =
    JSON.stringify({ ...details, hold: false, trend: false, trendSound: '', trendUseBy: '' }) !==
      JSON.stringify(EMPTY_DETAILS) || DETAILS_ERROR_KEYS.some((key) => errors[key] !== undefined);
  const chosenFormat = details.format === '' ? null : details.format;
  // A stored video is sent as a reel where the platform allows it, whatever format was chosen.
  const byHand = !hasVideo && chosenFormat !== null && formatIsByHand(chosenFormat, imageCount);
  const approvalText = post === undefined ? null : approvalSentence(post, timeZone);

  return (
    <details className="post-details" open={hasContent}>
      <summary>Details</summary>
      <div className="post-details-body">
        {(campaigns.length > 0 || details.campaignId !== '') && (
          <SelectField
            label="Campaign (optional)"
            fieldKey="campaignId"
            value={details.campaignId}
            onChange={(campaignId) => onChange({ campaignId })}
            options={[
              { value: '', label: 'No campaign' },
              ...campaigns.map((campaign) => ({ value: campaign.id, label: campaign.name })),
              // The post's own campaign stays selectable while the list is still loading.
              ...(details.campaignId !== '' &&
              !campaigns.some((campaign) => campaign.id === details.campaignId)
                ? [
                    {
                      value: details.campaignId,
                      label: post?.campaignName ?? 'This post’s campaign',
                    },
                  ]
                : []),
            ]}
            error={errors['campaignId']}
          />
        )}
        <TextField
          label="Post code (optional)"
          fieldKey="postCode"
          hint="The code from the planning sheet, such as ISQ-V00. Letters, numbers, hyphens and underscores. Each code can be used once."
          value={details.postCode}
          onChange={(postCode) => onChange({ postCode })}
          error={errors['postCode']}
        />
        <TextField
          label="Pillar (optional)"
          fieldKey="pillar"
          value={details.pillar}
          onChange={(pillar) => onChange({ pillar })}
          error={errors['pillar']}
        />
        <SelectField
          label="Format"
          fieldKey="format"
          value={details.format}
          onChange={(format) => onChange({ format: format as PostDetailsState['format'] })}
          options={[
            {
              value: '',
              label: 'Automatic: text, card with one image, carousel with several',
            },
            ...POST_FORMATS.map((format) => ({ value: format, label: POST_FORMAT_LABELS[format] })),
          ]}
          error={errors['format']}
        />
        {byHand && (
          <p className="notice" role="note">
            {byHandFormatNotice(chosenFormat)}
          </p>
        )}
        <SelectField
          label="Planned for"
          value={details.plan}
          onChange={(plan) => onChange({ plan: plan as PostDetailsState['plan'] })}
          options={[
            { value: 'none', label: 'Not planned' },
            { value: 'week', label: 'A week and weekday of the plan' },
            { value: 'date', label: 'A fixed date' },
          ]}
        />
        {details.plan === 'week' && (
          <div className="field-row">
            <TextField
              label="Week number"
              fieldKey="plannedWeek"
              value={details.week}
              onChange={(week) => onChange({ week })}
              error={errors['plannedWeek']}
            />
            <SelectField
              label="Weekday"
              fieldKey="plannedWeekday"
              value={details.weekday === '' ? '1' : details.weekday}
              onChange={(weekday) => onChange({ weekday })}
              options={WEEK_OPTIONS}
              error={errors['plannedWeekday']}
            />
          </div>
        )}
        {details.plan === 'date' && (
          <TextField
            label="Date"
            fieldKey="plannedDate"
            hint="Written as 2099-12-25."
            value={details.date}
            onChange={(date) => onChange({ date })}
            error={errors['plannedDate']}
          />
        )}
        <TextField
          label="Link (optional)"
          fieldKey="link"
          hint="An https address."
          value={details.link}
          onChange={(link) => onChange({ link })}
          error={errors['link']}
        />
        <TextAreaField
          label="Check before posting (optional)"
          fieldKey="checkNotes"
          hint="Shown on the approval page."
          rows={3}
          value={details.checkNotes}
          onChange={(checkNotes) => onChange({ checkNotes })}
          error={errors['checkNotes']}
        />
        {details.trend ? (
          <p className="meta">A trend post needs no approval and is never scheduled.</p>
        ) : (
          <div className="field">
            <label className="check">
              <input
                type="checkbox"
                checked={details.hold}
                onChange={(event) => onChange({ hold: event.target.checked })}
              />
              <span>Needs approval before it is scheduled</span>
            </label>
            <p className="hint">
              While this is ticked, nothing is scheduled or published. The times below are kept as
              plans, and an account with no time gets one from the schedule settings. Approve the
              post on the Needs approval page.
            </p>
            {post !== undefined && (
              <p className="meta">
                {APPROVAL_STATE_LABELS[post.approvalState]}. {approvalText ?? ''}
              </p>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
