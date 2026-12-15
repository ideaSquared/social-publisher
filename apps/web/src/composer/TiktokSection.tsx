import { useCallback, useEffect, useId } from 'react';
import {
  TIKTOK_BRANDED_CONTENT_POLICY_URL,
  TIKTOK_BRANDED_PRIVATE_MESSAGE,
  TIKTOK_COMMERCIAL_REQUIRED_MESSAGE,
  TIKTOK_MUSIC_USAGE_URL,
  TIKTOK_PRIVACY_LABELS,
  TIKTOK_PRIVATE_NOTICE,
  commercialLabel,
  consentParts,
  formatAccountName,
  tiktokDurationProblem,
} from '@sp/contracts';
import type {
  TiktokCreatorFacts,
  TiktokCreatorInfoDto,
  TiktokDraftSettings,
  TiktokPrivacyLevel,
  VideoAssetDto,
} from '@sp/contracts';
import { getTiktokCreatorInfo } from '../api/client.js';
import { SelectField } from '../components/fields.js';
import { useResource } from '../hooks.js';

interface Props {
  readonly accountId: string;
  readonly handle: string;
  readonly video: VideoAssetDto;
  readonly settings: TiktokDraftSettings;
  /** Said after the person tried to save with the settings incomplete. */
  readonly error: string | undefined;
  readonly onChange: (settings: TiktokDraftSettings) => void;
  /** Reports what TikTok said about the account, so the composer can check the post against it. */
  readonly onCreator: (accountId: string, creator: TiktokCreatorFacts | undefined) => void;
}

/**
 * The TikTok part of the composer, for one TikTok account the app posts to. It follows TikTok's
 * Direct Post guidelines (https://developers.tiktok.com/doc/content-sharing-guidelines): the
 * account's name from TikTok, read again each time this is shown; who can view the video, chosen
 * from TikTok's own options with nothing chosen to begin with; comments, Duet and Stitch, all off
 * to begin with and greyed out where the account has them off; the commercial content switch and
 * its two boxes; the consent line; a preview; and a note that processing takes a few minutes.
 * Nothing is sent to TikTok from here: the post is sent later, when it is due.
 */
