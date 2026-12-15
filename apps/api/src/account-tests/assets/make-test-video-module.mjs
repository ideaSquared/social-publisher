// Writes ../test-video.ts from connection-test.mp4. Run from this folder: node make-test-video-module.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const base64 = readFileSync('connection-test.mp4').toString('base64');
const lines = base64.match(/.{1,100}/g) ?? [];
const source = `/**
 * The video every TikTok connection test posts: a 4 second, 540 by 960, 30 frames per second
 * vertical MP4 (H.264 main profile, silent AAC track, index at the start) that says "Connection
 * test", "Social Publisher" and "This post will be deleted". About 33 KB. It is bundled with the
 * app, like the test image, and stored in R2 like an upload for the length of a test.
 *
 * It was made with ffmpeg by \`assets/make-test-video.sh\` (kept beside the file) and embedded by
 * \`assets/make-test-video-module.mjs\`. Do not edit the text below by hand: make the file again and
 * run the second script. A test checks the bytes against \`assets/connection-test.mp4\`.
 *
 * TikTok's media requirements (https://developers.tiktok.com/doc/content-posting-api-media-requirements,
 * read 2026-12-15): MP4, H.264, 23 to 60 frames per second, each side 360 to 4096 pixels, at most the
 * creator's maximum length, at most 4 GB. The page states no minimum length.
 */
export const TEST_VIDEO_WIDTH = 540;
export const TEST_VIDEO_HEIGHT = 960;
export const TEST_VIDEO_DURATION_MS = 4000;
export const TEST_VIDEO_FRAME_RATE = 30;

const TEST_VIDEO_BASE64 = [
${lines.map((line) => `  '${line}',`).join('\n')}
].join('');

let cached: Uint8Array | undefined;

/** The bytes of the test video. */
export function testVideoBytes(): Uint8Array {
  if (cached === undefined) {
    const binary = atob(TEST_VIDEO_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    cached = bytes;
  }
  return cached;
}
`;
writeFileSync('../test-video.ts', source);
