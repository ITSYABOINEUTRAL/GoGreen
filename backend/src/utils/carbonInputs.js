/**
 * Bounded production-input schema for farm-specific carbon estimates.
 *
 * Only values that an administrator has verified are used in a published
 * estimate. Missing, declined, pending, or rejected values fall back to the
 * documented category defaults in utils/carbon.js.
 */

const REVIEW_STATUSES = ['pending', 'verified', 'rejected'];

// Production method multiplier applied to the category base factor.
// Range: 0.75 (regenerative) to 1.6 (hydroponic) — documented in
// docs/carbon-production-inputs.md.
const PRODUCTION_METHODS = {
  open_field: { label: 'Open field', multiplier: 1 },
  greenhouse: { label: 'Greenhouse', multiplier: 1.35 },
  hydroponic: { label: 'Hydroponic', multiplier: 1.6 },
  regenerative: { label: 'Regenerative', multiplier: 0.75 },
  organic: { label: 'Organic', multiplier: 0.9 },
};

// Packaging emissions in kg CO2e per produce unit.
const PACKAGING_TYPES = {
  none: { label: 'No packaging', kgPerUnit: 0 },
  compostable: { label: 'Compostable', kgPerUnit: 0.02 },
  paper: { label: 'Paper', kgPerUnit: 0.03 },
  recycled_plastic: { label: 'Recycled plastic', kgPerUnit: 0.05 },
  plastic: { label: 'Plastic', kgPerUnit: 0.08 },
};

const TRANSPORT_DISTANCE = { min: 0, max: 20000, unit: 'km' };
const EVIDENCE_URL_MAX_LENGTH = 500;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateEvidenceUrl(value) {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value !== 'string') return { error: 'evidence_url must be a string' };
  const trimmed = value.trim();
  if (!trimmed) return { value: null };
  if (trimmed.length > EVIDENCE_URL_MAX_LENGTH) {
    return { error: `evidence_url must be at most ${EVIDENCE_URL_MAX_LENGTH} characters` };
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return { error: 'evidence_url must be a valid https URL' };
  }
  if (url.protocol !== 'https:') return { error: 'evidence_url must use https' };
  if (url.username || url.password) return { error: 'evidence_url must not contain credentials' };
  return { value: url.toString() };
}

function validateProductionMethod(value) {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(PRODUCTION_METHODS, value)) {
    return { error: `production_method must be one of: ${Object.keys(PRODUCTION_METHODS).join(', ')}` };
  }
  return { value };
}

function validatePackaging(value) {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(PACKAGING_TYPES, value)) {
    return { error: `packaging must be one of: ${Object.keys(PACKAGING_TYPES).join(', ')}` };
  }
  return { value };
}

function validateTransportDistance(value) {
  if (value === undefined || value === null || value === '') return { value: null };
  const distance = Number(value);
  if (!Number.isInteger(distance)) return { error: 'transport_distance_km must be a whole number' };
  if (distance < TRANSPORT_DISTANCE.min || distance > TRANSPORT_DISTANCE.max) {
    return {
      error: `transport_distance_km must be between ${TRANSPORT_DISTANCE.min} and ${TRANSPORT_DISTANCE.max} km`,
    };
  }
  return { value: distance };
}

/**
 * Validate a farmer submission.
 * @param {object} body
 * @returns {{ value?: object, error?: string, code?: string }}
 */
function validateCarbonInputSubmission(body) {
  if (!isPlainObject(body)) {
    return { error: 'Request body must be an object', code: 'validation_error' };
  }

  const declined = body.declined === true;
  if (body.declined !== undefined && typeof body.declined !== 'boolean') {
    return { error: 'declined must be a boolean', code: 'validation_error' };
  }

  if (declined) {
    return {
      value: {
        production_method: null,
        packaging: null,
        transport_distance_km: null,
        evidence_url: null,
        declined: true,
      },
    };
  }

  const method = validateProductionMethod(body.production_method);
  if (method.error) return { error: method.error, code: 'invalid_production_method' };

  const packaging = validatePackaging(body.packaging);
  if (packaging.error) return { error: packaging.error, code: 'invalid_packaging' };

  const distance = validateTransportDistance(body.transport_distance_km);
  if (distance.error) return { error: distance.error, code: 'invalid_transport_distance' };

  const evidence = validateEvidenceUrl(body.evidence_url);
  if (evidence.error) return { error: evidence.error, code: 'invalid_evidence_url' };

  if (
    method.value === null &&
    packaging.value === null &&
    distance.value === null &&
    evidence.value === null
  ) {
    return {
      error: 'Provide at least one production input or set declined to true',
      code: 'validation_error',
    };
  }

  return {
    value: {
      production_method: method.value,
      packaging: packaging.value,
      transport_distance_km: distance.value,
      evidence_url: evidence.value,
      declined: false,
    },
  };
}

