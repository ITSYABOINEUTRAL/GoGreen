import { describe, expect, it, vi } from 'vitest';
import {
  DATA_THEME_ATTRIBUTE,
  THEME_STORAGE_KEY,
  USER_STORAGE_KEY,
  getDataTheme,
  getStoredTheme,
  injectUser,
} from './e2e/themeHelpers.js';

describe('theme E2E helpers', () => {
  it('exports the theme and storage keys', () => {
    expect(DATA_THEME_ATTRIBUTE).toBe('data-theme');
    expect(THEME_STORAGE_KEY).toBe('theme');
    expect(USER_STORAGE_KEY).toBe('user');
  });

  it('reads the theme attribute from a document-like object', () => {
    const doc = { documentElement: { getAttribute: vi.fn(() => 'dark') } };
    expect(getDataTheme(doc)).toBe('dark');
    expect(doc.documentElement.getAttribute).toHaveBeenCalledWith('data-theme');
  });

  it('reads a stored theme from a storage-like object', () => {
    const storage = { getItem: vi.fn(() => 'light') };
    expect(getStoredTheme(storage)).toBe('light');
    expect(storage.getItem).toHaveBeenCalledWith('theme');
  });

  it('writes the documented user payload and applies overrides', () => {
    const storage = { setItem: vi.fn() };
    const user = injectUser(storage, 'admin', { id: 'admin-1', name: 'Ada' });

    expect(user).toEqual({
      id: 'admin-1',
      name: 'Ada',
      email: 'test@example.com',
      role: 'admin',
    });
    expect(storage.setItem).toHaveBeenCalledWith('user', JSON.stringify(user));
  });
});
