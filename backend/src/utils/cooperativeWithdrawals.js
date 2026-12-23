/**
 * utils/cooperativeWithdrawals.js — Issue #416
 *
 * Validation and canonical proposal hashing for cooperative treasury
 * withdrawals. Approvals are bound to `canonicalProposalHash`, so changing the
 * destination, asset, amount or expiration produces a different hash and
 * invalidates earlier approvals.
 */

'use strict';

const crypto = require('crypto');

const DEFAULT_EXPIRY_MS = 24 * 60 * 60 * 1000;
const SUPPORTED_EXECUTION_ASSETS = ['XLM'];

function normalizeAsset(asset) {
  if (typeof asset !== 'string' || !asset.trim()) return 'XLM';
  return asset.trim().toUpperCase();
}

function normalizeAmount(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;
  return Number(value.toFixed(7));
}

function normalizeExpiresAt(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') {
    return new Date(now + DEFAULT_EXPIRY_MS).toISOString();
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/**
 * Deterministic SHA-256 hex hash over the canonical proposal fields.
 */
function canonicalProposalHash({ destination, asset, amount, expires_at }) {
  const payload = JSON.stringify({
    destination: String(destination || '').trim(),
    asset: normalizeAsset(asset),
    amount: normalizeAmount(amount),
    expires_at: new Date(expires_at).toISOString(),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Validate and normalize withdrawal proposal details.
 */
function validateWithdrawal(input = {}, { now = Date.now() } = {}) {
  const errors = [];
  const destination = typeof input.destination === 'string' ? input.destination.trim() : '';
  if (!destination) errors.push('destination is required');
  if (destination.length > 128) errors.push('destination is too long');

  const asset = normalizeAsset(input.asset);
  if (!asset || asset.length > 16) errors.push('asset is invalid');

  const amount = normalizeAmount(input.amount);
  if (amount === null || amount <= 0) errors.push('amount must be a positive number');

  const expires_at = normalizeExpiresAt(input.expires_at, now);
  if (!expires_at) {
    errors.push('expires_at must be a valid date');
  } else if (Date.parse(expires_at) <= now) {
    errors.push('expires_at must be in the future');
  }

  if (errors.length > 0) {
    return { valid: false, errors, normalized: null };
  }

  return {
    valid: true,
    errors: [],
    normalized: { destination, asset, amount, expires_at },
  };
}

function isExpired(expiresAt, now = Date.now()) {
  const ms = Date.parse(expiresAt);
  return !Number.isNaN(ms) && ms <= now;
}

module.exports = {
  DEFAULT_EXPIRY_MS,
  SUPPORTED_EXECUTION_ASSETS,
  normalizeAsset,
  normalizeAmount,
  normalizeExpiresAt,
  canonicalProposalHash,
  validateWithdrawal,
  isExpired,
};
