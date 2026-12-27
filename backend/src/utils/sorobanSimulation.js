/**
 * utils/sorobanSimulation.js — Issue #414
 *
 * Turns a Soroban simulation response into the preview a user sees before
 * wallet signing. A preview always describes a *predicted* result. It never
 * says the call is confirmed on-chain.
 */

'use strict';

const crypto = require('crypto');

// A simulation result is only valid for a short window. Soroban state (and the
// wallet account) can change after this, so the client must simulate again.
const SIMULATION_TTL_MS = parseInt(
  process.env.SOROBAN_SIMULATION_TTL_MS || String(5 * 60 * 1000),
  10,
);

const MAX_DECODE_DEPTH = 2;
const MAX_STRING_LENGTH = 500;

/** Stable fingerprint of everything that changes the simulated call. */
function fingerprintSimulation({ contractId, method, args, walletAccount }) {
  const payload = JSON.stringify({
    contractId: String(contractId || ''),
    method: String(method || ''),
    args: Array.isArray(args) ? args : [],
    walletAccount: walletAccount ? String(walletAccount) : null,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Keep only plain, user-readable values. Anything deeper than MAX_DECODE_DEPTH
 * is reported as unsupported so the UI can tell the user to review the call in
 * a wallet instead of guessing at the meaning.
 */
function decodeSupportedValue(value, depth = 0) {
  if (value === null || value === undefined) return { supported: true, value: null };
  if (typeof value === 'boolean') return { supported: true, value };
  if (typeof value === 'number') return { supported: true, value };
  if (typeof value === 'bigint') return { supported: true, value: value.toString() };
  if (typeof value === 'string') {
    return {
      supported: true,
      value: value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…` : value,
    };
  }
  if (depth >= MAX_DECODE_DEPTH) return { supported: false, value: null };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { supported: false, value: null };
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const decoded = decodeSupportedValue(item, depth + 1);
      if (!decoded.supported) return { supported: false, value: null };
      out.push(decoded.value);
    }
    return { supported: true, value: out };
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      const decoded = decodeSupportedValue(item, depth + 1);
      if (!decoded.supported) return { supported: false, value: null };
      out[key] = decoded.value;
    }
    return { supported: true, value: out };
  }
  return { supported: false, value: null };
}

/**
 * Collect the signers the simulation says must authorize the call.
 * Falls back to the connected wallet account when the RPC response carries no
 * address-credential auth entries (for example a read-only call).
 */
function extractRequiredSigners(simulateResult, walletAccount) {
  const signers = new Set();

  const authEntries = simulateResult?.authEntries;
  if (Array.isArray(authEntries)) {
    for (const address of authEntries) {
      if (typeof address === 'string' && address.trim()) signers.add(address.trim());
    }
  }

  if (signers.size === 0 && walletAccount) signers.add(String(walletAccount).trim());

  return [...signers];
}

/**
 * Describe the user-visible operation from the method name and its arguments.
 */
function describeOperation(method, args) {
  const normalized = String(method || '').toLowerCase();
  const LABELS = {
    deposit: 'Deposit funds into escrow',
    release: 'Release escrow funds to the farmer',
    refund: 'Refund escrow funds to the buyer',
    dispute: 'Open a dispute on the escrow',
    resolve_dispute: 'Resolve the escrow dispute',
    transfer: 'Transfer tokens',
    mint: 'Mint reward tokens',
    claim: 'Claim accrued rewards',
    swap: 'Swap assets',
  };

  return {
    method,
    label: LABELS[normalized] || `Call contract method "${method}"`,
    args: Array.isArray(args) ? args : [],
  };
}

/**
 * Build a preview object from a raw simulation outcome.
 *
 * @param {object} params
 * @param {string} params.network
 * @param {string} params.contractId
 * @param {string} params.method
 * @param {Array}  params.args
 * @param {string} [params.walletAccount]
 * @param {{ success: boolean, fee?: string|null, result?: unknown, error?: string|null, authEntries?: string[], restoreRequired?: boolean }} params.simulation
 * @param {Date}   [params.now]
 */
function buildSimulationPreview({
  network,
  contractId,
  method,
  args = [],
  walletAccount = null,
  simulation,
  now = new Date(),
}) {
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SIMULATION_TTL_MS).toISOString();
  const fingerprint = fingerprintSimulation({ contractId, method, args, walletAccount });

  const base = {
    fingerprint,
    created_at: createdAt,
    expires_at: expiresAt,
    network: String(network || '').toLowerCase(),
    contract_id: contractId,
    method,
    wallet_account: walletAccount || null,
    operation: describeOperation(method, args),
    required_signers: [],
    fee_stroops: simulation?.fee || null,
    restore_required: Boolean(simulation?.restoreRequired),
    // A simulation is a prediction, never a settlement.
    confirmed_on_chain: false,
  };

  if (!simulation || !simulation.success) {
    return {
      ...base,
      success: false,
      signing_allowed: false,
      state_change: { supported: false, summary: null },
      error: (simulation && simulation.error) || 'Simulation failed',
      blocked: {
        reason: 'simulation_failed',
        message: (simulation && simulation.error) || 'The contract call simulation failed.',
        next_step:
          'Fix the contract or argument error, then run the simulation again before signing.',
      },
    };
  }

  const result = simulation.result;
  // Restore-required simulations return a metadata object; its return value is
  // still a prediction and cannot be trusted as a settled state change.
  const rawReturnValue =
    result && typeof result === 'object' && 'returnValue' in result ? result.returnValue : result;
  const decoded = decodeSupportedValue(rawReturnValue);

  return {
    ...base,
    success: true,
    signing_allowed: true,
    state_change: {
      supported: decoded.supported,
      summary: decoded.supported ? decoded.value : null,
      note: decoded.supported
        ? 'Predicted result of the call. It is not confirmed on-chain.'
        : 'The simulation returned a value this view cannot decode. Review the call in your wallet before signing.',
    },
    error: null,
    blocked: null,
  };
}

/**
 * Decide if a previously stored simulation can still authorize signing.
 * Any change to contract, method, args or wallet account invalidates it.
 */
function validateStoredSimulation(stored, { contractId, method, args, walletAccount, now = Date.now() }) {
  if (!stored) {
    return {
      valid: false,
      reason: 'simulation_missing',
      message: 'No simulation was found for this call.',
      next_step: 'Run the simulation again, then review the preview before signing.',
    };
  }

  if (!stored.success) {
    return {
      valid: false,
      reason: 'simulation_failed',
      message: stored.error || 'The last simulation failed.',
      next_step: 'Fix the error, then run the simulation again before signing.',
    };
  }

  const expiresAtMs = stored.expires_at ? Date.parse(stored.expires_at) : NaN;
  if (Number.isNaN(expiresAtMs) || expiresAtMs <= now) {
    return {
      valid: false,
      reason: 'simulation_expired',
      message: 'The simulation is out of date.',
      next_step: 'Run the simulation again so the preview matches current chain state.',
    };
  }

  const expected = fingerprintSimulation({ contractId, method, args, walletAccount });
  if (stored.fingerprint !== expected) {
    return {
      valid: false,
      reason: 'simulation_stale',
      message: 'The call details or wallet account changed after the simulation.',
      next_step: 'Run the simulation again for the current call and account.',
    };
  }

  return { valid: true, reason: null, message: null, next_step: null };
}

module.exports = {
  SIMULATION_TTL_MS,
  fingerprintSimulation,
  decodeSupportedValue,
  extractRequiredSigners,
  describeOperation,
  buildSimulationPreview,
  validateStoredSimulation,
};
