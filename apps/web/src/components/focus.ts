/**
 * Gives focus back to a control after a confirmation closes, but only when focus has been lost.
 * If a result banner already took focus, it keeps it.
 */
export function restoreFocus(element: HTMLElement | null | undefined): void {
  const active = document.activeElement;
  if (active === null || active === document.body) element?.focus();
}
