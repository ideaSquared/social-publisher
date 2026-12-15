import type { StartVideoUploadRequest, VideoAssetDto, VideoUploadDto } from '@sp/contracts';
import { ApiError, parseErrorResponse } from '../api/client.js';

/** What the video uploader needs from the server. Replaced in tests. */
export interface VideoUploadApi {
  start(
    workspaceId: string,
    body: StartVideoUploadRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly upload: VideoUploadDto } | { readonly media: VideoAssetDto }>;
  status(workspaceId: string, uploadId: string, signal?: AbortSignal): Promise<VideoUploadDto>;
  putPart(
    workspaceId: string,
    uploadId: string,
    partNumber: number,
    body: Blob,
    options: { readonly signal?: AbortSignal; readonly onProgress?: (loaded: number) => void },
  ): Promise<void>;
  complete(
    workspaceId: string,
    uploadId: string,
    coverMediaAssetId?: string,
    signal?: AbortSignal,
  ): Promise<VideoAssetDto>;
  cancel(workspaceId: string, uploadId: string): Promise<void>;
  setCover(
    workspaceId: string,
    mediaId: string,
    coverMediaAssetId: string | null,
  ): Promise<VideoAssetDto>;
}

const BASE = '/api/v1';
const networkError = (): ApiError =>
  new ApiError(
    0,
    'internal_error',
    'Could not reach the server. Check your connection and try again.',
    [],
    'network',
  );

async function json(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (signal !== undefined) init.signal = signal;
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, init);
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw networkError();
  }
  if (!response.ok) {
    throw parseErrorResponse(response.status, await response.text().catch(() => ''));
  }
  return response.json();
}

function pick<T>(body: unknown, key: string): T {
  if (typeof body === 'object' && body !== null && key in body) {
    return (body as Record<string, unknown>)[key] as T;
  }
  throw new ApiError(200, 'internal_error', 'The server returned an unexpected response.');
}

/** Sends one part with XMLHttpRequest, because `fetch` cannot report upload progress. */
function sendPart(
  path: string,
  body: Blob,
  options: { readonly signal?: AbortSignal; readonly onProgress?: (loaded: number) => void },
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', `${BASE}${path}`);
    request.withCredentials = true;
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.onprogress = (event) => options.onProgress?.(event.loaded);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        options.onProgress?.(body.size);
        resolve();
      } else {
        reject(parseErrorResponse(request.status, request.responseText));
      }
    };
    request.onerror = () => reject(networkError());
    request.ontimeout = () => reject(networkError());
    request.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      options.signal.addEventListener('abort', () => request.abort(), { once: true });
    }
    request.send(body);
  });
}

const enc = encodeURIComponent;

export const videoUploadApi: VideoUploadApi = {
  async start(workspaceId, body, signal) {
    return (await json(
      'POST',
      `/workspaces/${enc(workspaceId)}/media/video-uploads`,
      body,
      signal,
    )) as { upload: VideoUploadDto } | { media: VideoAssetDto };
  },
  async status(workspaceId, uploadId, signal) {
    return pick<VideoUploadDto>(
      await json(
        'GET',
        `/workspaces/${enc(workspaceId)}/media/video-uploads/${enc(uploadId)}`,
        undefined,
        signal,
      ),
      'upload',
    );
  },
  putPart(workspaceId, uploadId, partNumber, body, options) {
    return sendPart(
      `/workspaces/${enc(workspaceId)}/media/video-uploads/${enc(uploadId)}/parts/${partNumber}`,
      body,
      options,
    );
  },
  async complete(workspaceId, uploadId, coverMediaAssetId, signal) {
    return pick<VideoAssetDto>(
      await json(
        'POST',
        `/workspaces/${enc(workspaceId)}/media/video-uploads/${enc(uploadId)}/complete`,
        coverMediaAssetId === undefined ? {} : { coverMediaAssetId },
        signal,
      ),
      'media',
    );
  },
  async cancel(workspaceId, uploadId) {
    await json('DELETE', `/workspaces/${enc(workspaceId)}/media/video-uploads/${enc(uploadId)}`);
  },
  async setCover(workspaceId, mediaId, coverMediaAssetId) {
    return pick<VideoAssetDto>(
      await json('PUT', `/workspaces/${enc(workspaceId)}/media/${enc(mediaId)}/cover`, {
        coverMediaAssetId,
      }),
      'media',
    );
  },
};
