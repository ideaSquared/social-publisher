import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MediaAssetDto, VideoAssetDto } from '@sp/contracts';
import { ApiError, toApiError, uploadMedia } from '../api/client.js';
import { toJpeg } from '../media/toJpeg.js';
import { videoUploadApi } from '../media/videoApi.js';
import type { VideoUploadApi } from '../media/videoApi.js';
import { checkVideoFile, readVideoFileInfo } from '../media/videoFile.js';
import type { VideoFileInfo } from '../media/videoFile.js';
import {
  PartFailedError,
  fingerprintOf,
  isAbort,
  localUploadStore,
  uploadVideo,
} from '../media/videoUploader.js';
import type { UploadProgress, UploadStore } from '../media/videoUploader.js';
import './VideoUpload.css';

export const VIDEO_ACCEPT = 'video/mp4,video/quicktime,.mp4,.mov';

/** Megabytes with one decimal, as people read file sizes. */
export function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 83 seconds is "1:23". */
export function formatDuration(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'uploading' }
  | { readonly kind: 'paused' }
  | { readonly kind: 'failed'; readonly message: string; readonly canRetry: boolean }
  | { readonly kind: 'done' };

export interface VideoUploadProps {
  readonly workspaceId: string;
  /** A video already stored, such as the one a post has. */
  readonly initial?: VideoAssetDto | null;
  /** Called with the stored video, or null when it is removed. */
  readonly onChange?: (video: VideoAssetDto | null) => void;
  /**
   * Called with true while a file is being checked, sent or paused (so a form should not be saved
   * yet), and with false otherwise.
   */
  readonly onBusyChange?: (busy: boolean) => void;
  // The rest is for tests.
  readonly api?: VideoUploadApi;
  readonly store?: UploadStore;
  readonly readInfo?: (file: File) => Promise<VideoFileInfo | null>;
  readonly uploadCover?: (workspaceId: string, file: File) => Promise<MediaAssetDto>;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

async function defaultUploadCover(workspaceId: string, file: File): Promise<MediaAssetDto> {
  const jpeg = await toJpeg(file);
  return uploadMedia(workspaceId, jpeg.blob, file.name);
}

/**
 * Choose a video, send it in parts with progress, pause and carry on, and see it played back.
 * Mounted in the composer's media section (`composer/MediaSection.tsx`).
 *
 * An upload that is interrupted (a closed tab, a lost connection) is remembered in this browser.
 * Choosing the same file again sends only the parts the server does not have.
 */
export function VideoUpload({
  workspaceId,
  initial = null,
  onChange,
  onBusyChange,
  api = videoUploadApi,
  store: givenStore,
  readInfo = readVideoFileInfo,
  uploadCover = defaultUploadCover,
  wait,
}: VideoUploadProps) {
  const id = useId();
  const store = useMemo(() => givenStore ?? localUploadStore(), [givenStore]);
  const [phase, setPhase] = useState<Phase>(initial === null ? { kind: 'idle' } : { kind: 'done' });
  const [media, setMedia] = useState<VideoAssetDto | null>(initial);
  const [fileName, setFileName] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const [notes, setNotes] = useState<readonly string[]>([]);
  const [progress, setProgress] = useState<UploadProgress | undefined>();
  const [status, setStatus] = useState('');
  const [coverError, setCoverError] = useState<string | undefined>();
  const [coverBusy, setCoverBusy] = useState(false);
  const [earlier, setEarlier] = useState(() => store.list(workspaceId));
  const controller = useRef<AbortController | null>(null);
  const file = useRef<File | null>(null);
  const pausing = useRef(false);
  const mounted = useRef(true);
  const picker = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Leaving the page stops the upload but keeps what the server has, to be carried on.
      controller.current?.abort();
    };
  }, []);

  function finish(next: VideoAssetDto | null): void {
    setMedia(next);
    onChange?.(next);
  }

  async function send(chosen: File): Promise<void> {
    const abort = new AbortController();
    controller.current = abort;
    pausing.current = false;
    setPhase({ kind: 'uploading' });
    setProblem(undefined);
    try {
      const stored = await uploadVideo({
        file: chosen,
        workspaceId,
        api,
        store,
        signal: abort.signal,
        onProgress: (value) => {
          if (mounted.current) setProgress(value);
        },
        onNote: (note) => {
          if (mounted.current) setStatus(note);
        },
        ...(wait === undefined ? {} : { wait }),
      });
      if (!mounted.current) return;
      setProgress(undefined);
      setStatus('');
      setPhase({ kind: 'done' });
      finish(stored);
    } catch (error) {
      if (!mounted.current) return;
      if (isAbort(error)) {
        setPhase(pausing.current ? { kind: 'paused' } : { kind: 'idle' });
        return;
      }
      if (error instanceof PartFailedError) {
        setPhase({
          kind: 'failed',
          canRetry: true,
          message: `Part ${error.partNumber} could not be sent after several tries. ${error.cause?.kind === 'network' ? 'Check your connection. ' : ''}What has been sent is kept, and "Try again" carries on from here.`,
        });
        return;
      }
      const api = toApiError(error);
      setPhase({
        kind: 'failed',
        // A file the server refused will be refused again. Anything else may work next time.
        canRetry: !(api.status === 415 || api.status === 422 || api.status === 413),
        message: api.message,
      });
    }
  }

  async function choose(chosen: File): Promise<void> {
    setProblem(undefined);
    setNotes([]);
    setStatus('');
    setProgress(undefined);
    setPhase({ kind: 'checking' });
    const info = await readInfo(chosen);
    if (!mounted.current) return;
    const checked = checkVideoFile(chosen, info);
    if (checked.problem !== null) {
      setProblem(checked.problem);
      setPhase(media === null ? { kind: 'idle' } : { kind: 'done' });
      return;
    }
    setNotes(checked.notes);
    setFileName(chosen.name);
    file.current = chosen;
    setEarlier((list) => list.filter((entry) => entry.name !== chosen.name));
    await send(chosen);
  }

  function pause(): void {
    pausing.current = true;
    controller.current?.abort();
  }

  function resume(): void {
    if (file.current !== null) void send(file.current);
  }

  function cancel(): void {
    pausing.current = false;
    controller.current?.abort();
    const chosen = file.current;
    if (chosen !== null) {
      const fingerprint = fingerprintOf(workspaceId, chosen);
      const uploadId = store.get(fingerprint);
      store.remove(fingerprint);
      if (uploadId !== undefined) void api.cancel(workspaceId, uploadId).catch(() => undefined);
    }
    file.current = null;
    setProgress(undefined);
    setStatus('');
    setNotes([]);
    setPhase(media === null ? { kind: 'idle' } : { kind: 'done' });
  }

  async function chooseCover(image: File): Promise<void> {
    if (media === null) return;
    setCoverError(undefined);
    setCoverBusy(true);
    try {
      const cover = await uploadCover(workspaceId, image);
      finish(await api.setCover(workspaceId, media.id, cover.id));
    } catch (error) {
      setCoverError(
        error instanceof Error && !(error instanceof ApiError)
          ? error.message
          : toApiError(error).message,
      );
    } finally {
      if (mounted.current) setCoverBusy(false);
    }
  }

  async function removeCover(): Promise<void> {
    if (media === null) return;
    setCoverError(undefined);
    setCoverBusy(true);
    try {
      finish(await api.setCover(workspaceId, media.id, null));
    } catch (error) {
      setCoverError(toApiError(error).message);
    } finally {
      if (mounted.current) setCoverBusy(false);
    }
  }

  const busy = phase.kind === 'checking' || phase.kind === 'uploading';
  const unfinished = busy || phase.kind === 'paused' || coverBusy;
  useEffect(() => {
    onBusyChange?.(unfinished);
  }, [unfinished, onBusyChange]);
  const percent =
    progress === undefined ? 0 : Math.floor((progress.sentBytes / progress.totalBytes) * 100);

  return (
    <div className="field video-upload">
      <label htmlFor={`${id}-file`} className={media === null ? undefined : 'visually-hidden'}>
        Video
      </label>
      {media === null && phase.kind === 'idle' && (
        <p className="hint" id={`${id}-hint`}>
          Choose an MP4 video (H.264 is best), up to 500 MB. A tall 9:16 video of 3 to 90 seconds
          suits reels. QuickTime (.mov) files also work.
        </p>
      )}
      {earlier.length > 0 && phase.kind === 'idle' && (
        <p className="hint" role="status">
          An upload of {earlier.map((entry) => entry.name).join(', ')} was interrupted. Choose the
          same file again to carry on from where it stopped.
        </p>
      )}
      <input
        id={`${id}-file`}
        ref={picker}
        type="file"
        accept={VIDEO_ACCEPT}
        disabled={busy || phase.kind === 'paused'}
        className={media !== null || phase.kind !== 'idle' ? 'visually-hidden' : undefined}
        tabIndex={media !== null || phase.kind !== 'idle' ? -1 : undefined}
        aria-describedby={media === null ? `${id}-hint` : undefined}
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          event.target.value = '';
          if (chosen !== undefined) void choose(chosen);
        }}
      />

      {problem !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}

      {phase.kind === 'checking' && <p role="status">Checking the video.</p>}

      {(phase.kind === 'uploading' || phase.kind === 'paused') && (
        <div className="video-progress">
          <p className="video-progress-name">{fileName}</p>
          <progress
            max={progress?.totalBytes ?? 1}
            value={progress?.sentBytes ?? 0}
            aria-label={`Upload progress for ${fileName}`}
          />
          <p role="status">
            {phase.kind === 'paused' ? 'Paused at ' : 'Uploading: '}
            {percent}%
            {progress === undefined
              ? ''
              : ` (${formatMegabytes(progress.sentBytes)} of ${formatMegabytes(progress.totalBytes)}, part ${Math.min(progress.partsDone + 1, progress.totalParts)} of ${progress.totalParts}).`}
          </p>
          {phase.kind === 'uploading' && progress?.sentBytes === progress?.totalBytes && (
            <p role="status">Checking the video on the server.</p>
          )}
          <div className="video-actions">
            {phase.kind === 'uploading' ? (
              <button type="button" className="sm" onClick={pause}>
                Pause
              </button>
            ) : (
              <button type="button" className="sm" onClick={resume}>
                Resume
              </button>
            )}
            <button type="button" className="sm text" onClick={cancel}>
              Cancel upload
            </button>
          </div>
        </div>
      )}
      {status !== '' && (phase.kind === 'uploading' || phase.kind === 'paused') && (
        <p className="hint" role="status">
          {status}
        </p>
      )}

      {phase.kind === 'failed' && (
        <div className="video-failed">
          <p className="field-error" role="alert">
            <span className="error-prefix">Error: </span>
            {phase.message}
          </p>
          <div className="video-actions">
            {phase.canRetry && (
              <button type="button" className="sm" onClick={resume}>
                Try again
              </button>
            )}
            <button type="button" className="sm text" onClick={cancel}>
              {phase.canRetry ? 'Cancel upload' : 'Choose another file'}
            </button>
          </div>
        </div>
      )}

      {notes.length > 0 && (
        <ul className="video-notes" aria-label="Things to know about this video">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}

      {media !== null && phase.kind === 'done' && (
        <div className="video-stored">
          <video
            className="video-player"
            controls
            preload="metadata"
            playsInline
            src={media.url}
            {...(media.cover === null ? {} : { poster: media.cover.url })}
            aria-label={`Preview of ${media.filename}`}
          />
          <p className="video-meta">
            {media.filename}: {formatDuration(media.durationMs)}, {media.width} by {media.height},{' '}
            {formatMegabytes(media.fileSize)}
            {media.hasAudio ? '' : ', no sound'}
          </p>
          {media.warnings.length > 0 && (
            <ul className="video-notes" aria-label="Things to know about this video">
              {media.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
          <div className="video-cover">
            {media.cover === null ? (
              <p className="hint">No cover image. The first frame is used.</p>
            ) : (
              <img src={media.cover.url} alt="Cover of the video" className="video-cover-image" />
            )}
            <label className="button sm video-cover-button">
              {media.cover === null ? 'Choose a cover image' : 'Change cover image'}
              <input
                type="file"
                accept="image/*"
                className="visually-hidden"
                disabled={coverBusy}
                onChange={(event) => {
                  const chosen = event.target.files?.[0];
                  event.target.value = '';
                  if (chosen !== undefined) void chooseCover(chosen);
                }}
              />
            </label>
            {media.cover !== null && (
              <button
                type="button"
                className="sm text"
                disabled={coverBusy}
                onClick={() => void removeCover()}
              >
                Remove cover image
              </button>
            )}
            {coverBusy && <p role="status">Uploading the cover image.</p>}
            {coverError !== undefined && (
              <p className="field-error" role="alert">
                <span className="error-prefix">Error: </span>
                {coverError}
              </p>
            )}
          </div>
          <div className="video-actions">
            <button type="button" className="sm" onClick={() => picker.current?.click()}>
              Replace video
            </button>
            <button
              type="button"
              className="sm text"
              onClick={() => {
                setPhase({ kind: 'idle' });
                finish(null);
              }}
            >
              Remove video
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
