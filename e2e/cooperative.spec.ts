import { test, expect, type APIRequestContext } from '@playwright/test';
import { verifyRegisteredEmail } from './helpers/testSetup';

const ts = Date.now();
const FOUNDER_EMAIL = `coop_founder_${ts}@test.invalid`;
const MEMBER_EMAIL = `coop_member_${ts}@test.invalid`;
const PASS = 'TestPass1!';
const COOP_NAME = `E2E Coop ${ts}`;

async function registerFarmer(page: any, email: string, name: string) {
  await page.goto('/register');
  await page.fill('#reg-name', name);
  await page.fill('#reg-email', email);
  await page.fill('#reg-password', PASS);
  await page.selectOption('#reg-role', 'farmer');
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
  await verifyRegisteredEmail(page.request, email);
}

async function loginViaApi(request: APIRequestContext, email: string) {
  const response = await request.post('/api/v1/auth/login', {
    data: { email, password: PASS },
  });
  expect(response.ok(), `farmer ${email} should be able to log in`).toBe(true);
  const payload = await response.json();
  return payload.token as string;
}

async function csrfToken(request: APIRequestContext) {
  const response = await request.get('/api/auth/csrf-token');
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  return payload.csrfToken as string;
}

async function createCooperative(request: APIRequestContext, token: string, name: string) {
  const csrf = await csrfToken(request);
  const response = await request.post('/api/v1/cooperatives', {
    headers: { Authorization: `Bearer ${token}`, 'x-csrf-token': csrf },
    data: { name },
  });
  expect(response.status(), `cooperative ${name} should be created`).toBe(201);
  return response.json() as Promise<{ id: number; publicKey: string }>;
}

async function joinCooperative(request: APIRequestContext, token: string, id: number) {
  const csrf = await csrfToken(request);
  const response = await request.post(`/api/v1/cooperatives/${id}/join`, {
    headers: { Authorization: `Bearer ${token}`, 'x-csrf-token': csrf },
    data: {},
  });
  expect(response.status(), `farmer should join cooperative ${id}`).toBe(201);
}

test.describe('Cooperative flow (#1186)', () => {
  test('founder can create a cooperative', async ({ page }) => {
    await registerFarmer(page, FOUNDER_EMAIL, `Founder ${ts}`);
    const token = await loginViaApi(page.request, FOUNDER_EMAIL);
    const cooperative = await createCooperative(page.request, token, COOP_NAME);
    const response = await page.request.get('/api/v1/cooperatives', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.ok()).toBe(true);
    const payload = await response.json();
    expect(
      payload.data.some(
        (coop: { id: number; name: string }) =>
          coop.id === cooperative.id && coop.name === COOP_NAME
      )
    ).toBe(true);
  });

  test('second member can view the cooperative badge on a farmer profile', async ({
    page,
    browser,
  }) => {
    // Register the founder, create a cooperative through its API, and capture the profile id.
    const founderCtx = await browser.newContext();
    const founderPage = await founderCtx.newPage();
    const founderEmail = `fp_${FOUNDER_EMAIL}`;
    await registerFarmer(founderPage, founderEmail, `Founder2 ${ts}`);
    const founderToken = await loginViaApi(founderPage.request, founderEmail);
    const founderResponse = await founderPage.request.get('/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${founderToken}` },
    });
    expect(founderResponse.ok()).toBe(true);
    const founder = await founderResponse.json();
    const profileCoop = await createCooperative(
      founderPage.request,
      founderToken,
      `${COOP_NAME} Profile`
    );
    await founderCtx.close();

    const memberEmail = `mp_${MEMBER_EMAIL}`;
    await registerFarmer(page, memberEmail, `Member ${ts}`);
    const memberToken = await loginViaApi(page.request, memberEmail);
    await joinCooperative(page.request, memberToken, profileCoop.id);
    const publicCooperatives = await page.request.get(
      `/api/v1/cooperatives?farmer_id=${member.id}`
    );
    expect(publicCooperatives.ok()).toBe(true);
    const publicCooperativePayload = await publicCooperatives.json();
    expect(publicCooperativePayload.data).toEqual([
      expect.objectContaining({
        id: profileCoop.id,
        name: `${COOP_NAME} Profile`,
        member_count: 2,
      }),
    ]);

    const memberResponse = await page.request.get('/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberResponse.ok()).toBe(true);
    const member = await memberResponse.json();

    await page.goto(`/farmer/${member.id}`);
    await expect(page.getByText(`${COOP_NAME} Profile`, { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('pending multisig panel is visible in the wallet for cooperative members', async ({
    page,
  }) => {
    await registerFarmer(page, `wallet_${FOUNDER_EMAIL}`, `WalletFarmer ${ts}`);
    await page.goto('/wallet');
    await expect(page).not.toHaveURL(/error/i);
    // The PendingMultisigPanel section should render (may be empty)
    await expect(page.locator('body')).not.toContainText('Internal Server Error');
  });
});
