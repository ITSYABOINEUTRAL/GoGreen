/**
 * Theme e2e tests
 *
 * Covers:
 *   1. Light ↔ dark manual toggle (via the navbar "Toggle dark mode" button)
 *   2. Revert to system theme via the "Use system theme" button (#450 companion)
 *
 * Theme controls are available from both authenticated and public navigation.
 *
 * Theme state is verified through:
 *   - document.documentElement[data-theme] (set by ThemeContext on every change)
 *   - localStorage['theme'] (persisted by ThemeContext; absent when using system)
 *
 * The attribute/key constants and the pure readback/injection logic live in
 * ./themeHelpers.js so they can be unit tested without a browser.
 */

import { test, expect } from '@playwright/test';
import { THEME_STORAGE_KEY } from './themeHelpers.js';

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Read the current data-theme attribute from the root element. */
function getDataTheme(page) {
  return page.evaluate(() => document.documentElement.getAttribute('data-theme'));
}

/** Read localStorage['theme'] (null when using system preference). */
function getStoredTheme(page) {
  return page.evaluate(() => localStorage.getItem('theme'));
}

/** Open the collapsed navigation drawer on mobile before using its controls. */
async function openMobileNavigation(page) {
  const menuButton = page.getByRole('button', { name: /toggle menu/i });
  if (await menuButton.isVisible()) await menuButton.click();
}

// ── Suite ─────────────────────────────────────────────────────────────────────

test.describe('Theme controls', () => {
  test.beforeEach(async ({ page }) => {
    // Always start with light mode explicitly set so tests are deterministic
    // regardless of the runner's OS colour scheme.
    await page.addInitScript((key) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, 'light');
    }, THEME_STORAGE_KEY);
  });

  // ── Manual toggle ───────────────────────────────────────────────────────────

  test.describe('manual light/dark toggle', () => {
    test('toggle button switches from light to dark', async ({ page }) => {
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      await expect(page.getByRole('button', { name: /toggle dark mode/i })).toBeVisible();
      await page.getByRole('button', { name: /toggle dark mode/i }).click();

      await expect.poll(() => getDataTheme(page)).toBe('dark');
      expect(await getStoredTheme(page)).toBe('dark');
    });

    test('toggle button switches back from dark to light', async ({ page }) => {
      // Pre-seed dark
      await page.addInitScript((key) => { localStorage.setItem(key, 'dark'); }, THEME_STORAGE_KEY);
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      await page.getByRole('button', { name: /toggle dark mode/i }).click();

      await expect.poll(() => getDataTheme(page)).toBe('light');
      expect(await getStoredTheme(page)).toBe('light');
    });

    test('theme persists across a page reload', async ({ page }) => {
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);
      await page.getByRole('button', { name: /toggle dark mode/i }).click();
      await expect.poll(() => getDataTheme(page)).toBe('dark');

      await page.reload({ waitUntil: 'networkidle' });

      expect(await getDataTheme(page)).toBe('dark');
      expect(await getStoredTheme(page)).toBe('dark');
    });
  });

  // ── System theme revert ─────────────────────────────────────────────────────
  //
  // Acceptance criterion: e2e/theme.spec.ts is extended to cover reverting to
  // "system" theme via a reachable UI control.
  //
  // The control is the "Use system" / "System" button in public navigation.

  test.describe('revert to system theme', () => {
    test('"Use system theme" button is visible in public navigation', async ({ page }) => {
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      await expect(
        page.getByRole('button', { name: /use system theme/i })
      ).toBeVisible();
    });

    test('clicking "Use system theme" removes the stored theme preference', async ({ page }) => {
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      // Confirm a manual theme is in place
      expect(await getStoredTheme(page)).toBe('light');

      await page.getByRole('button', { name: /use system theme/i }).click();

      // ThemeContext removes the key when preference is 'system'
      await expect.poll(() => getStoredTheme(page)).toBeNull();
    });

    test('after clicking "Use system theme" the button label changes to "System"', async ({
      page,
    }) => {
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      await page.getByRole('button', { name: /use system theme/i }).click();

      // Navbar shows "System" when isUsingSystemTheme is true
      await expect(page.getByRole('button', { name: /use system theme/i })).toContainText(
        'System'
      );
    });

    test('system theme tracks the OS colour scheme after revert', async ({ page }) => {
      // Emulate a dark OS preference
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      await page.getByRole('button', { name: /use system theme/i }).click();

      // With OS set to dark and no manual override, data-theme should be dark
      await expect.poll(() => getDataTheme(page)).toBe('dark');
    });

    test('system theme tracks light OS colour scheme after revert', async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      await page.getByRole('button', { name: /use system theme/i }).click();

      await expect.poll(() => getDataTheme(page)).toBe('light');
    });

    test('"Use system theme" button is available when logged out', async ({ page }) => {
      await page.goto('/login', { waitUntil: 'networkidle' });
      await openMobileNavigation(page);

      await expect(
        page.getByRole('button', { name: /use system theme/i })
      ).toBeVisible();
    });
  });
});