function isVerified(record) {
  return Boolean(record) && record.review_status === 'verified' && record.declined !== true;
}

function factor(value, source, unit) {
  return { value, source, unit };
}

/**
 * Resolve the factors used by a published estimate.
 *
 * A verified farm value replaces the default for its factor. All other
 * factors keep the published fallback value.
 *
 * @param {object} product - product row (category, carbon_kg_per_unit)
 * @param {object|null} record - carbon_production_inputs row
 * @returns {object}
 */
function resolveProductionInputs(product, record) {
  const { getCategoryDefault } = require('./carbon');
  const suppliedCarbon = Number(product && product.carbon_kg_per_unit);
  const defaultBase =
    Number.isFinite(suppliedCarbon) && suppliedCarbon >= 0
      ? suppliedCarbon
      : getCategoryDefault(product && product.category);

  const verified = isVerified(record);
  const verifiedMethod = verified ? record.production_method : null;
  const verifiedPackaging = verified ? record.packaging : null;
  const verifiedDistance =
    verified && Number.isInteger(record.transport_distance_km) ? record.transport_distance_km : null;

  const methodMultiplier = verifiedMethod ? PRODUCTION_METHODS[verifiedMethod].multiplier : 1;
  const packagingKgPerUnit = verifiedPackaging ? PACKAGING_TYPES[verifiedPackaging].kgPerUnit : 0;

  const factors = {
    productionMethod: factor(
      verifiedMethod ? PRODUCTION_METHODS[verifiedMethod].multiplier : 1,
      verifiedMethod ? 'verified' : 'default',
      'multiplier',
    ),
    packaging: factor(
      verifiedPackaging ? PACKAGING_TYPES[verifiedPackaging].kgPerUnit : 0,
      verifiedPackaging ? 'verified' : 'default',
      'kg CO2e per unit',
    ),
    transportDistanceKm: factor(
      verifiedDistance !== null ? verifiedDistance : null,
      verifiedDistance !== null ? 'verified' : 'default',
      'km',
    ),
  };

  const verifiedCount = Object.values(factors).filter((f) => f.source === 'verified').length;

  return {
    baseFactorKgPerUnit: defaultBase * methodMultiplier,
    packagingKgPerUnit,
    transportDistanceKm: verifiedDistance,
    factors,
    verifiedFarmData: verifiedCount > 0,
    dataQuality: verifiedCount === 0 ? 'default' : verifiedCount === 3 ? 'verified' : 'partial',
    reviewStatus: record ? record.review_status : null,
    declined: Boolean(record && record.declined),
  };
}

/**
 * Load the most specific input record for a listing: listing-level first,
 * then the farm-level default.
 |*/
async function getCarbonInputsForProduct(db, farmerId, productId) {
  if (!farmerId) return null;
  const { rows } = await db.query(
    `SELECT * FROM carbon_production_inputs
      WHERE farmer_id = $1 AND (product_id = $2 OR product_id IS NULL)
      ORDER BY CASE WHEN product_id IS NULL THEN 1 ELSE 0 END`,
    [farmerId, productId ?? null],
  );
  return rows[0] || null;
}

module.exports = {
  REVIEW_STATUSES,
  PRODUCTION_METHODS,
  PACKAGING_TYPES,
  TRANSPORT_DISTANCE,
  EVIDENCE_URL_MAX_LENGTH,
  validateCarbonInputSubmission,
  validateEvidenceUrl,
  validateProductionMethod,
  validatePackaging,
  validateTransportDistance,
  resolveProductionInputs,
  getCarbonInputsForProduct,
  isVerified,
};
