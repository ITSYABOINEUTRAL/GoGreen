/**
 * services/contractVersionStatus.js — Issue #412
 *
 * Builds the admin "deployed contract versions" report.
 *
 * Sources of truth (read-only):
 *   - contracts/deploy-manifest.json  (see docs/DEPLOYMENT_MANIFEST.md)
 *   - contracts_registry              (what the backend is configured to use)
 *   - contracts/scripts/verification-results.log
 *                                     (written by contracts/scripts/verify-deployment.sh)
 *
 * Nothing here touches signing material. The manifest is whitelisted to the
 * fields the admin view needs, so a secret accidentally added to the file can
 * never reach an API response.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../logger');

const REPO_ROOT = path.join(__dirname, '../../..');

const DEFAULT_MANIFEST_PATH = path.join(REPO_ROOT, 'contracts/deploy-manifest.json');
const DEFAULT_VERIFICATION_LOG = path.join(
  REPO_ROOT,
  'contracts/scripts/verification-results.log',
);

// A hash check older than this is reported as stale.
const STALE_AFTER_MS = parseInt(
  process.env.CONTRACT_VERSION_STALE_AFTER_MS || String(7 * 24 * 60 * 60 * 1000),
  10,
);

const SUPPORT_REF_PREFIX = 'GG-CONTRACT-VERIFY';

// Only these manifest fields may leave the backend.
const PUBLIC_MANIFEST_FIELDS = [
  'contract_name',
  'contract_id',
  'artifact_hash',
  'release_version',
  'deployment_ledger',
  'deployed_at',
];

function getManifestPath() {
  return process.env.DEPLOYMENT_MANIFEST_PATH || DEFAULT_MANIFEST_PATH;
}

function getVerificationLogPath() {
  return process.env.CONTRACT_VERIFICATION_LOG || DEFAULT_VERIFICATION_LOG;
}

/** Strip `sha256:` / `0x` prefixes and normalise case for comparison. */
function normalizeHash(value) {
  if (!value) return null;
  return String(value)
    .trim()
    .replace(/^sha256:/i, '')
    .replace(/^0x/i, '')
    .toLowerCase();
}

function normalizeContractId(value) {
  return value ? String(value).trim() : null;
}

/**
 * Flatten a manifest into a list of entries.
 *
 * Accepted shapes (docs/DEPLOYMENT_MANIFEST.md documents the first):
 *   { "testnet": { ...one contract... }, "mainnet": { ... } }
 *   { "testnet": [ { ... }, { ... } ], "mainnet": [ ... ] }
 *   { "contracts": [ { network: "testnet", ... } ] }
 */
function flattenManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return [];

  const entries = [];

  if (Array.isArray(manifest.contracts)) {
    for (const item of manifest.contracts) {
      if (!item || typeof item !== 'object') continue;
      entries.push({ ...item, network: item.network || 'unknown' });
    }
    return entries;
  }

  for (const [network, value] of Object.entries(manifest)) {
    if (!value || typeof value !== 'object') continue;
    const list = Array.isArray(value) ? value : [value];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      entries.push({ ...item, network: item.network || network });
    }
  }

  return entries;
}

/** Read and parse the manifest. Never throws. */
function loadDeploymentManifest(manifestPath = getManifestPath()) {
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    return {
      available: false,
      path: manifestPath,
      reason: error.code === 'ENOENT' ? 'manifest_missing' : 'manifest_unreadable',
      message:
        error.code === 'ENOENT'
          ? `Deployment manifest not found at ${manifestPath}.`
          : `Deployment manifest could not be read: ${error.message}`,
      entries: [],
      updatedAt: null,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      available: false,
      path: manifestPath,
      reason: 'manifest_invalid_json',
      message: `Deployment manifest is not valid JSON: ${error.message}`,
      entries: [],
      updatedAt: null,
    };
  }

  let updatedAt = null;
  try {
    updatedAt = fs.statSync(manifestPath).mtime.toISOString();
  } catch {
    // mtime is informational only
  }

  return {
    available: true,
    path: manifestPath,
    reason: null,
    message: null,
    entries: flattenManifest(parsed),
    updatedAt,
  };
}

/**
 * Parse verification-results.log lines written by verify-deployment.sh:
 *   2026-03-01T10:00:00Z network=testnet contract=C... version=1.2.0 status=PASS
 */
