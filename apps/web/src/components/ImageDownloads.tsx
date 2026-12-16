import { useState } from 'react';
import { buildZip } from '../media/zip.js';
import { SaveToPhotos } from './SaveToPhotos.js';

export interface DownloadableImage {
  readonly url: string;
  readonly filename: string;
}

/** The file name of an image in a numbered set: "1-card.jpg", "2-chart.jpg". */
export function numberedName(index: number, total: number, filename: string): string {
  const base = filename.replace(/\.[^.]*$/, '').trim();
  const width = String(total).length;
  return `${String(index + 1).padStart(width, '0')}-${base === '' ? 'image' : base}.jpg`;
}

/** A name for the zip, from the post's title. */
export function zipName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug === '' ? 'post' : slug}-images.zip`;
}

/**
 * The images of a post to download, one at a time in order, and all at once as a zip. The zip
 * is built in the browser from the images' own addresses, so it needs no library and no change
 * to the Content Security Policy. The file names are numbered so they sort in posting order.
 */
export function ImageDownloads({
  images,
  title,
  headingLevel = 'p',
}: {
  readonly images: readonly DownloadableImage[];
  readonly title: string;
  readonly headingLevel?: 'p' | 'h3';
}) {
  const [state, setState] = useState<'idle' | 'working' | 'failed' | 'done'>('idle');

  async function downloadAll() {
    setState('working');
    try {
      const entries = await Promise.all(
        images.map(async (image, index) => {
          const response = await fetch(image.url);
          if (!response.ok) throw new Error(`Status ${response.status}`);
          return {
            name: numberedName(index, images.length, image.filename),
            data: new Uint8Array(await response.arrayBuffer()),
          };
        }),
      );
      const blob = new Blob([buildZip(entries).slice().buffer], { type: 'application/zip' });
      const address = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = address;
      link.download = zipName(title);
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(address), 10_000);
      setState('done');
    } catch {
      setState('failed');
    }
  }

  const Heading = headingLevel;
  return (
    <div className="image-downloads">
      <Heading className="image-downloads-title">
        <strong>Images to post, in order</strong>
      </Heading>
      <ol className="download-list" aria-label="Images to download, in order">
        {images.map((image, index) => (
          <li key={`${image.url}-${index}`}>
            <a
              className="button sm"
              href={image.url}
              download={numberedName(index, images.length, image.filename)}
            >
              Download image {index + 1} of {images.length}
            </a>
          </li>
        ))}
      </ol>
      <div className="actions">
        <SaveToPhotos
          label={images.length === 1 ? 'Save image to Photos' : 'Save images to Photos'}
          files={images.map((image, index) => ({
            url: image.url,
            name: numberedName(index, images.length, image.filename),
            type: 'image/jpeg',
          }))}
        />
        <button type="button" disabled={state === 'working'} onClick={() => void downloadAll()}>
          Download all as a zip
        </button>
      </div>
      <p className="meta" role="status">
        {state === 'working' && 'Making the zip.'}
        {state === 'done' && 'The zip was made. Check your downloads.'}
        {state === 'failed' &&
          'The zip could not be made. Download the images one at a time instead.'}
      </p>
    </div>
  );
}
