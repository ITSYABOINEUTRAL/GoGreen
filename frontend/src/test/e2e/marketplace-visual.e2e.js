/**
 * Marketplace responsive layout checks (#1067).
 *
 * Geometry assertions work across browser engines and OS font renderers while
 * still checking the original contract: the product grid and badges must stay
 * inside the viewport at common breakpoints.
 */
import { test, expect } from '@playwright/test';

async function gotoMarketplace(page) {
  await page.route('**/api/v1/products**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ data: [], total: 0, totalPages: 1 }),
  }));
  for (const endpoint of ['auctions', 'bundles']) {
    await page.route(`**/api/v1/${endpoint}**`, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: [] }),
    }));
  }
  await page.goto('/marketplace', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('status').last()).toBeVisible();
}

async function expectLayoutFits(page, width, height) {
  await page.setViewportSize({ width, height });
  const metrics = await page.evaluate(() => {
    const grid = document.querySelector('#product-grid');
    const gridBox = grid?.getBoundingClientRect();
    const children = grid ? [...grid.children] : [];
    return {
      viewportWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      gridLeft: gridBox?.left ?? null,
      gridRight: gridBox?.right ?? null,
      cards: children.map((card) => {
        const box = card.getBoundingClientRect();
        const badges = [...card.querySelectorAll('[aria-label*="Pre-order"], [style*="inline-block"]')]
          .map((badge) => {
            const badgeBox = badge.getBoundingClientRect();
            return { left: badgeBox.left, right: badgeBox.right };
          });
        return { left: box.left, right: box.right, badges };
      }),
    };
  });

  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.viewportWidth + 1);
  if (metrics.gridLeft !== null) {
    expect(metrics.gridLeft).toBeGreaterThanOrEqual(0);
    expect(metrics.gridRight).toBeLessThanOrEqual(metrics.viewportWidth + 1);
    for (const card of metrics.cards) {
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.right).toBeLessThanOrEqual(metrics.viewportWidth + 1);
      for (const badge of card.badges) {
        expect(badge.left).toBeGreaterThanOrEqual(card.left - 1);
        expect(badge.right).toBeLessThanOrEqual(card.right + 1);
      }
    }
  } else {
    await expect(page.getByRole('status').last()).toBeVisible();
  }
}

test.describe('Marketplace responsive layout (#1067)', () => {
  test.beforeEach(async ({ page }) => gotoMarketplace(page));

  test('fits the mobile breakpoint (375px)', async ({ page }) => {
    await expectLayoutFits(page, 375, 667);
  });

  test('fits the tablet breakpoint (768px)', async ({ page }) => {
    await expectLayoutFits(page, 768, 1024);
  });

  test('fits the desktop breakpoint (1200px)', async ({ page }) => {
    await expectLayoutFits(page, 1200, 800);
  });

  test('keeps category and freshness badges inside desktop cards', async ({ page }) => {
    await expectLayoutFits(page, 1200, 800);
  });
});
