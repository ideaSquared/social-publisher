import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Platform, VideoAssetDto } from '@sp/contracts';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { VideoUpload } from '../components/VideoUpload.js';
import { ImageList } from './ImageList.js';
import type { ImageSlot } from './useImageSlots.js';

export type MediaKind = 'images' | 'video';

interface ImageListProps {
  readonly slots: readonly ImageSlot[];
  readonly notice: string | undefined;
  readonly fieldError: string | undefined;
  readonly addInput: RefObject<HTMLInputElement | null>;
  readonly onAdd: (files: readonly File[]) => void;
  readonly onReplace: (key: string, file: File) => void;
  readonly onRemove: (key: string) => void;
  readonly onMove: (key: string, delta: number) => void;
  readonly onRetry: (key: string) => void;
  readonly automaticNames: readonly string[];
  readonly byHandNames: readonly string[];
  readonly shapeNotes: readonly string[];
}

/** How the app sends a video to each platform it can send one to. */
const HOW: Partial<Record<Platform, string>> = {
  instagram: ' as a reel',
  facebook: ' as a Page reel',
  discord: ' (attached when it is under 20 MB, otherwise as a link in the message)',
  tiktok: ' as a TikTok video, with the TikTok settings below',
  youtube:
    ' as a YouTube video (a Short when it is vertical and short), with the YouTube settings below',
};

/** What the app does with the video for each account of the post. */
function VideoAccounts({
  automatic,
  byHand,
}: {
  readonly automatic: ReadonlyArray<{ readonly name: string; readonly platform: Platform }>;
  readonly byHand: readonly string[];
}) {
  if (automatic.length === 0 && byHand.length === 0) {
    return <p className="meta">Choose accounts to see which of them will post the video.</p>;
  }
  return (
    <ul className="video-accounts">
      {automatic.length > 0 && (
        <li>
          The app posts the video to{' '}
          {automatic.map((account) => `${account.name}${HOW[account.platform] ?? ''}`).join(', ')}.
        </li>
      )}
      {byHand.length > 0 && (
        <li>
          Posted by hand to {byHand.join(', ')}. When it is due it appears under Ready to post, with
          the video and its cover to download.
        </li>
      )}
    </ul>
  );
}

/**
 * The media of the post: images, or one video. The person chooses which, and changing the choice
 * when the other already holds something asks first, because it removes what is there. The
 * video choice mounts `VideoUpload`; the images choice is the list from before.
 */
export function MediaSection({
  kind,
  onKind,
  imageCount,
  hasVideo,
  workspaceId,
  initialVideo,
  onVideo,
  onVideoBusy,
  videoError,
  videoAutomatic,
  videoByHand,
  videoProblems,
  videoNotes,
  imageList,
}: {
  readonly kind: MediaKind;
  /** Called after any confirmation, with the new choice. The parent clears the other kind. */
  readonly onKind: (kind: MediaKind) => void;
  readonly imageCount: number;
  readonly hasVideo: boolean;
  readonly workspaceId: string;
  readonly initialVideo: VideoAssetDto | null;
  readonly onVideo: (video: VideoAssetDto | null) => void;
  readonly onVideoBusy: (busy: boolean) => void;
  readonly videoError: string | undefined;
  readonly videoAutomatic: ReadonlyArray<{ readonly name: string; readonly platform: Platform }>;
  readonly videoByHand: readonly string[];
  /** The platform rules each account's post breaks, with the fix. */
  readonly videoProblems: ReadonlyArray<{ readonly name: string; readonly problems: string[] }>;
  /** Advice that does not stop the post. */
  readonly videoNotes: readonly string[];
  readonly imageList: ImageListProps;
}) {
  const id = useId();
  const [asking, setAsking] = useState<MediaKind | undefined>(undefined);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const radios = useRef(new Map<MediaKind, HTMLInputElement>());
  const focusRadio = useRef<MediaKind | undefined>(undefined);
  useEffect(() => {
    // The safe choice, Cancel, takes focus when the question appears; the radio when it closes.
    if (asking !== undefined) cancelRef.current?.focus();
    else if (focusRadio.current !== undefined) {
      radios.current.get(focusRadio.current)?.focus();
      focusRadio.current = undefined;
    }
  }, [asking]);
  const choose = (next: MediaKind) => {
    if (next === kind) return;
    // Switching removes what the other kind holds, so it is asked first when there is something.
    const holds = next === 'video' ? imageCount > 0 : hasVideo;
    if (holds) {
      setAsking(next);
      return;
    }
    onKind(next);
  };

  return (
    <fieldset className="field media-section">
      <legend>Images or video</legend>
      <div className="media-kind" role="radiogroup" aria-label="What the post holds">
        {(['images', 'video'] as const).map((option) => (
          <label key={option} className="check">
            <input
              type="radio"
              name={`${id}-kind`}
              value={option}
              checked={kind === option}
              ref={(element) => {
                if (element === null) radios.current.delete(option);
                else radios.current.set(option, element);
              }}
              onChange={() => choose(option)}
            />
            <span>{option === 'images' ? 'Images' : 'Video'}</span>
          </label>
        ))}
      </div>
      {asking !== undefined && (
        <div className="media-switch-confirm">
          <ConfirmAction
            groupLabel={`Confirm changing to ${asking}`}
            question={
              asking === 'video'
                ? `Changing to a video removes the ${imageCount === 1 ? 'image' : `${imageCount} images`} from this post. Remove ${imageCount === 1 ? 'it' : 'them'}?`
                : 'Changing to images removes the video from this post. Remove it?'
            }
            confirmLabel={asking === 'video' ? 'Remove the images' : 'Remove the video'}
            cancelRef={cancelRef}
            onConfirm={() => {
              const next = asking;
              focusRadio.current = next;
              setAsking(undefined);
              onKind(next);
            }}
            onCancel={() => {
              focusRadio.current = kind;
              setAsking(undefined);
            }}
          />
        </div>
      )}
      {kind === 'images' ? (
        <ImageList {...imageList} />
      ) : (
        <div data-field-key="videoAssetId" tabIndex={-1}>
          <VideoUpload
            workspaceId={workspaceId}
            initial={initialVideo}
            onChange={onVideo}
            onBusyChange={onVideoBusy}
          />
          {videoError !== undefined && (
            <p className="field-error" role="alert">
              <span className="error-prefix">Error: </span>
              {videoError}
            </p>
          )}
          {hasVideo && <VideoAccounts automatic={videoAutomatic} byHand={videoByHand} />}
          {videoProblems.length > 0 && (
            <div className="notice" role="note">
              <p>
                <strong>These accounts cannot be scheduled with this video:</strong>
              </p>
              <ul>
                {videoProblems.map((entry) => (
                  <li key={entry.name}>
                    {entry.name}
                    <ul>
                      {entry.problems.map((problem) => (
                        <li key={problem}>{problem}</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {videoNotes.length > 0 && (
            <ul className="video-accounts" aria-label="Notes on this video">
              {videoNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </fieldset>
  );
}
