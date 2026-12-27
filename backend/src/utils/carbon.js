// Carbon footprint estimation utilities

/**
 * Versioned methodology for carbon footprint estimates.
 *
 * Any change to the factor table below or to the formulas in this module MUST
 * bump METHODOLOGY_VERSION and be recorded in docs/carbon-methodology.md with a
 * migration or comparison note for previously recorded estimates.
 */
const METHODOLOGY_VERSION = '1.1.0';
const METHODOLOGY_UPDATED_AT = '2026-12-27';

const { PRODUCTION_METHODS, PACKAGING_TYPES } = require('./carbonInputs');

// Default carbon estimates by category (kg CO2 per unit)
const CATEGORY_DEFAULTS = {
  vegetables: 0.4,
  fruits: 0.5,
  grains: 0.6,
  dairy: 1.2,
  meat: 5.0,
  eggs: 1.5,
  other: 0.8,
};

// Transport emission factor (kg CO2 per km per unit ordered)
const TRANSPORT_FACTOR_KG_PER_KM = 0.1;

// Supermarket multiplier (typically 2-3x due to supply chain)
const SUPERMARKET_MULTIPLIER = 2.5;

// Transport emission factor: kg CO2 per km travelled, spread over the units in
// the shipment.
const TRANSPORT_KG_CO2_PER_KM = 0.1;

// Bumped whenever the factors above or the formula change. Stored on every
// order so a later factor change cannot rewrite a past purchase.
const METHODOLOGY_VERSION = 'carbon-estimate-v1';

// Frontend route that explains the method, the factors and the limits.
const METHODOLOGY_URL = '/carbon-methodology';

function toNonNegativeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function getCategoryDefault(category) {
  return CATEGORY_DEFAULTS[category] ?? CATEGORY_DEFAULTS.other;
}

function calculateTransportEmissions(distanceKm, quantity) {
  const distance = toNonNegativeNumber(distanceKm);
  const units = toNonNegativeNumber(quantity);
  if (!distance || !units) return 0;
  return parseFloat(((distance * TRANSPORT_KG_CO2_PER_KM) / units).toFixed(2));
}

function calculateSavingsPercent(localCarbonKg, supermarketCarbonKg) {
  const local = toNonNegativeNumber(localCarbonKg);
  const supermarket = toNonNegativeNumber(supermarketCarbonKg);
  if (local === null || supermarket === null || supermarket <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, ((supermarket - local) / supermarket) * 100)));
}

function buildEstimateMetadata(product, quantity, distanceKm, suppliedCarbon, baseCarbon, productionInputs) {
  const category = product?.category ?? 'other';
  return {
    methodologyVersion: METHODOLOGY_VERSION,
    methodologyUpdatedAt: METHODOLOGY_UPDATED_AT,
    factorSource: productionInputs?.verifiedFarmData
      ? FACTOR_SOURCES.production.name
      : suppliedCarbon === null
        ? FACTOR_SOURCES.category.name
        : FACTOR_SOURCES.supplier.name,
    factorSources: FACTOR_SOURCES,
    inputs: {
      category: product?.category ?? null,
      quantity,
      distanceKm,
      suppliedCarbonKgPerUnit: suppliedCarbon,
      usedCategoryDefault: suppliedCarbon === null,
      categoryDefaultKgPerUnit: getCategoryDefault(category),
      baseCarbonKgPerUnit: baseCarbon,
      productionMethod: productionInputs?.factors?.productionMethod ?? null,
      packaging: productionInputs?.factors?.packaging ?? null,
      transportDistance: productionInputs?.factors?.transportDistanceKm ?? null,
      transportKgPerKm: TRANSPORT_FACTOR_KG_PER_KM,
      supermarketMultiplier: SUPERMARKET_MULTIPLIER,
    },
    factors: productionInputs?.factors ?? {},
    dataQuality: productionInputs?.dataQuality ?? 'default',
    verifiedFarmData: Boolean(productionInputs?.verifiedFarmData),
    reviewStatus: productionInputs?.reviewStatus ?? null,
    declined: Boolean(productionInputs?.declined),
  };
}

/**
 * Estimate carbon footprint for a product
 * @param {Object} product - Product with category and optional carbon_kg_per_unit
 * @param {number} quantity - Quantity ordered
 * @param {number} distanceKm - Distance from farm to buyer (optional)
 * @param {Object} options - Optional verified carbonInputs record
 * @returns {Object} estimate including methodology version, sources and inputs
 */
