const CAPTION_PREVIEW_LENGTH = 140;

/**
 * The start of a caption on one line, at most 140 characters, with an ellipsis when it is cut.
 * Counts characters, not UTF-16 units, so an emoji is never split.
 */
export function captionPreview(caption: string): string {
  const characters = [...caption.replace(/\s+/g, ' ').trim()];
  return characters.length <= CAPTION_PREVIEW_LENGTH
    ? characters.join('')
    : `${characters.slice(0, CAPTION_PREVIEW_LENGTH - 1).join('')}…`;
}
