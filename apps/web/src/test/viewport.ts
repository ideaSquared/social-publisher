/** The width the tests pretend the window has. Change it with `setViewportWidth`. */
let viewportWidth = 1280;

/** Called when the width changes, so `matchMedia` listeners can be told. */
export const listeners = new Set<() => void>();

export function getViewportWidth(): number {
  return viewportWidth;
}

/** Makes `matchMedia('(min-width: ...)')` answer for a window of this width, in pixels. */
export function setViewportWidth(width: number): void {
  viewportWidth = width;
  for (const listener of listeners) listener();
}

export function resetViewport(): void {
  viewportWidth = 1280;
}
