import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { getViewportWidth, listeners, resetViewport } from './viewport.js';

// The default wait of one second for something to appear is too short when the whole
// repository's checks run at once and the machine is busy. Tests still finish as soon
// as what they wait for appears.
configure({ asyncUtilTimeout: 5000 });

function matches(query: string): boolean {
  const viewportWidth = getViewportWidth();
  const min = /\(min-width:\s*([\d.]+)(rem|px)\)/.exec(query);
  if (min?.[1] !== undefined) {
    const value = Number(min[1]) * (min[2] === 'rem' ? 16 : 1);
    return viewportWidth >= value;
  }
  const max = /\(max-width:\s*([\d.]+)(rem|px)\)/.exec(query);
  if (max?.[1] !== undefined) {
    const value = Number(max[1]) * (max[2] === 'rem' ? 16 : 1);
    return viewportWidth <= value;
  }
  return false;
}

// jsdom has no layout, no media queries and no modal dialogs. These stand-ins give the pages
// what a browser would: a width, and a dialog that opens and closes.
beforeEach(() => {
  resetViewport();
  window.matchMedia = (query: string): MediaQueryList => {
    const own = new Set<EventListenerOrEventListenerObject>();
    const notify = () => {
      for (const listener of own) {
        if (typeof listener === 'function') listener(new Event('change'));
        else listener.handleEvent(new Event('change'));
      }
    };
    return {
      get matches() {
        return matches(query);
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        own.add(listener);
        listeners.add(notify);
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        own.delete(listener);
        if (own.size === 0) listeners.delete(notify);
      },
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => true,
    };
  };
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  listeners.clear();
});
