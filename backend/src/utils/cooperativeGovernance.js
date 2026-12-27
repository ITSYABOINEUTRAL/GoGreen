/**
 * utils/cooperativeGovernance.js — Issue #415
 *
 * Shared validation and policy preview logic for cooperative treasury signers
 * and approval thresholds. The backend mirrors the on-chain
 * `cooperative-governance` contract rules.
 */

'use strict';

const MAX_SIGNERS = 20;

const REASONS = {
  OK: 0,
  EMPTY_SIGNER_SET: 4,
  DUPLICATE_SIGNER: 5,
  INVALID_THRESHOLD: 6,
  THRESHOLD_EXCEEDS_SIGNERS: 7,
  SIGNER_LIMIT_EXCEEDED: 8,
};

const REASON_MESSAGES = {
  [REASONS.EMPTY_SIGNER_SET]: 'Add at least one signer. An empty signer set cannot approve or recover treasury actions.',
  [REASONS.DUPLICATE_SIGNER]: 'Each signer address must appear only once.',
  [REASONS.INVALID_THRESHOLD]: 'Required approvals must be at least 1.',
  [REASONS.THRESHOLD_EXCEEDS_SIGNERS]: 'Required approvals cannot exceed the active signer count.',
  [REASONS.SIGNER_LIMIT_EXCEEDED]: `A policy can have at most ${MAX_SIGNERS} signers.`,
};

function normalizeSigners(signers) {
  if (!Array.isArray(signers)) return null;
  const out = [];
  for (const signer of signers) {
    if (typeof signer !== 'string' || !signer.trim()) return null;
    out.push(signer.trim());
  }
  return out;
}

function validatePolicy(signers, threshold) {
  const normalized = normalizeSigners(signers);
  if (normalized === null) {
    return { valid: false, reason_code: REASONS.EMPTY_SIGNER_SET, reason: 'invalid_signers' };
  }
  if (normalized.length === 0) {
    return { valid: false, reason_code: REASONS.EMPTY_SIGNER_SET, reason: 'empty_signer_set' };
  }
  if (normalized.length > MAX_SIGNERS) {
    return { valid: false, reason_code: REASONS.SIGNER_LIMIT_EXCEEDED, reason: 'signer_limit_exceeded' };
  }
  if (!Number.isInteger(threshold)) {
    return { valid: false, reason_code: REASONS.INVALID_THRESHOLD, reason: 'invalid_threshold' };
  }
  if (threshold < 1) {
    return { valid: false, reason_code: REASONS.INVALID_THRESHOLD, reason: 'invalid_threshold' };
  }
  if (new Set(normalized).size !== normalized.length) {
    return { valid: false, reason_code: REASONS.DUPLICATE_SIGNER, reason: 'duplicate_signer' };
  }
  if (threshold > normalized.length) {
    return {
      valid: false,
      reason_code: REASONS.THRESHOLD_EXCEEDS_SIGNERS,
      reason: 'threshold_exceeds_signers',
    };
  }
  return { valid: true, reason_code: REASONS.OK, reason: null, signers: normalized };
}

/**
 * Build a UI/API preview of a proposed policy.
 *
 * @param {{ signers: string[], threshold: number, currentLedger?: number }} params
 */
function buildPolicyPreview({ signers = [], threshold, currentLedger = 0 }) {
  const check = validatePolicy(signers, threshold);
  const list = normalizeSigners(signers) || [];
  return {
    signers: list,
    signer_count: list.length,
    required_approvals: Number.isInteger(threshold) ? threshold : 0,
    effective_ledger: Number(currentLedger || 0) + 1,
    valid: check.valid,
    reason_code: check.reason_code,
    reason: check.reason,
    errors: check.valid ? [] : [REASON_MESSAGES[check.reason_code]],
  };
}

module.exports = {
  MAX_SIGNERS,
  REASONS,
  REASON_MESSAGES,
  normalizeSigners,
  validatePolicy,
  buildPolicyPreview,
};