export function TiktokSection({
  accountId,
  handle,
  video,
  settings,
  error,
  onChange,
  onCreator,
}: Props) {
  const id = useId();
  const { state } = useResource(
    useCallback((signal: AbortSignal) => getTiktokCreatorInfo(accountId, signal), [accountId]),
  );
  const creator: TiktokCreatorInfoDto | undefined =
    state.status === 'ready' ? state.data : undefined;

  useEffect(() => {
    onCreator(accountId, creator);
    // The parent keeps a map keyed by account: report again only when the answer changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, creator]);

  const name = formatAccountName('tiktok', handle);
  const heading = `TikTok settings for ${name}`;
  const parts = consentParts(settings.commercial);
  const label = commercialLabel(settings.commercial);
  const commercialNeedsChoice =
    settings.commercial.enabled &&
    !settings.commercial.yourBrand &&
    !settings.commercial.brandedContent;
  const brandedBlocked = settings.privacyLevel === 'SELF_ONLY';
  const longVideo =
    creator === undefined
      ? null
      : tiktokDurationProblem(video.durationMs, creator.maxVideoDurationSec);

  const set = (patch: Partial<TiktokDraftSettings>): void => onChange({ ...settings, ...patch });
  const setCommercial = (patch: Partial<TiktokDraftSettings['commercial']>): void =>
    set({ commercial: { ...settings.commercial, ...patch } });

  return (
    <fieldset className="override tiktok-section" data-field-key={`tiktok:${accountId}`}>
      <legend>{heading}</legend>
      {state.status === 'loading' && <p role="status">Asking TikTok about {name}.</p>}
      {state.status === 'error' && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message} The post cannot be scheduled to {name} until TikTok answers.
        </p>
      )}
      {creator !== undefined && (
        <>
          <p>
            Posting as <strong>{creator.nickname === '' ? name : creator.nickname}</strong>
            {creator.username !== '' && ` (@${creator.username})`}.
          </p>
          {creator.privateOnly && (
            <p className="notice" role="note">
              Sandbox: posts are private. {TIKTOK_PRIVATE_NOTICE}
            </p>
          )}
          {longVideo !== null && (
            <p className="field-error" role="alert">
              <span className="error-prefix">Error: </span>
              {longVideo}
            </p>
          )}
          <p className="hint">
            The caption above is sent as the TikTok title. You can change it, hashtags included.
          </p>

          <SelectField
            label="Who can view this video"
            placeholder="Choose who can view this video"
            value={settings.privacyLevel ?? ''}
            onChange={(value) => set({ privacyLevel: value as TiktokPrivacyLevel })}
            options={creator.privacyOptions.map((level) => ({
              value: level,
              label:
                level === 'SELF_ONLY' &&
                settings.commercial.enabled &&
                settings.commercial.brandedContent
                  ? `${TIKTOK_PRIVACY_LABELS[level]} (not available: ${TIKTOK_BRANDED_PRIVATE_MESSAGE})`
                  : TIKTOK_PRIVACY_LABELS[level],
            }))}
            hint="TikTok offers these choices for this account. Nothing is chosen for you."
          />

          <fieldset className="tiktok-interactions">
            <legend>Allow other people to</legend>
            {(
              [
                [
                  'allowComment',
                  'Comment',
                  creator.commentDisabled,
                  'Comments are switched off on this TikTok account.',
                ],
                [
                  'allowDuet',
                  'Duet',
                  creator.duetDisabled,
                  'Duet is switched off on this TikTok account.',
                ],
                [
                  'allowStitch',
                  'Stitch',
                  creator.stitchDisabled,
                  'Stitch is switched off on this TikTok account.',
                ],
              ] as const
            ).map(([key, text, disabled, why]) => (
              <div key={key}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!disabled && settings[key]}
                    disabled={disabled}
                    aria-describedby={disabled ? `${id}-${key}` : undefined}
                    onChange={(event) => set({ [key]: event.target.checked })}
                  />
                  <span>{text}</span>
                </label>
                {disabled && (
                  <p className="hint" id={`${id}-${key}`}>
                    {why}
                  </p>
                )}
              </div>
            ))}
          </fieldset>

          <div className="field">
            <label className="check">
              <input
                type="checkbox"
                checked={settings.commercial.enabled}
                onChange={(event) =>
                  setCommercial(
                    event.target.checked
                      ? { enabled: true }
                      : { enabled: false, yourBrand: false, brandedContent: false },
                  )
                }
              />
              <span>Disclose commercial content</span>
            </label>
            <p className="hint">
              Switch this on if the video promotes yourself, a brand, a product or a service.
            </p>
            {settings.commercial.enabled && (
              <div className="tiktok-commercial">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.commercial.yourBrand}
                    onChange={(event) => setCommercial({ yourBrand: event.target.checked })}
                  />
                  <span>Your brand</span>
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.commercial.brandedContent && !brandedBlocked}
                    disabled={brandedBlocked}
                    aria-describedby={brandedBlocked ? `${id}-branded` : undefined}
                    onChange={(event) => setCommercial({ brandedContent: event.target.checked })}
                  />
                  <span>Branded content</span>
                </label>
                {brandedBlocked && (
                  <p className="hint" id={`${id}-branded`}>
                    {TIKTOK_BRANDED_PRIVATE_MESSAGE} Choose a visibility other than Only me to use
                    Branded content.
                  </p>
                )}
                {commercialNeedsChoice && (
                  <p className="field-error" role="alert">
                    <span className="error-prefix">Error: </span>
                    {TIKTOK_COMMERCIAL_REQUIRED_MESSAGE}
                  </p>
                )}
                {label !== null && (
                  <p className="hint">Your video will be labelled &ldquo;{label}&rdquo;.</p>
                )}
              </div>
            )}
          </div>

          <div className="tiktok-preview">
            <p>
              <strong>Preview</strong>
            </p>
            {/* The stored video exactly as it will be sent: the app adds no watermark or logo. */}
            <video
              controls
              preload="metadata"
              src={video.url}
              poster={video.cover?.url}
              width={240}
            >
              <track kind="captions" />
            </video>
          </div>

          <div className="field">
            <label className="check">
              <input
                type="checkbox"
                checked={settings.consentGiven}
                onChange={(event) => set({ consentGiven: event.target.checked })}
              />
              <span>
                By posting, you agree to TikTok&rsquo;s{' '}
                {parts.brandedContentPolicy && (
                  <>
                    <a
                      href={TIKTOK_BRANDED_CONTENT_POLICY_URL}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      Branded Content Policy
                    </a>{' '}
                    and{' '}
                  </>
                )}
                <a href={TIKTOK_MUSIC_USAGE_URL} target="_blank" rel="noreferrer noopener">
                  Music Usage Confirmation
                </a>
                {parts.fullStop ? '.' : ''}
              </span>
            </label>
            <p className="hint">
              Nothing is sent to TikTok until the post is due. After it is sent, TikTok may take a
              few minutes to process the video before it appears on the profile.
            </p>
          </div>
        </>
      )}
      {error !== undefined && (
        <div className="field-error" role="alert">
          <p>
            <span className="error-prefix">Error: </span>
            {error}
          </p>
        </div>
      )}
    </fieldset>
  );
}
