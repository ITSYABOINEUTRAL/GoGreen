/**
 * Carbon offset retirement certificates (#422).
 *
 * A certificate can only be built from a confirmed on-chain record that has
 * been retired. The public payload holds no buyer data: no name, email,
 * address, price or payment reference.
 */

const crypto = require('crypto');
const logger = require('../logger');
const dbModule = require('../db/schema');
const db = dbModule.db || dbModule;
const {
  getCarbonOffset,
  getCarbonRetirement,
  retireCarbonOffset,
} = require('../utils/stellar-contracts');

const STATUS_ISSUED = 'issued';

/** A certificate error that maps to an HTTP status and a machine code. */
class CertificateError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = 'CertificateError';
    this.code = code;
    this.status = status;
  }
}

function newReference() {
  return `GGC-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

/** Hash the public fields so a verifier can detect a changed certificate. */
function computeContentHash({ reference, projectName, kgCo2, methodologyVersion, retirementTxHash, retiredAt }) {
  const canonical = [
    'gg-carbon-cert-v1',
    reference,
    projectName,
    Number(kgCo2).toFixed(2),
    methodologyVersion,
    retirementTxHash,
    retiredAt ? new Date(retiredAt).toISOString() : '',
  ].join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function publicCertificate(row) {
  const base = process.env.FRONTEND_URL || process.env.FRONTEND_ORIGIN || '';
  return {
    reference: row.reference,
    project: row.project_name,
    quantityKgCo2: Number(row.kg_co2),
    methodology: row.methodology_version,
    retirementTxHash: row.retirement_tx_hash,
    offsetTxHash: row.offset_tx_hash || null,
    retiredAt: row.retired_at,
    issuedAt: row.issued_at,
    contentHash: row.content_hash,
    status: row.status || STATUS_ISSUED,
    issuer: 'GoGreen',
    certificateUrl: `${base}/certificates/${row.reference}`,
    verificationUrl: `${base}/certificates/${row.reference}`,
    verifyEndpoint: `/api/certificates/${row.reference}/verify`,
  };
}

function normaliseRetiredAt(retirement) {
  const value = retirement?.retired_at ?? retirement?.retiredAt;
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.includes('-')) return value;
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return null;
  return new Date(seconds * 1000).toISOString();
}

function normaliseString(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch {
    return '';
  }
}

async function findCertificate(reference) {
  const { rows } = await db.query(
    'SELECT * FROM carbon_offset_certificates WHERE reference = $1',
    [reference]
  );
  return rows[0] || null;
}

async function findCertificateByOrder(orderId) {
  const { rows } = await db.query(
    'SELECT * FROM carbon_offset_certificates WHERE order_id = $1',
    [orderId]
  );
  return rows[0] || null;
}

/**
 * Issue (or return) the certificate for an order.
 *
 * The offset must already be recorded on-chain and confirmed. If it is not
 * retired yet, this call retires it first, signed by the platform admin.
 *
 * @param {number|string} orderId
 * @param {{ id: number|string, role: string }} user
 * @returns {Promise<object>} certificate row
 */
async function issueCertificate(orderId, user) {
  const { rows } = await db.query(
    `SELECT o.id, o.buyer_id, o.status, o.stellar_tx_hash, o.carbon_estimate_kg,
            o.carbon_methodology_version, p.name as product_name, p.farmer_id,
            f.name as farmer_name
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN users f ON f.id = p.farmer_id
     WHERE o.id = $1`,
    [orderId]
  );
  const order = rows[0];
  if (!order) throw new CertificateError('Order not found', 'not_found', 404);

  const isOwner = String(order.buyer_id) === String(user.id) || String(order.farmer_id) === String(user.id);
  if (!isOwner && user.role !== 'admin') {
    throw new CertificateError('Forbidden', 'forbidden', 403);
  }

  if (order.status !== 'delivered') {
    throw new CertificateError(
      'A certificate is only available after the order is delivered',
      'order_not_delivered',
      409
    );
  }

  const existing = await findCertificateByOrder(order.id);
  if (existing) return existing;

  const offset = await getCarbonOffset(order.id);
  if (!offset) {
    throw new CertificateError(
      'The carbon offset for this order is not confirmed on-chain yet',
      'offset_not_confirmed',
      409
    );
  }

  const kgCo2 = Number(offset.kg_co2 ?? offset.kgCo2);
  if (!Number.isFinite(kgCo2) || kgCo2 <= 0) {
    throw new CertificateError('The confirmed offset has no amount', 'offset_invalid', 409);
  }

  const projectName = normaliseString(order.product_name).trim() || `Produce order ${order.id}`;
  const methodologyVersion = order.carbon_methodology_version
    || process.env.CARBON_METHODOLOGY_DEFAULT_VERSION
    || 'carbon-estimate-v1';

  let retirement = await getCarbonRetirement(order.id);
  let retirementTxHash = null;
  if (!retirement) {
    const retired = await retireCarbonOffset({
      orderId: order.id,
      project: projectName,
      methodology: methodologyVersion,
    });
    retirementTxHash = retired.txHash;
    retirement = await getCarbonRetirement(order.id);
  }
  if (!retirement) {
    throw new CertificateError(
      'The offset is not retired on-chain, so no certificate can be issued',
      'offset_not_retired',
      409
    );
  }

  const retiredAt = normaliseRetiredAt(retirement);
  const reference = newReference();
  const contentHash = computeContentHash({
    reference,
    projectName,
    kgCo2,
    methodologyVersion,
    retirementTxHash: retirementTxHash || 'on-chain',
    retiredAt,
  });

  try {
    const { rows: inserted } = await db.query(
      `INSERT INTO carbon_offset_certificates
         (reference, order_id, project_name, kg_co2, methodology_version,
          retirement_tx_hash, offset_tx_hash, retired_at, content_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        reference,
        order.id,
        projectName,
        kgCo2,
        methodologyVersion,
        retirementTxHash || 'on-chain',
        order.stellar_tx_hash || null,
        retiredAt,
        contentHash,
      ]
    );
    return inserted[0];
  } catch (error) {
    // A concurrent request may have won the race. Return that certificate.
    const raced = await findCertificateByOrder(order.id);
    if (raced) return raced;
    logger.error('[carbonCertificate] Failed to store certificate', {
      orderId: order.id,
      error: error.message,
    });
    throw error;
  }
}