function parseVerificationLog(logPath = getVerificationLogPath()) {
  let raw;
  try {
    raw = fs.readFileSync(logPath, 'utf8');
  } catch {
    return { available: false, path: logPath, checks: [] };
  }

  const checks = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const parts = trimmed.split(/\s+/);
    const timestamp = parts.shift();
    if (!timestamp || Number.isNaN(Date.parse(timestamp))) continue;

    const fields = {};
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      fields[part.slice(0, idx)] = part.slice(idx + 1);
    }
    if (!fields.network || !fields.contract) continue;

    checks.push({
      checkedAt: new Date(timestamp).toISOString(),
      network: fields.network.toLowerCase(),
      contractId: normalizeContractId(fields.contract),
      version: fields.version || null,
      status: (fields.status || '').toUpperCase() === 'PASS' ? 'pass' : 'fail',
    });
  }

  return { available: true, path: logPath, checks };
}

function latestCheckFor(checks, network, contractId) {
  const net = String(network || '').toLowerCase();
  const id = normalizeContractId(contractId);
  let latest = null;
  for (const check of checks) {
    if (check.network !== net) continue;
    if (id && check.contractId !== id) continue;
    if (!latest || Date.parse(check.checkedAt) > Date.parse(latest.checkedAt)) {
      latest = check;
    }
  }
  return latest;
}

