import { videoFileProblem } from '@sp/contracts';

/** What the browser can tell about a video file before it is sent. */
export interface VideoFileInfo {
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Reads a video's length and size with a `<video>` element, without sending anything. Returns
 * null when the browser cannot decode the file (for example H.265 in a browser without it). That
 * is not a reason to refuse the file: the server reads it too.
 */
export function readVideoFileInfo(file: File, timeoutMs = 8000): Promise<VideoFileInfo | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const element = document.createElement('video');
    let settled = false;
    const finish = (info: VideoFileInfo | null): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      element.removeAttribute('src');
      element.load();
      URL.revokeObjectURL(url);
      resolve(info);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    element.preload = 'metadata';
    element.muted = true;
    element.onloadedmetadata = () => {
      const seconds = element.duration;
      finish(
        Number.isFinite(seconds) && element.videoWidth > 0
          ? {
              durationMs: Math.round(seconds * 1000),
              width: element.videoWidth,
              height: element.videoHeight,
            }
          : null,
      );
    };
    element.onerror = () => finish(null);
    element.src = url;
  });
}

/**
 * Checks a chosen file. `problem` stops the upload; `notes` are things the person should know
 * but may ignore. The limits for reels come from Meta's pages (docs/setup/meta-app.md).
 */
export function checkVideoFile(
  file: Pick<File, 'size' | 'type' | 'name'>,
  info: VideoFileInfo | null,
): { readonly problem: string | null; readonly notes: readonly string[] } {
  const type =
    file.type === '' && /\.mp4$/i.test(file.name)
      ? 'video/mp4'
      : file.type === '' && /\.mov$/i.test(file.name)
        ? 'video/quicktime'
        : file.type;
  const problem = videoFileProblem({ size: file.size, type });
  if (problem !== null) return { problem, notes: [] };
  const notes: string[] = [];
  if (info === null) {
    notes.push(
      'This browser cannot read the video, so its length and size are not checked here. The server will check it.',
    );
  } else {
    if (info.durationMs < 3000)
      notes.push('This video is shorter than 3 seconds, the least that reels allow.');
    if (info.durationMs > 90_000) {
      notes.push('This video is longer than 90 seconds, the most that Facebook reels allow.');
    }
    if (info.height < info.width) {
      notes.push('This video is wider than it is tall. Reels are made for tall (9:16) video.');
    } else if (info.width < 540 || info.height < 960) {
      notes.push('This video is smaller than 540 by 960 pixels, the least Facebook reels allow.');
    }
  }
  return { problem: null, notes };
}

/** The type to send for a file: the browser's, or one worked out from the name when it has none. */
export function videoMimeTypeOf(
  file: Pick<File, 'type' | 'name'>,
): 'video/mp4' | 'video/quicktime' {
  if (file.type === 'video/quicktime' || /\.mov$/i.test(file.name)) return 'video/quicktime';
  return 'video/mp4';
}
