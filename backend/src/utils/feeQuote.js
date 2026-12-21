/**
 * utils/feeQuote.js
 *
 * Server-side, versioned, immutable fee quotes.
 *
 * A quote captures the exact line items, currency and expiry the buyer was
 * shown at checkout. Payment attempts must reference the quote id they
 * accepted; expired or altered quotes are rejected before payment preparation.
 */

const crypto = require('crypto');

const QUOTE_VERSION = 1;
const DEFAULT_TTL_SECONDS = parseInt(process.env.FEE_QUOTE_TTL_SECONDS || '900', 10);

function round7(n) {
  return parseFloat(Number(n).toFixed(7));
}

/**
 * Deterministic digest of the quote's economic content. Any change to line
 * items, currency or total changes the digest, so an altered quote is detected
 * even if the stored row is tampered with.
 */
function computeDigest({ line_items, currency, total, expires_at }) {
  const canonical = JSON.stringify({
    v: QUOTE_VERSION,
    currency,
    total: round7(total),
    expires_at: new Date(expires_at).toISOString(),
    line_items: (line_items || []).map((li) => ({
      label: li.label,
      quantity: li.quantity,
      unit_price: round7(li.unit_price),
      amount: round7(li.amount),
    })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function buildLineItems({ subtotal, discount, bundleDiscount, platformFee, currency }) {
  const items = [
    { label: 'subtotal', quantity: 1, unit_price: round7(subtotal), amount: round7(subtotal) },
  ];
  if (discount) {
    items.push({ label: 'coupon_discount', quantity: 1, unit_price: round7(-discount), amount: round7(-discount) });
  }
  if (bundleDiscount) {
    items.push({ label: 'bundle_discount', quantity: 1, unit_price: round7(-bundleDiscount), amount: round7(-bundleDiscount) });
  }
  if (platformFee) {
    items.push({ label: 'platform_fee', quantity: 1, unit_price: round7(platformFee), amount: round7(platformFee) });
  }
  return items.map((li) => ({ ...li, currency }));
}

/**
 * Persist an immutable quote and return it.
 */
async function createQuote(db, { userId, currency = 'XLM', lineItems, total, ttlSeconds }) {
  const expiresAt = new Date(Date.now() + (ttlSeconds || DEFAULT_TTL_SECONDS) * 1000).toISOString();
  const digest = computeDigest({ line_items: lineItems, currency, total, expires_at: expiresAt });
  const { rows } = await db.query(
    `INSERT INTO fee_quotes (user_id, version, currency, line_items, total, expires_at, digest)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, expires_at`,
    [userId, QUOTE_VERSION, currency, JSON.stringify(lineItems), round7(total), expiresAt, digest]
  );
  return {
    quote_id: rows[0].id,
    version: QUOTE_VERSION,
    currency,
    line_items: lineItems,
    total: round7(total),
    expires_at: rows[0].expires_at,
    digest,
  };
}

/**
 * Load and validate a quote for a payment attempt.
 * Returns { ok: true, quote } or { ok: false, code, message }.
 */
async function validateQuote(db, { quoteId, userId, expectedTotal }) {
  if (!quoteId) {
    return { ok: false, code: 'quote_required', message: 'A fee quote is required to place an order' };
  }
  const { rows } = await db.query('SELECT * FROM fee_quotes WHERE id = $1', [quoteId]);
  const quote = rows[0];
  if (!quote) return { ok: false, code: 'quote_not_found', message: 'Fee quote not found' };
  if (String(quote.user_id) !== String(userId)) {
    return { ok: false, code: 'quote_forbidden', message: 'Fee quote belongs to another buyer' };
  }
  if (new Date(quote.expires_at).getTime() <= Date.now()) {
    return { ok: false, code: 'quote_expired', message: 'Fee quote has expired; request a fresh quote' };
  }
  const lineItems = typeof quote.line_items === 'string' ? JSON.parse(quote.line_items) : quote.line_items;
  const digest = computeDigest({
    line_items: lineItems,
    currency: quote.currency,
    total: quote.total,
    expires_at: quote.expires_at,
  });
  if (digest !== quote.digest) {
    return { ok: false, code: 'quote_altered', message: 'Fee quote has been altered; request a fresh quote' };
  }
  if (expectedTotal != null && round7(expectedTotal) !== round7(quote.total)) {
    return { ok: false, code: 'quote_total_mismatch', message: 'Order total does not match the accepted quote' };
  }
  return { ok: true, quote: { ...quote, line_items: lineItems } };
}

module.exports = { QUOTE_VERSION, computeDigest, buildLineItems, createQuote, validateQuote };
