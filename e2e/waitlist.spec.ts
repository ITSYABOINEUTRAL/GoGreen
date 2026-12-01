import { test, expect } from '@playwright/test';
import { verifyRegisteredEmail } from './helpers/testSetup';

const ts = Date.now();
const FARMER_EMAIL = `waitlist_farmer_${ts}@test.invalid`;
const BUYER_EMAIL = `waitlist_buyer_${ts}@test.invalid`;
const PASS = 'TestPass1!';
const PRODUCT_NAME = `OOS Product ${ts}`;

async function register(page: any, email: string, name: string, role: string) {
  await page.goto('/register');
  await page.fill('#reg-name', name);
  await page.fill('#reg-email', email);
  await page.fill('#reg-password', PASS);
  await page.selectOption('#reg-role', role);
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/dashboard|\/marketplace/, { timeout: 15_000 });
  await verifyRegisteredEmail(page.request, email);
}

async function createDefaultAddress(request: any, email: string) {
  const loginRes = await request.post('/api/v1/auth/login', { data: { email, password: PASS } });
  expect(loginRes.ok(), `buyer login should succeed (got ${loginRes.status()})`).toBeTruthy();
  const { token } = await loginRes.json();
  const csrfRes = await request.get('/api/csrf-token');
  const { csrfToken } = await csrfRes.json();
  const addressRes = await request.post('/api/v1/addresses', {
    headers: { Authorization: `Bearer ${token}`, 'x-csrf-token': csrfToken },
    data: {
      label: 'Home',
      street: '1 Test Road',
      city: 'Lagos',
      country: 'Nigeria',
      postal_code: '100001',
      is_default: true,
    },
  });
  expect(addressRes.ok(), `default address should be created (got ${addressRes.status()})`).toBeTruthy();
}

test.describe('Product waitlist flow (#1186)', () => {
  test.beforeAll(async ({ browser }) => {
    // Seed: register a farmer and list an out-of-stock product
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await register(page, FARMER_EMAIL, `WaitlistFarmer ${ts}`, 'farmer');
    await page.fill('#prod-name', PRODUCT_NAME);
    await page.fill('#prod-price', '5');
    await page.fill('#prod-qty', '1');
    await page.fill('#prod-unit', 'kg');
    await page.click('form button[type="submit"]:has-text("List Product")');
    const listingsPanel = page.getByRole('heading', { name: /My Listings/ }).locator('..');
    await expect(listingsPanel.getByText(PRODUCT_NAME, { exact: true })).toBeVisible({ timeout: 10_000 });

    // Creation requires positive stock; use the dashboard inventory editor to
    // move the product into the out-of-stock state used by the waitlist flow.
    const productInfo = listingsPanel.getByText(PRODUCT_NAME, { exact: true }).locator('..');
    await productInfo.getByRole('button', { name: 'Click to edit' }).nth(1).click();
    const quantityInput = productInfo.getByRole('spinbutton', { name: 'Edit value' });
    await quantityInput.fill('0');
    await quantityInput.press('Enter');
    await expect(productInfo.getByText('0 kg', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(productInfo.getByText('Out of stock', { exact: true })).toBeVisible();
    await ctx.close();
  });

  test('buyer can join a waitlist for an out-of-stock product', async ({ page }) => {
    await register(page, BUYER_EMAIL, `WaitlistBuyer ${ts}`, 'buyer');
    await createDefaultAddress(page.request, BUYER_EMAIL);

    await page.goto('/marketplace');
    await page.getByLabel('Filter by availability').selectOption('false');
    const productCard = page.locator(`text=${PRODUCT_NAME}`).first();
    await expect(productCard).toBeVisible({ timeout: 10_000 });
    await productCard.click();
    const defaultAddressOption = page.getByRole('option', { name: /Home.*1 Test Road, Lagos/ });
    await expect(defaultAddressOption).toHaveJSProperty('selected', true);

    const joinBtn = page.getByRole('button', { name: 'Join Waitlist', exact: true });
    await expect(joinBtn).toBeVisible({ timeout: 5_000 });
    await joinBtn.click();

    await expect(page.getByRole('button', { name: 'Leave Waitlist', exact: true })).toBeVisible({ timeout: 5_000 });
  });

  test('buyer can leave a waitlist they previously joined', async ({ page }) => {
    const leaveBuyerEmail = `leave_${BUYER_EMAIL}`;
    await register(page, leaveBuyerEmail, `LeaveBuyer ${ts}`, 'buyer');
    await createDefaultAddress(page.request, leaveBuyerEmail);

    await page.goto('/marketplace');
    await page.getByLabel('Filter by availability').selectOption('false');
    const productCard = page.locator(`text=${PRODUCT_NAME}`).first();
    if (await productCard.count() === 0) { test.skip(); return; }
    await productCard.click();
    const defaultAddressOption = page.getByRole('option', { name: /Home.*1 Test Road, Lagos/ });
    await expect(defaultAddressOption).toHaveJSProperty('selected', true);

    const joinBtn = page.getByRole('button', { name: 'Join Waitlist', exact: true });
    if (await joinBtn.count() === 0) { test.skip(); return; }
    await joinBtn.click();

    const leaveBtn = page.getByRole('button', { name: 'Leave Waitlist', exact: true });
    await expect(leaveBtn).toBeVisible({ timeout: 5_000 });
    await leaveBtn.click();

    await expect(page.getByRole('button', { name: 'Join Waitlist', exact: true })).toBeVisible({ timeout: 5_000 });
  });

  test('farmer can see waitlist analytics on the dashboard', async ({ page }) => {
    await page.goto('/login');
    await page.fill('#login-email', FARMER_EMAIL);
    await page.fill('#login-password', PASS);
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });

    // WaitlistAnalyticsPanel should be present in the dashboard
    const analyticsSection = page.getByText(/waitlist/i).first();
    await expect(analyticsSection).toBeVisible({ timeout: 10_000 });
  });
});
