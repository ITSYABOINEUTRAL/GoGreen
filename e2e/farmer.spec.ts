import { test, expect } from '@playwright/test';
import { dismissTestnetDisclaimer, getMarketplaceProductCard, verifyRegisteredEmail } from './helpers/testSetup';

const ts = Date.now();
const LISTING_EMAIL = `farmer_listing_${ts}@test.invalid`;
const SALES_EMAIL = `farmer_sales_${ts}@test.invalid`;
const PASS = 'TestPass1!';
const LISTING_PRODUCT_NAME = `E2E Tomatoes ${ts}`;
const SALES_PRODUCT_NAME = `E2E Sale Tomatoes ${ts}`;

async function registerFarmer(page: any, email: string) {
  await page.goto('/register');
  await page.fill('#reg-name', `Farmer ${ts}`);
  await page.fill('#reg-email', email);
  await page.fill('#reg-password', PASS);
  await page.selectOption('#reg-role', 'farmer');
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/dashboard/);
  await verifyRegisteredEmail(page.request, email);
}

test.describe('Farmer journey', () => {
  test('register, list a product, and see it in dashboard', async ({ page }) => {
    await registerFarmer(page, LISTING_EMAIL);

    // Fill in the product form
    await page.fill('#prod-name', LISTING_PRODUCT_NAME);
    await page.fill('#prod-price', '5');
    await page.fill('#prod-qty', '50');
    await page.fill('#prod-unit', 'kg');

    // Submit
    await page.click('form button[type="submit"]:has-text("List Product")');

    // Success message
    await expect(page.locator('text=listed').or(page.locator('text=success')).first()).toBeVisible({ timeout: 10_000 });

    // Product appears in My Listings
    await expect(page.getByRole('cell', { name: LISTING_PRODUCT_NAME, exact: true })).toBeVisible({ timeout: 10_000 });
  });

  test('listed product appears in incoming sales section after a purchase', async ({ page, browser }) => {
    // Register farmer
    await registerFarmer(page, SALES_EMAIL);

    await page.fill('#prod-name', SALES_PRODUCT_NAME);
    await page.fill('#prod-price', '1');
    await page.fill('#prod-qty', '100');
    await page.fill('#prod-unit', 'kg');
    await page.click('form button[type="submit"]:has-text("List Product")');
    await expect(page.getByRole('cell', { name: SALES_PRODUCT_NAME, exact: true })).toBeVisible({ timeout: 10_000 });

    // Activate the farmer's testnet account before the buyer pays this seller.
    await page.goto('/wallet');
    await dismissTestnetDisclaimer(page);
    await page.getByRole('button', { name: 'Fund with Testnet XLM' }).click();
    await expect(page.getByText(/Account funded with 10,000 XLM/)).toBeVisible({ timeout: 20_000 });

    // Register buyer in a separate context and purchase
    const buyerCtx = await browser.newContext();
    const buyerPage = await buyerCtx.newPage();
    const buyerEmail = `buyer_for_farmer_${ts}@test.invalid`;

    await buyerPage.goto('/register');
    await buyerPage.fill('#reg-name', `Buyer ${ts}`);
    await buyerPage.fill('#reg-email', buyerEmail);
    await buyerPage.fill('#reg-password', PASS);
    await buyerPage.selectOption('#reg-role', 'buyer');
    await buyerPage.click('button[type="submit"]');
    await expect(buyerPage).toHaveURL(/\/marketplace/);
    await verifyRegisteredEmail(buyerPage.request, buyerEmail);

    // Fund wallet
    await buyerPage.goto('/wallet');
    await dismissTestnetDisclaimer(buyerPage);
    await buyerPage.getByRole('button', { name: 'Fund with Testnet XLM' }).click();
    await expect(buyerPage.getByText(/Account funded with 10,000 XLM/)).toBeVisible({ timeout: 20_000 });

    // Find and buy the product
    await buyerPage.goto('/marketplace');
    await buyerPage.fill('input[aria-label*="earch"]', SALES_PRODUCT_NAME);
    await buyerPage.waitForTimeout(1_000);
    const card = getMarketplaceProductCard(buyerPage, SALES_PRODUCT_NAME);
    await expect(card).toBeVisible({ timeout: 10_000 });
    await card.getByRole('button', { name: 'View', exact: true }).click();

    await buyerPage.waitForURL(/\/product\//);
    await buyerPage.click('button:has-text("Buy Now")');
    await expect(
      buyerPage
        .locator('text=success')
        .or(buyerPage.locator('text=TX'))
        .or(buyerPage.locator('text=paid'))
        .first()
    ).toBeVisible({ timeout: 30_000 });

    await buyerCtx.close();

    // Farmer sees the sale
    await page.goto('/dashboard');
    const incomingOrders = page.getByRole('heading', { name: /Incoming Orders/ }).locator('..');
    await expect(incomingOrders.getByText(SALES_PRODUCT_NAME, { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  });
});
