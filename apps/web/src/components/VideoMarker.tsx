import { useState } from 'react';
import { formatVideoDuration, formatVideoSize } from '@sp/contracts';
import type { ReadyToPostVideoDto, VideoAssetDto } from '@sp/contracts';
import { ImageLoadFailure } from './MediaPreview.js';

/** The facts of a video that are shown beside it. */
interface VideoFacts {
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
  readonly cover: { readonly url: string; readonly width: number; readonly height: number } | null;
}

/** "Video, 0:32". The marker for a post that holds a video. */
export function videoMarkerText(video: Pick<VideoFacts, 'durationMs'>): string {
  const seconds = Math.round(video.durationMs / 1000);
  return `Video, ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** "Tall (9:16)", "Wide (16:9)", "Square". */
export function videoShape(width: number, height: number): string {
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) / (9 / 16) <= 0.05) return 'tall (9:16)';
  if (Math.abs(ratio - 16 / 9) / (16 / 9) <= 0.05) return 'wide (16:9)';
  if (Math.abs(ratio - 1) <= 0.05) return 'square';
  return ratio < 1 ? 'tall' : 'wide';
}

/** "0:32 long, 9:16 tall, 12.4 MB". */
export function videoDescription(video: VideoAssetDto | ReadyToPostVideoDto): string {
  const length = formatVideoDuration(video.durationMs);
  return `${length} long, ${video.width} x ${video.height} (${videoShape(video.width, video.height)}), ${formatVideoSize(video.fileSize)}`;
}

/**
 * The picture shown for a post that holds a video: its cover, or a plain placeholder with a play
 * mark when it has none. Never plays anything: the video is only played where a player with
 * controls is shown.
 */
export function VideoCover({
  video,
  title,
  className = 'thumbnail',
}: {
  readonly video: VideoFacts;
  readonly title: string;
  readonly className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const cover = video.cover;
  if (cover !== null && failed) return <ImageLoadFailure announce={false} />;
  if (cover !== null) {
    return (
      <img
        className={className}
        src={cover.url}
        alt={`Cover of the video for ${title}`}
        width={cover.width}
        height={cover.height}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span
      className={`${className} video-placeholder`}
      role="img"
      aria-label={`Video for ${title}, no cover image`}
    >
      <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false">
        <path d="M8 5v14l11-7z" fill="currentColor" />
      </svg>
    </span>
  );
}