function estimateCarbonFootprint(product, quantity, distanceKm = 0, options = {}) {
  const numericQuantity = Number(quantity);
  const { resolveProductionInputs } = require('./carbonInputs');
  const productionInputs = resolveProductionInputs(product, options.carbonInputs || null);
  const distance = productionInputs.transportDistanceKm !== null
    ? productionInputs.transportDistanceKm
    : toNonNegativeNumber(distanceKm) ?? 0;
  const suppliedCarbon = toNonNegativeNumber(product?.carbon_kg_per_unit);
  const baseCarbon = productionInputs.baseFactorKgPerUnit + productionInputs.packagingKgPerUnit;
  const metadata = buildEstimateMetadata(
    product,
    numericQuantity,
    distance,
    suppliedCarbon,
    baseCarbon,
    productionInputs,
  );

  // No quantity means no footprint to estimate — avoids dividing by zero
  // below (transportCarbon) which previously produced NaN/Infinity.
  if (!(numericQuantity > 0)) {
    return { carbonKg: 0, supermarketCarbonKg: 0, savingsPercent: 0, ...metadata };
  }

  const transportCarbon = calculateTransportEmissions(distance, numericQuantity);

  const carbonKg = (baseCarbon + transportCarbon) * numericQuantity;
  const supermarketCarbonKg = carbonKg * SUPERMARKET_MULTIPLIER;
  const savingsPercent = calculateSavingsPercent(carbonKg, supermarketCarbonKg);

  return {
    carbonKg: parseFloat(carbonKg.toFixed(2)),
    supermarketCarbonKg: parseFloat(supermarketCarbonKg.toFixed(2)),
    savingsPercent,
    ...metadata,
  };
}

/**
 * Same estimate as `estimateCarbonFootprint`, plus the inputs, the missing
 * inputs, and the methodology that produced it. UI surfaces use this so a
 * value is never shown without the assumptions behind it.
 *
 * Missing inputs are reported in `missingInputs` — they are not silently
 * treated as zero.
 *
 * @param {Object} product - Product with category and optional carbon_kg_per_unit
 * @param {number} quantity - Quantity ordered
 * @param {number|null} distanceKm - Distance from farm to buyer, null when unknown
 * @returns {Object} estimate plus inputs, missingInputs and methodology
 */
function explainCarbonFootprint(product = {}, quantity, distanceKm = null) {
  const result = estimateCarbonFootprint(product, quantity, distanceKm);
  const missingInputs = [];

  const suppliedCarbon = toNonNegativeNumber(product.carbon_kg_per_unit);
  const hasCategory = Object.prototype.hasOwnProperty.call(CATEGORY_DEFAULTS, product.category);
  const categoryDefault = getCategoryDefault(product.category);
  // Number(null) is 0, so keep "not supplied" apart from "zero distance".
  const distance = distanceKm === null || distanceKm === undefined || distanceKm === ''
    ? null
    : toNonNegativeNumber(distanceKm);
  const units = toNonNegativeNumber(quantity);

  if (!(units > 0)) {
    missingInputs.push({
      field: 'quantity',
      message: 'No orderable quantity was supplied, so no footprint can be estimated.',
    });
  }
  if (suppliedCarbon === null) {
    missingInputs.push({
      field: 'carbon_kg_per_unit',
      message: hasCategory
        ? `The farmer did not record a footprint, so the ${product.category} category default (${categoryDefault} kg CO2e per unit) is used.`
        : `The farmer did not record a footprint and the category is unknown, so the "other" default (${categoryDefault} kg CO2e per unit) is used.`,
    });
  }
  if (hasCategory === false) {
    missingInputs.push({
      field: 'category',
      message: 'The product has no recognised category, so the "other" default is used.',
    });
  }
  if (distance === null || distance === 0) {
    missingInputs.push({
      field: 'distance_km',
      message: 'The farm-to-buyer distance is unknown, so transport emissions are left out of this estimate.',
    });
  }

  return {
    ...result,
    isEstimate: true,
    methodology: {
      version: METHODOLOGY_VERSION,
      url: METHODOLOGY_URL,
    },
    inputs: {
      quantity: units,
      category: product.category ?? null,
      farmerProvidedKgPerUnit: suppliedCarbon,
      categoryDefaultKgPerUnit: categoryDefault,
      baseKgPerUnit: parseFloat((suppliedCarbon ?? categoryDefault).toFixed(4)),
      baseSource: suppliedCarbon === null ? 'category_default' : 'farmer_provided',
      distanceKm: distance,
      transportKgPerUnit: calculateTransportEmissions(distance ?? 0, quantity),
      transportFactorKgCo2PerKm: TRANSPORT_KG_CO2_PER_KM,
      supermarketMultiplier: SUPERMARKET_MULTIPLIER,
    },
    missingInputs,
  };
}

/**
 * Calculate distance between two lat/lng points (Haversine formula)
 * @param {number} lat1 - Latitude 1
 * @param {number} lng1 - Longitude 1
 * @param {number} lat2 - Latitude 2
 * @param {number} lng2 - Longitude 2
 * @returns {number} Distance in kilometers
 */
function calculateDistance(lat1, lng1, lat2, lng2) {
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) {
    throw new TypeError('Coordinates must be finite numbers');
  }
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

module.exports = {
  estimateCarbonFootprint,
  explainCarbonFootprint,
  calculateDistance,
  CATEGORY_DEFAULTS,
  getCategoryDefault,
  calculateTransportEmissions,
  calculateSavingsPercent,
  METHODOLOGY_VERSION,
  METHODOLOGY_URL,
  TRANSPORT_KG_CO2_PER_KM,
  SUPERMARKET_MULTIPLIER,
};
