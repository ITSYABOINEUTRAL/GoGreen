import { test, expect, type APIRequestContext } from '@playwright/test';
import { verifyRegisteredEmail } from './helpers/testSetup';

const ts = Date.now();
const FARMER_EMAIL = `farmer_sub_${ts}@test.invalid`;
const BUYER_EMAIL = `buyer_sub_${ts}@test.invalid`;
const PASS = 'TestPass1!';
const PRODUCT_NAME = `E2E Subscription Kale ${ts}`;

async function loginViaApi(request: APIRequestContext, email: string) {
  const response = await request.post('/api/v1/auth/login', {
    data: { email, password: PASS },
  });
  expect(response.ok(), `buyer ${email} should be able to log in`).toBe(true);
  const payload = await response.json();
  return payload.token as string;
}

async function createSubscriptionViaApi(
  request: APIRequestContext,
  token: string,
  productId: number
) {
  const csrfResponse = await request.get('/api/v1/csrf-token');
  expect(csrfResponse.ok()).toBe(true);
  const { csrfToken } = await csrfResponse.json();

  const response = await request.post('/api/v1/subscriptions', {
    headers: { Authorization: `Bearer ${token}`, 'x-csrf-token': csrfToken },
    data: { product_id: productId, quantity: 2, frequency: 'weekly' },
  });
  expect(response.status(), 'subscription should be created').toBe(201);
}

test.describe('Subscription pause/resume/cancel lifecycle', () => {
  let productId: number;

  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    await page.goto('/register');
    await page.fill('#reg-name', `Farmer ${ts}`);
    await page.fill('#reg-email', FARMER_EMAIL);
    await page.fill('#reg-password', PASS);
    await page.selectOption('#reg-role', 'farmer');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/\/dashboard/);
    await verifyRegisteredEmail(page.request, FARMER_EMAIL);

    await page.fill('#prod-name', PRODUCT_NAME);
    await page.fill('#prod-price', '3');
    await page.fill('#prod-qty', '200');
    await page.fill('#prod-unit', 'kg');
    await page.click('form button[type="submit"]:has-text("List Product")');
    await expect(page.getByRole('cell', { name: PRODUCT_NAME, exact: true })).toBeVisible({
      timeout: 10_000,
    });

    const res = await page.request.get(`/api/v1/products?q=${encodeURIComponent(PRODUCT_NAME)}`);
    const { data } = await res.json();
    productId = data[0].id;
    expect(productId).toBeTruthy();

    await ctx.close();
  });

  test('create, pause, resume, and cancel a subscription', async ({ page }) => {
    await page.goto('/register');
    await page.fill('#reg-name', `Buyer ${ts}`);
    await page.fill('#reg-email', BUYER_EMAIL);
    await page.fill('#reg-password', PASS);
    await page.selectOption('#reg-role', 'buyer');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/\/marketplace/);
    await verifyRegisteredEmail(page.request, BUYER_EMAIL);

    // The subscriptions page manages existing subscriptions; create its test data through the API.
    const token = await loginViaApi(page.request, BUYER_EMAIL);
    await createSubscriptionViaApi(page.request, token, productId);
    await page.goto('/subscriptions');

    const subRow = page.getByText(PRODUCT_NAME, { exact: true }).locator('..').locator('..');
    await expect(subRow).toBeVisible({ timeout: 10_000 });
    await expect(subRow.locator('text=active')).toBeVisible();
    await expect(subRow.locator('text=Next billing')).toBeVisible();

    // Pause
    await subRow.locator('button:has-text("Pause")').click();
    await expect(subRow.locator('text=paused')).toBeVisible({ timeout: 10_000 });
    await expect(subRow.locator('text=Next billing')).toBeVisible();

    // Resume
    await subRow.locator('button:has-text("Resume")').click();
    await expect(subRow.locator('text=active')).toBeVisible({ timeout: 10_000 });
    await expect(subRow.locator('text=Next billing')).toBeVisible();

    // Cancel
    await subRow.locator('button:has-text("Cancel")').click();
    const cancelDialog = page.getByRole('alertdialog');
    await expect(cancelDialog).toBeVisible();
    await cancelDialog.getByRole('button', { name: 'Cancel Subscription' }).click();
    await expect(page.locator('text=Subscription cancelled.')).toBeVisible({ timeout: 10_000 });
    await expect(subRow.locator('text=cancelled')).toBeVisible({ timeout: 10_000 });
    await expect(subRow.locator('text=Next billing')).toBeVisible();
  });
});