/**
 * Check a stored certificate against the contract record.
 *
 * @param {string} reference
 * @returns {Promise<{ valid: boolean, certificate: object|null, checks: object }>}
 */
async function verifyCertificate(reference) {
  const row = await findCertificate(reference);
  if (!row) return { valid: false, certificate: null, checks: { found: false } };

  const checks = {
    found: true,
    hashMatches: false,
    retiredOnChain: false,
    amountMatches: false,
    methodologyMatches: false,
  };

  const expectedHash = computeContentHash({
    reference: row.reference,
    projectName: row.project_name,
    kgCo2: row.kg_co2,
    methodologyVersion: row.methodology_version,
    retirementTxHash: row.retirement_tx_hash === 'on-chain' ? 'on-chain' : row.retirement_tx_hash,
    retiredAt: row.retired_at,
  });
  checks.hashMatches = expectedHash === row.content_hash;

  try {
    const retirement = await getCarbonRetirement(row.order_id);
    if (retirement) {
      checks.retiredOnChain = true;
      const onChainKg = Number(retirement.kg_co2 ?? retirement.kgCo2);
      checks.amountMatches = Number.isFinite(onChainKg)
        ? Math.abs(onChainKg - Number(row.kg_co2)) < 0.01
        : false;
      const onChainMethod = normaliseString(retirement.methodology);
      checks.methodologyMatches = !onChainMethod || onChainMethod === row.methodology_version;
    }
  } catch (error) {
    checks.contractError = error.message;
  }

  const valid = checks.hashMatches && checks.retiredOnChain && checks.amountMatches && checks.methodologyMatches;
  return { valid, certificate: publicCertificate(row), checks };
}

function certificateText(row) {
  const cert = publicCertificate(row);
  return [
    'GoGreen carbon offset certificate',
    '=================================',
    '',
    `Reference:        ${cert.reference}`,
    `Project:          ${cert.project}`,
    `Quantity:         ${cert.quantityKgCo2} kg CO2e`,
    `Methodology:      ${cert.methodology}`,
    `Retirement TX:    ${cert.retirementTxHash}`,
    `Offset TX:        ${cert.offsetTxHash || 'not recorded'}`,
    `Retired at:       ${cert.retiredAt || 'not recorded'}`,
    `Issued at:        ${cert.issuedAt}`,
    `Content hash:     ${cert.contentHash}`,
    '',
    `Verify: ${cert.verifyEndpoint}`,
    '',
    'This certificate covers one retired offset. It holds no buyer personal data.',
    'The estimate behind the offset is an estimate, not a measured value.',
    '',
  ].join('\n');
}

module.exports = {
  CertificateError,
  issueCertificate,
  findCertificate,
  findCertificateByOrder,
  publicCertificate,
  verifyCertificate,
  certificateText,
  computeContentHash,
};
