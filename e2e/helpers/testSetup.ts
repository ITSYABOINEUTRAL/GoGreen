import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';

export function getVerificationToken(email: string): string | undefined {
  const backendRequire = createRequire(path.resolve(process.cwd(), '../backend/package.json'));
  const Database = backendRequire('better-sqlite3');
  const db = new Database(path.resolve(process.cwd(), '../backend/market.db'), { readonly: true });
  try {
    const row = db.prepare(
      'SELECT email_verification_token FROM users WHERE lower(email) = ?'
    ).get(email.toLowerCase());
    return row?.email_verification_token;
  } finally {
    db.close();
  }
}

export async function verifyRegisteredEmail(request: APIRequestContext, email: string) {
  const token = getVerificationToken(email);
  expect(token, `registration must issue an email verification token for ${email}`).toBeTruthy();
  if (!token) throw new Error(`registration did not issue an email verification token for ${email}`);

  const response = await request.get(
    `/api/v1/auth/verify-email?token=${encodeURIComponent(token)}`
  );
  expect(response.ok(), `registered email ${email} must verify successfully`).toBe(true);
}

export async function dismissTestnetDisclaimer(page: Page) {
  const disclaimer = page.getByRole('dialog');
  await expect(disclaimer).toBeVisible({ timeout: 10_000 });
  await disclaimer.getByRole('button', { name: 'I Understand, Dismiss' }).click();
  await expect(disclaimer).toBeHidden();
}

export function getMarketplaceProductCard(page: Page, productName: string) {
  return page.locator('#product-grid > div').filter({ hasText: productName }).first();
}
