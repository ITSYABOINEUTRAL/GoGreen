/**
 * services/contractSimulation.js — Issue #414
 *
 * Simulates a Soroban contract call through the configured RPC and turns the
 * outcome into the preview a user reviews before wallet signing.
 *
 * The stored row is only ever a prediction. `confirmed_on_chain` is always 0
 * and the preview never claims that a simulated call settled on-chain.
 */

'use strict';

const db = require('../db/schema');
const { simulateContractCall } = require('../utils/stellar');
const {
  buildSimulationPreview,
  validateStoredSimulation,
  extractRequiredSigners,
} = require('../utils/sorobanSimulation');

const MAX_ARGS_BYTES = 65535;
const CONTRACT_ID_RE = /^[A-Z2-7]{56}$|^[0-9a-fA-F]{64}$/;
const SUPPORTED_NETWORKS = ['testnet', 'mainnet'];

function serviceError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function validateSimulationInput({ contractId, method, args, network }) {
  if (typeof contractId !== 'string' || !CONTRACT_ID_RE.test(contractId)) {
    throw serviceError(400, 'invalid_contract_id', 'Invalid contractId format (base32 or hex expected)');
  }
  if (typeof method !== 'string' || !method.trim()) {
    throw serviceError(400, 'invalid_body', 'method is required');
  }
  if (args !== undefined && !Array.isArray(args)) {
    throw serviceError(400, 'invalid_body', 'args must be an array');
  }
  if (args !== undefined && JSON.stringify(args).length > MAX_ARGS_BYTES) {
    throw serviceError(400, 'args_too_large', `args must not exceed ${MAX_ARGS_BYTES} bytes when serialized`);
  }
  if (network !== undefined && !SUPPORTED_NETWORKS.includes(String(network).toLowerCase())) {
    throw serviceError(400, 'invalid_network', 'network must be testnet or mainnet');
  }
}

function resolveNetwork(network) {
  return String(network || process.env.STELLAR_NETWORK || 'testnet').toLowerCase();
}

/**
 * Simulate a call and persist the preview.
 *
 * @returns {Promise<object>} preview + simulation_id
 */
async function createSimulation({ userId, network, contractId, method, args = [], walletAccount = null }) {
  validateSimulationInput({ contractId, method, args, network });
  const activeNetwork = resolveNetwork(network);

  const { rows } = await db.query(
    'SELECT contract_id, network FROM contracts_registry WHERE contract_id = $1',
    [contractId],
  );
  if (!rows[0] || String(rows[0].network).toLowerCase() !== activeNetwork) {
    throw serviceError(404, 'contract_not_found', 'Contract not found for this network');
  }

  let rawSimulation;
  try {
    rawSimulation = await simulateContractCall(contractId, method.trim(), args);
  } catch (error) {
    if (error.code === 'simulation_source_unconfigured') {
      throw serviceError(503, error.code, error.message);
    }
    if (error.code === 'simulation_source_not_found') {
      throw serviceError(502, error.code, error.message);
    }
    if (error.code === 'invalid_arg') {
      throw serviceError(400, error.code, error.message);
    }
    if (error.code === 'sdk_incompatible') {
      throw serviceError(500, error.code, error.message);
    }
    rawSimulation = { success: false, fee: null, result: null, error: error.message || 'Simulation failed' };
  }

  const simulation = {
    success: Boolean(rawSimulation && rawSimulation.success),
    fee: rawSimulation ? rawSimulation.fee : null,
    result: rawSimulation ? rawSimulation.result : null,
    error: rawSimulation ? rawSimulation.error : 'Simulation failed',
    authEntries: rawSimulation && Array.isArray(rawSimulation.authEntries) ? rawSimulation.authEntries : [],
    restoreRequired: Boolean(rawSimulation && rawSimulation.restoreRequired),
  };

  const requiredSigners = extractRequiredSigners(simulation, walletAccount);
  const preview = buildSimulationPreview({
    network: activeNetwork,
    contractId,
    method: method.trim(),
    args,
    walletAccount: walletAccount || null,
    simulation: { ...simulation, authEntries: requiredSigners.length ? simulation.authEntries : [] },
  });
  preview.required_signers = requiredSigners;

  const insert = await db.query(
    `INSERT INTO contract_simulations
       (fingerprint, contract_id, network, method, args, wallet_account, user_id,
        required_signers, success, error, confirmed_on_chain, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11, $12)
     RETURNING id`,
    [
      preview.fingerprint,
      contractId,
      activeNetwork,
      method.trim(),
      JSON.stringify(args),
      walletAccount || null,
      userId || null,
      JSON.stringify(requiredSigners),
      preview.success ? 1 : 0,
      preview.error || null,
      preview.created_at,
      preview.expires_at,
    ],
  );

  const simulationId = insert && insert.rows && insert.rows[0] ? insert.rows[0].id : null;

  return {
    ...preview,
    simulation_id: simulationId,
    confirmed_on_chain: false,
  };
}

/**
 * Validate a stored simulation immediately before signing.
 *
 * Any change to contract, method, args or wallet account invalidates the
 * stored simulation. Expired or failed simulations also block signing.
 */
async function validateSimulation({
  simulationId,
  userId,
  contractId,
  method,
  args,
  walletAccount,
  now = Date.now(),
}) {
  const id = Number.parseInt(simulationId, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return {
      valid: false,
      signing_allowed: false,
      reason: 'simulation_missing',
      message: 'A valid simulation reference is required before signing.',
      next_step: 'Run the simulation again, then review the preview before signing.',
      confirmed_on_chain: false,
    };
  }

  const { rows } = await db.query(
    'SELECT * FROM contract_simulations WHERE id = $1 AND user_id = $2',
    [id, userId || null],
  );
  const row = rows[0];
  if (!row) {
    return {
      valid: false,
      signing_allowed: false,
      reason: 'simulation_missing',
      message: 'No simulation was found for this call.',
      next_step: 'Run the simulation again, then review the preview before signing.',
      confirmed_on_chain: false,
    };
  }

  let storedArgs = [];
  try {
    storedArgs = JSON.parse(row.args || '[]');
  } catch {
    storedArgs = [];
  }

  const stored = {
    success: Boolean(Number(row.success)),
    error: row.error,
    expires_at: row.expires_at,
    fingerprint: row.fingerprint,
  };

  const check = validateStoredSimulation(stored, {
    contractId: contractId !== undefined ? contractId : row.contract_id,
    method: method !== undefined ? method : row.method,
    args: args !== undefined ? args : storedArgs,
    walletAccount: walletAccount !== undefined ? walletAccount : row.wallet_account,
    now,
  });

  return {
    ...check,
    valid: check.valid,
    signing_allowed: check.valid,
    simulation_id: row.id,
    fingerprint: row.fingerprint,
    expires_at: row.expires_at,
    confirmed_on_chain: false,
  };
}

module.exports = {
  createSimulation,
  validateSimulation,
  validateSimulationInput,
  resolveNetwork,
  MAX_ARGS_BYTES,
  SUPPORTED_NETWORKS,
};
