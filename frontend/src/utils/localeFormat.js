// Locale-aware display formatting for marketplace surfaces.
//
// These helpers are pure display functions in the style of money.js: each takes
// an explicit locale plus a value, returns a string, and never mutates or
// re-rounds the value it is handed. Amount arithmetic stays in money.js
// (stroops-based BigInt math); this module only localizes what the user sees.
// Invalid, missing or non-finite inputs yield documented safe fallbacks
// instead of throwing.

import { formatXlm, formatFiat } from './money.js';

// Documented safe fallbacks: quantities and currency fall back to '' (mirrors
// formatFiat in money.js), dates fall back to an em dash like the admin/order
// tables already render for missing timestamps.
const FALLBACK = '';
const DATE_FALLBACK = '—';

// Marketplace quantities are small decimal amounts (0.5 kg, 12.5 kg, 300
// units). Three fraction digits cover everything entered through the listing
// forms without trailing-zero noise.
const QUANTITY_MAX_FRACTION_DIGITS = 3;

// Stable options profile shared by every listing and order date so the UI
// renders one consistent date shape across surfaces.
const DATE_OPTIONS = { year: 'numeric', month: 'short', day: 'numeric' };

// Timestamp profile for surfaces that must keep the time-of-day (order event
// logs, wallet activity) while sharing the same date shape as formatDate.
const DATETIME_OPTIONS = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };

/**
 * Coerce a display input to a finite number without throwing.
 * Accepts numbers, numeric strings and BigInt (by decimal digits).
 * @param {unknown} value
 * @returns {number|null} finite number, or null when unusable
 */
function toFiniteNumber(value) {
  let num;
  try {
    num = typeof value === 'bigint' ? Number(value.toString()) : Number(value);
  } catch {
    return null;
  }
  return Number.isFinite(num) ? num : null;
}

/**
 * Format a marketplace quantity with locale digit grouping.
 * @param {number|string|bigint} value
 * @param {string} [locale]
 * @returns {string} grouped quantity digits, or '' for invalid input
 */
export function formatQuantity(value, locale) {
  const num = toFiniteNumber(value);
  if (num === null) return FALLBACK;
  const options = {
    minimumFractionDigits: 0,
    maximumFractionDigits: QUANTITY_MAX_FRACTION_DIGITS,
  };
  try {
    return new Intl.NumberFormat(locale || undefined, options).format(num);
  } catch {
    // Unknown locale tags throw RangeError; fall back to the runtime default.
    return new Intl.NumberFormat(undefined, options).format(num);
  }
}

/**
 * Format a quantity and append its unit label using the plain concatenation
 * convention already used across marketplace surfaces (e.g. "12.5 kg").
 * Falls back to the bare formatted quantity when the unit is missing/blank,
 * and to '' when the quantity itself is unusable.
 * @param {number|string|bigint} value
 * @param {string} [unit]
 * @param {string} [locale]
 * @returns {string}
 */
export function formatQuantityWithUnit(value, unit, locale) {
  const formatted = formatQuantity(value, locale);
  if (formatted === FALLBACK) return FALLBACK;
  const unitLabel = String(unit ?? '').trim();
  return unitLabel ? `${formatted} ${unitLabel}` : formatted;
}

/**
 * Format a listing or order date for the given locale with the shared
 * stable options profile. Invalid, null or undefined inputs return the
 * documented fallback '\u2014'; the function never throws.
 * @param {Date|string|number} value
 * @param {string} [locale]
 * @returns {string}
 */
export function formatDate(value, locale) {
  if (value === null || value === undefined) return DATE_FALLBACK;
  let date;
  try {
    date = value instanceof Date ? value : new Date(value);
  } catch {
    return DATE_FALLBACK;
  }
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return DATE_FALLBACK;
  try {
    return new Intl.DateTimeFormat(locale || undefined, DATE_OPTIONS).format(date);
  } catch {
    // Unknown locale tags throw RangeError; fall back to the runtime default.
    return new Intl.DateTimeFormat(undefined, DATE_OPTIONS).format(date);
  }
}

/**
 * Format a timestamp (date plus time-of-day) for the given locale using the
 * shared stable profile. Invalid, null or undefined inputs return the
 * documented fallback '\u2014'; the function never throws and never mutates
 * the input Date. Added because order-event and wallet-activity surfaces
 * previously rendered raw `toLocaleString()` timestamps that would otherwise
 * lose the time-of-day when moved to formatDate.
 * @param {Date|string|number} value
 * @param {string} [locale]
 * @returns {string}
 */
export function formatDateTime(value, locale) {
  if (value === null || value === undefined) return DATE_FALLBACK;
  let date;
  try {
    date = value instanceof Date ? value : new Date(value);
  } catch {
    return DATE_FALLBACK;
  }
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return DATE_FALLBACK;
  try {
    return new Intl.DateTimeFormat(locale || undefined, DATETIME_OPTIONS).format(date);
  } catch {
    // Unknown locale tags throw RangeError; fall back to the runtime default.
    return new Intl.DateTimeFormat(undefined, DATETIME_OPTIONS).format(date);
  }
}

/**
 * Format an amount for display in the active locale. XLM rendering delegates
 * to the stroops-based formatXlm in money.js (BigInt inputs are stroops,
 * exactly as formatXlm treats them) and fiat rendering delegates to
 * formatFiat; the amount is never recomputed, rounded or rewritten beyond
 * what those helpers already do. Invalid input returns ''.
 * @param {number|string|bigint} value
 * @param {string} [locale]
 * @param {string} [currency] defaults to 'XLM'
 * @returns {string}
 */
export function formatCurrencyForLocale(value, locale, currency = 'XLM') {
  const code = String(currency || 'XLM');
  try {
    if (code.toLowerCase() === 'xlm') return formatXlm(value, locale);
    return formatFiat(value, locale, code);
  } catch {
    // money.js throws on malformed amounts; display surfaces show '' instead.
    return FALLBACK;
  }
}
