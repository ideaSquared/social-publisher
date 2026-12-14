import { MEDIA_MAX_BYTES, MEDIA_MIME_TYPE } from '@sp/contracts';

/** The longer edge of a converted image is never more than this many pixels. */
export const MAX_EDGE_PIXELS = 2160;
const QUALITIES = [0.9, 0.8, 0.7, 0.6] as const;

/** Thrown when an image cannot be turned into a JPEG. The message is fit to show the user. */
export class ImageConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageConversionError';
  }
}

export interface JpegImage {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, MEDIA_MIME_TYPE, quality));
}

async function decode(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    throw new ImageConversionError(
      'This file could not be read as an image. Choose a JPEG, PNG, WebP or GIF file.',
    );
  }
}

/**
 * Converts an image file to a JPEG in the browser. Transparency is flattened onto white, the
 * longer edge is limited to 2160 pixels, and the quality drops from 0.9 to 0.6 if the result is
 * larger than the upload limit.
 */
export async function toJpeg(file: File): Promise<JpegImage> {
  const bitmap = await decode(file);
  try {
    const scale = Math.min(1, MAX_EDGE_PIXELS / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (context === null) {
      throw new ImageConversionError('This browser cannot convert images.');
    }
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);

    for (const quality of QUALITIES) {
      const blob = await toBlob(canvas, quality);
      if (blob === null) throw new ImageConversionError('This image could not be converted.');
      if (blob.size <= MEDIA_MAX_BYTES) return { blob, width, height };
    }
    throw new ImageConversionError(
      `This image is still larger than ${MEDIA_MAX_BYTES / (1024 * 1024)} MB after conversion. Choose a smaller image.`,
    );
  } finally {
    bitmap.close();
  }
}
