import type { ReadyToPostVideoDto, VideoAssetDto } from '@sp/contracts';
import { SaveToPhotos } from './SaveToPhotos.js';

/** The file name of a downloaded video: the original name, with the right extension. */
export function videoDownloadName(filename: string, mimeType: string): string {
  const base = filename.replace(/\.[^.]*$/, '').trim();
  return `${base === '' ? 'video' : base}.${mimeType === 'video/quicktime' ? 'mov' : 'mp4'}`;
}

/** The file name of a downloaded cover: the video's name with "-cover", as a .jpg. */
export function coverDownloadName(filename: string): string {
  const base = filename.replace(/\.[^.]*$/, '').trim();
  return `${base === '' ? 'video' : base}-cover.jpg`;
}

/**
 * Download links for the video of a post, and its cover, for an account the video is posted to by
 * hand, and "Save video to Photos" where the browser can share files (an iPhone). Put them inside a row of buttons. The addresses are the app's own (`/media/...`), so the browser saves the files and does
 * not play them, and the server answers byte ranges.
 */
export function VideoDownloads({
  video,
}: {
  readonly video: Pick<
    VideoAssetDto | ReadyToPostVideoDto,
    'url' | 'filename' | 'mimeType' | 'cover'
  >;
}) {
  return (
    <>
      <SaveToPhotos
        label="Save video to Photos"
        files={[
          {
            url: video.url,
            name: videoDownloadName(video.filename, video.mimeType),
            type: video.mimeType === 'video/quicktime' ? 'video/quicktime' : 'video/mp4',
          },
        ]}
      />
      <a
        className="button"
        href={video.url}
        download={videoDownloadName(video.filename, video.mimeType)}
      >
        Download video
      </a>
      {video.cover !== null && (
        <a className="button" href={video.cover.url} download={coverDownloadName(video.filename)}>
          Download cover image
        </a>
      )}
    </>
  );
}
