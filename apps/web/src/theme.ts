import { useCallback, useState } from 'react';

/** What the person chose. "device" follows the operating system and stores nothing. */
export type ThemeChoice = 'device' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'sp-theme';

export const THEME_CHOICES: ReadonlyArray<{ readonly value: ThemeChoice; readonly label: string }> =
  [
    { value: 'device', label: 'Use device setting' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ];

/** The stored choice. A missing, unreadable or unknown value means the device setting. */
export function readThemeChoice(): ThemeChoice {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'device';
  } catch {
    return 'device';
  }
}

/**
 * Applies a choice to the page and keeps it. public/theme.js does the same before the first
 * paint, so the page never shows the wrong theme on reload.
 */
export function applyThemeChoice(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'device') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
  try {
    if (choice === 'device') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // The choice still applies for this visit when storage is blocked.
  }
}

export function useThemeChoice(): {
  readonly choice: ThemeChoice;
  readonly setChoice: (choice: ThemeChoice) => void;
} {
  const [choice, setChoiceState] = useState<ThemeChoice>(readThemeChoice);
  const setChoice = useCallback((next: ThemeChoice) => {
    applyThemeChoice(next);
    setChoiceState(next);
  }, []);
  return { choice, setChoice };
}
