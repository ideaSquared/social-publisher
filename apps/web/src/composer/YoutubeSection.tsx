import { useId } from 'react';
import {
  YOUTUBE_CATEGORIES,
  YOUTUBE_TITLE_MAX,
  YOUTUBE_VISIBILITIES,
  YOUTUBE_VISIBILITY_LABELS,
  formatAccountName,
  parseYoutubeTags,
  youtubeFormatNote,
  youtubeTagsProblem,
} from '@sp/contracts';
import type { VideoAssetDto, YoutubeDraftSettings, YoutubeVisibility } from '@sp/contracts';
import { SelectField, TextField } from '../components/fields.js';

interface Props {
  readonly accountId: string;
  readonly handle: string;
  readonly video: VideoAssetDto;
  readonly settings: YoutubeDraftSettings;
  /** What the title becomes when none is typed: the post's title or the first line of the caption. */
  readonly defaultTitle: string;
  /** Said after the person tried to save with the settings incomplete. */
  readonly error: string | undefined;
  readonly onChange: (settings: YoutubeDraftSettings) => void;
}

/**
 * The YouTube part of the composer, for one YouTube account the app uploads to. The caption above
 * is sent as the description. The title defaults to the post's title or the first line of the
 * caption. "Made for kids" has no default: YouTube's rules make the uploader answer it, so the
 * person does. Nothing is sent to YouTube from here: the video is uploaded when the post is due.
 */
export function YoutubeSection({
  accountId,
  handle,
  video,
  settings,
  defaultTitle,
  error,
  onChange,
}: Props) {
  const id = useId();
  const name = formatAccountName('youtube', handle);
  const set = (patch: Partial<YoutubeDraftSettings>): void => onChange({ ...settings, ...patch });
  const tags = parseYoutubeTags(settings.tagsText);
  const tagsProblem = youtubeTagsProblem(tags);
  const title = settings.title.trim() === '' ? defaultTitle : settings.title.trim();
  const titleProblem =
    title.length > YOUTUBE_TITLE_MAX
      ? `The title is ${title.length} characters. YouTube allows ${YOUTUBE_TITLE_MAX}.`
      : /[<>]/.test(title)
        ? 'The title cannot contain < or >.'
        : undefined;

  return (
    <fieldset className="override youtube-section" data-field-key={`youtube:${accountId}`}>
      <legend>YouTube settings for {name}</legend>
      <p className="hint">The caption above is sent as the YouTube description.</p>
      <p className="notice" role="note">
        {youtubeFormatNote(video)}
      </p>

      <TextField
        label="Title"
        value={settings.title}
        onChange={(value) => set({ title: value })}
        error={titleProblem}
        hint={
          settings.title.trim() === ''
            ? defaultTitle === ''
              ? `Type a title: the post has no title or caption to take one from. Up to ${YOUTUBE_TITLE_MAX} characters.`
              : `Left empty, the title is: ${defaultTitle}. Up to ${YOUTUBE_TITLE_MAX} characters.`
            : `${settings.title.trim().length} of ${YOUTUBE_TITLE_MAX} characters.`
        }
      />

      <SelectField
        label="Visibility"
        value={settings.visibility}
        onChange={(value) => set({ visibility: value as YoutubeVisibility })}
        options={YOUTUBE_VISIBILITIES.map((visibility) => ({
          value: visibility,
          label: YOUTUBE_VISIBILITY_LABELS[visibility],
        }))}
        hint="The app uploads the video at the time you schedule, with this visibility. After the upload it reads the visibility back from YouTube and shows what YouTube says."
      />

      <fieldset className="field" aria-describedby={`${id}-kids-hint`}>
        <legend>Is this video made for kids?</legend>
        <label className="check">
          <input
            type="radio"
            name={`${id}-kids`}
            checked={settings.madeForKids === false}
            onChange={() => set({ madeForKids: false })}
          />
          <span>No, it is not made for kids</span>
        </label>
        <label className="check">
          <input
            type="radio"
            name={`${id}-kids`}
            checked={settings.madeForKids === true}
            onChange={() => set({ madeForKids: true })}
          />
          <span>Yes, it is made for kids</span>
        </label>
        <p className="hint" id={`${id}-kids-hint`}>
          YouTube requires this to be answered for every video. Nothing is chosen for you.
        </p>
      </fieldset>

      <SelectField
        label="Category"
        value={settings.categoryId}
        onChange={(value) => set({ categoryId: value })}
        options={YOUTUBE_CATEGORIES.map((category) => ({
          value: category.id,
          label: category.label,
        }))}
      />

      <TextField
        label="Tags (optional)"
        value={settings.tagsText}
        onChange={(value) => set({ tagsText: value })}
        error={tagsProblem ?? undefined}
        hint="Separate tags with commas."
      />

      <div className="field">
        <label className="check">
          <input
            type="checkbox"
            checked={settings.notifySubscribers}
            disabled={settings.visibility !== 'public'}
            onChange={(event) => set({ notifySubscribers: event.target.checked })}
          />
          <span>Tell subscribers about this video</span>
        </label>
        {settings.visibility !== 'public' && (
          <p className="hint">Only a public video tells subscribers.</p>
        )}
      </div>

      <div className="youtube-preview">
        <p>
          <strong>Preview</strong>
        </p>
        <video controls preload="metadata" src={video.url} poster={video.cover?.url} width={240}>
          <track kind="captions" />
        </video>
        <p className="hint">
          Nothing is sent to YouTube until the post is due. YouTube may take a few minutes to
          process the video after it is uploaded.
        </p>
      </div>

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
