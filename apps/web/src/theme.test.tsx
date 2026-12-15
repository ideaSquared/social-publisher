import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi } from './test/mockApi.js';
import { TWO_VENTURES, renderApp } from './test/helpers.js';
import { THEME_STORAGE_KEY } from './theme.js';

async function openMenu() {
  const user = userEvent.setup();
  mockApi({ ...TWO_VENTURES, 'GET /posts': { status: 200, body: { posts: [] } } });
  renderApp('/posts');
  await user.click(await screen.findByRole('button', { name: 'Sam Example' }));
  return user;
}

describe('the theme choice', () => {
  it('follows the device by default: no data-theme, nothing stored', async () => {
    await openMenu();
    expect(screen.getByRole('radio', { name: 'Use device setting' })).toBeChecked();
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('sets data-theme and stores the choice for Dark and Light', async () => {
    const user = await openMenu();
    await user.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    await user.click(screen.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('removes both when Use device setting is chosen again', async () => {
    const user = await openMenu();
    await user.click(screen.getByRole('radio', { name: 'Dark' }));
    await user.click(screen.getByRole('radio', { name: 'Use device setting' }));
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('shows the stored choice as selected', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    await openMenu();
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked();
  });

  it('ignores a stored value it does not know', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'purple');
    await openMenu();
    expect(screen.getByRole('radio', { name: 'Use device setting' })).toBeChecked();
  });
});