function supportReference(entry) {
  const slug = String(entry.contract_name || entry.contract_id || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${SUPPORT_REF_PREFIX}-${slug}`;
}

/** Compare the manifest hash with the registered hash. */
function compareHashes(expected, registered) {
  const a = normalizeHash(expected);
  const b = normalizeHash(registered);

  if (!a) return { status: 'unknown', reason: 'Manifest has no artifact_hash.' };
  if (!b) return { status: 'unknown', reason: 'Registry has no wasm hash recorded.' };
  if (a === b) return { status: 'match', reason: null };
  return { status: 'mismatch', reason: 'Registry wasm hash differs from the manifest artifact hash.' };
}

function pickPublicFields(entry) {
  const out = {};
  for (const field of PUBLIC_MANIFEST_FIELDS) {
    if (entry[field] !== undefined) out[field] = entry[field];
  }
  return out;
}

function buildEntry(manifestEntry, registryById, checks, network) {
  const contractId = normalizeContractId(manifestEntry.contract_id);
  const publicFields = pickPublicFields(manifestEntry);
  const registryRow = contractId ? registryById.get(contractId) || null : null;

  const comparison = compareHashes(
    manifestEntry.artifact_hash,
    registryRow ? registryRow.wasm_hash : null,
  );

  const latestCheck = latestCheckFor(checks, manifestEntry.network || network, contractId);
  const lastCheckedAt = latestCheck ? latestCheck.checkedAt : null;
  const age = lastCheckedAt ? Date.now() - Date.parse(lastCheckedAt) : null;
  const stale = age === null || age > STALE_AFTER_MS;

  const warnings = [];

  if (!contractId) {
    warnings.push({
      type: 'missing_contract_id',
      severity: 'critical',
      message: 'Manifest entry has no contract_id.',
    });
  }

  if (comparison.status === 'mismatch') {
    warnings.push({
      type: 'manifest_mismatch',
      severity: 'warning',
      message: comparison.reason,
      support_reference: supportReference(manifestEntry),
    });
  }

  if (!registryRow) {
    warnings.push({
      type: 'not_registered',
      severity: 'warning',
      message: 'Contract is in the deployment manifest but not in contracts_registry.',
      support_reference: supportReference(manifestEntry),
    });
  }

  if (contractId && registryRow && registryRow.network !== (manifestEntry.network || network)) {
    warnings.push({
      type: 'network_mismatch',
      severity: 'warning',
      message: `Registry network "${registryRow.network}" differs from manifest network "${manifestEntry.network || network}".`,
      support_reference: supportReference(manifestEntry),
    });
  }

  if (!lastCheckedAt) {
    warnings.push({
      type: 'never_checked',
      severity: 'info',
      message: 'No hash verification record was found for this contract.',
      support_reference: supportReference(manifestEntry),
    });
  } else if (stale) {
    warnings.push({
      type: 'stale_check',
      severity: 'warning',
      message: `Last hash check was ${lastCheckedAt}. Re-run contracts/scripts/verify-deployment.sh.`,
      support_reference: supportReference(manifestEntry),
    });
  }

  return {
    ...publicFields,
    contract_name: manifestEntry.contract_name || (registryRow && registryRow.name) || null,
    contract_id: contractId,
    network: manifestEntry.network || network,
    release_version: manifestEntry.release_version || null,
    artifact_hash: {
      expected: manifestEntry.artifact_hash || null,
      registered: registryRow ? registryRow.wasm_hash || null : null,
      status: comparison.status,
    },
    registered: Boolean(registryRow),
    registry_type: registryRow ? registryRow.type : null,
    last_checked_at: lastCheckedAt,
    last_check_status: latestCheck ? latestCheck.status : null,
    stale,
    warnings,
  };
}

/**
 * Build the full report.
 *
 * @param {object} options
 * @param {object} options.db            db adapter (required)
 * @param {string} [options.network]     defaults to the active STELLAR_NETWORK
 * @param {string} [options.manifestPath]
 * @param {string} [options.verificationLogPath]
 */
async function getContractVersionReport({
  db,
  network,
  manifestPath = getManifestPath(),
  verificationLogPath = getVerificationLogPath(),
} = {}) {
  const activeNetwork = String(
    network || process.env.STELLAR_NETWORK || 'testnet',
  ).toLowerCase();

  const manifest = loadDeploymentManifest(manifestPath);
  const verification = parseVerificationLog(verificationLogPath);

  let registryRows = [];
  try {
    const result = await db.query(
      `SELECT contract_id, name, type, network, wasm_hash, deployed_at
       FROM contracts_registry`,
    );
    registryRows = (result && result.rows) || [];
  } catch (error) {
    logger.warn('[contractVersionStatus] Could not read contracts_registry', {
      error: error.message,
    });
  }

  const registryById = new Map(
    registryRows.map((row) => [normalizeContractId(row.contract_id), row]),
  );

  const contracts = manifest.entries.map((entry) =>
    buildEntry(entry, registryById, verification.checks, activeNetwork),
  );

  // Registered but not in the manifest: the backend may be configured to use a
  // contract the deployment manifest does not describe.
  const manifestIds = new Set(contracts.map((c) => c.contract_id).filter(Boolean));
  const unmanaged = registryRows
    .filter((row) => !manifestIds.has(normalizeContractId(row.contract_id)))
    .map((row) => ({
      contract_id: row.contract_id,
      name: row.name,
      type: row.type,
      network: row.network,
      artifact_hash: {
        expected: null,
        registered: row.wasm_hash || null,
        status: 'unknown',
      },
      last_checked_at: null,
      last_check_status: null,
      stale: true,
      warnings: [
        {
          type: 'not_in_manifest',
          severity: 'info',
          message: 'Registered contract is not described by the deployment manifest.',
          support_reference: supportReference({ contract_id: row.contract_id, contract_name: row.name }),
        },
      ],
    }));

  const warnings = [];
  if (!manifest.available) {
    warnings.push({
      type: manifest.reason,
      severity: 'warning',
      message: manifest.message,
      support_reference: `${SUPPORT_REF_PREFIX}-manifest`,
    });
  }
  for (const contract of contracts) {
    for (const warning of contract.warnings) {
      if (warning.severity === 'critical' || warning.type === 'manifest_mismatch') {
        warnings.push({ contract_id: contract.contract_id, ...warning });
      }
    }
  }

  return {
    network: activeNetwork,
    generated_at: new Date().toISOString(),
    stale_after_ms: STALE_AFTER_MS,
    manifest: {
      path: manifest.path,
      available: manifest.available,
      reason: manifest.reason,
      updated_at: manifest.updatedAt,
    },
    verification: {
      log_path: verification.path,
      available: verification.available,
      records: verification.checks.length,
    },
    contracts,
    unmanaged_contracts: unmanaged,
    warnings,
  };
}

module.exports = {
  getContractVersionReport,
  loadDeploymentManifest,
  parseVerificationLog,
  compareHashes,
  normalizeHash,
  flattenManifest,
  getManifestPath,
  getVerificationLogPath,
  SUPPORT_REF_PREFIX,
  STALE_AFTER_MS,
};
