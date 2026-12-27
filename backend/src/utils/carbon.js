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
const TRANSPORT_KG_CO2_PER_KM = TRANSPORT_FACTOR_KG_PER_KM;
const METHODOLOGY_URL = '/carbon-methodology';

// Supermarket multiplier (typically 2-3x due to supply chain)
const SUPERMARKET_MULTIPLIER = 2.5;

// Human-readable source metadata for every factor family used by the estimate.
const FACTOR_SOURCES = {
  category: {
    name: 'GoGreen category factor table',
    version: METHODOLOGY_VERSION,
    detail: 'Internal per-category default kg CO2 per unit, used when a farmer does not supply a value.',
  },
  supplier: {
    name: 'Farmer-supplied carbon_kg_per_unit',
    version: METHODOLOGY_VERSION,
    detail: 'Listing-level value recorded by the supplying farmer.',
  },
  transport: {
    name: 'GoGreen transport factor',
    version: METHODOLOGY_VERSION,
    detail: `${TRANSPORT_FACTOR_KG_PER_KM} kg CO2 per km per unit ordered.`,
  },
  supermarket: {
    name: 'GoGreen supermarket baseline multiplier',
    version: METHODOLOGY_VERSION,
    detail: `${SUPERMARKET_MULTIPLIER}x local footprint baseline.`,
  },
  production: {
    name: 'Administrator-verified farm production method',
    version: METHODOLOGY_VERSION,
    detail: 'Verified method multipliers are applied to the base category or farmer-supplied factor.',
  },
  packaging: {
    name: 'Administrator-verified packaging type',
    version: METHODOLOGY_VERSION,
    detail: 'Verified packaging emissions are added per produce unit.',
  },
};

const CARBON_METHODOLOGY = {
  version: METHODOLOGY_VERSION,
  updatedAt: METHODOLOGY_UPDATED_AT,
  includedInputs: [
    'Product category',
    'Farmer-supplied carbon_kg_per_unit (optional)',
    'Administrator-verified production method and packaging (optional)',
    'Ordered quantity',
    'Verified farm transport distance, or farm-to-buyer distance in km (optional)',
    'Category and transport emission factors',
    'Supermarket comparison multiplier',
  ],
  exclusions: [
    'Packaging materials beyond the listed package type factors',
    'Cold-chain and storage energy',
    'Last-mile transport beyond the farm-to-buyer distance',
    'Land-use change and lifecycle emissions',
    'Offset purchases or verification fees',
  ],
  factors: {
    categoryKgPerUnit: CATEGORY_DEFAULTS,
    productionMethodMultipliers: Object.fromEntries(
      Object.entries(PRODUCTION_METHODS).map(([key, value]) => [key, value.multiplier]),
    ),
    packagingKgPerUnit: Object.fromEntries(
      Object.entries(PACKAGING_TYPES).map(([key, value]) => [key, value.kgPerUnit]),
    ),
    transportKgPerKm: TRANSPORT_FACTOR_KG_PER_KM,
    supermarketMultiplier: SUPERMARKET_MULTIPLIER,
  },
  factorSources: FACTOR_SOURCES,
};

// Keep the first published definition available for estimates that were
// recorded before verified farm inputs became part of the formula.
const CARBON_METHODOLOGY_V1_0_0 = {
  version: '1.0.0',
  updatedAt: '2026-12-18',
  includedInputs: [
    'Product category',
    'Farmer-supplied carbon_kg_per_unit (optional)',
    'Ordered quantity',
    'Farm-to-buyer distance in km (optional)',
    'Category and transport emission factors',
    'Supermarket comparison multiplier',
  ],
  exclusions: [
    'Packaging materials and manufacturing',
    'Cold-chain and storage energy',
    'Last-mile transport beyond the farm-to-buyer distance',
    'Land-use change and lifecycle emissions',
    'Offset purchases or verification fees',
  ],
  factors: {
    categoryKgPerUnit: CATEGORY_DEFAULTS,
    transportKgPerKm: TRANSPORT_FACTOR_KG_PER_KM,
    supermarketMultiplier: SUPERMARKET_MULTIPLIER,
  },
  factorSources: Object.fromEntries(
    Object.entries(FACTOR_SOURCES)
      .filter(([key]) => !['production', 'packaging'].includes(key))
      .map(([key, value]) => [key, { ...value, version: '1.0.0' }]),
  ),
};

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
  return parseFloat(((distance * TRANSPORT_FACTOR_KG_PER_KM) / units).toFixed(2));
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
 * Return the current estimate with a buyer-readable explanation and missing
 * inputs. Verified farm inputs are used by the same calculation as the product
 * and order carbon endpoints.
 */
function explainCarbonFootprint(product = {}, quantity, distanceKm = null, options = {}) {
  const suppliedDistance = distanceKm === null || distanceKm === undefined || distanceKm === ''
    ? null
    : toNonNegativeNumber(distanceKm);
  const result = estimateCarbonFootprint(product, quantity, suppliedDistance ?? 0, options);
  const suppliedCarbon = toNonNegativeNumber(product.carbon_kg_per_unit);
  const hasCategory = Object.prototype.hasOwnProperty.call(CATEGORY_DEFAULTS, product.category);
  const categoryDefault = getCategoryDefault(product.category);
  const units = toNonNegativeNumber(quantity);
  const verifiedDistance = result.factors?.transportDistanceKm?.source === 'verified';
  const effectiveDistance = result.inputs?.distanceKm ?? 0;
  const missingInputs = [];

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
  if (!hasCategory && suppliedCarbon === null) {
    missingInputs.push({
      field: 'category',
      message: 'The product has no recognised category, so the "other" default is used.',
    });
  }
  if (!verifiedDistance && (suppliedDistance === null || suppliedDistance === 0)) {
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
      ...result.inputs,
      quantity: units,
      farmerProvidedKgPerUnit: suppliedCarbon,
      categoryDefaultKgPerUnit: categoryDefault,
      baseKgPerUnit: Number((result.inputs?.baseCarbonKgPerUnit ?? categoryDefault).toFixed(4)),
      baseSource: result.verifiedFarmData
        ? 'verified_farm_inputs'
        : suppliedCarbon === null ? 'category_default' : 'farmer_provided',
      distanceKm: verifiedDistance || suppliedDistance !== null ? effectiveDistance : null,
      transportKgPerUnit: calculateTransportEmissions(effectiveDistance, units),
      transportFactorKgCo2PerKm: TRANSPORT_KG_CO2_PER_KM,
      supermarketMultiplier: SUPERMARKET_MULTIPLIER,
    },
    missingInputs,
  };
}

/**
 * Return a copy of the published methodology metadata.
 */
function getMethodology(version = METHODOLOGY_VERSION) {
  const methodology = version === METHODOLOGY_VERSION
    ? CARBON_METHODOLOGY
    : version === CARBON_METHODOLOGY_V1_0_0.version
      ? CARBON_METHODOLOGY_V1_0_0
      : null;
  return methodology ? JSON.parse(JSON.stringify(methodology)) : null;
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
  CARBON_METHODOLOGY,
  CARBON_METHODOLOGY_V1_0_0,
  FACTOR_SOURCES,
  METHODOLOGY_VERSION,
  METHODOLOGY_UPDATED_AT,
  TRANSPORT_FACTOR_KG_PER_KM,
  TRANSPORT_KG_CO2_PER_KM,
  METHODOLOGY_URL,
  SUPERMARKET_MULTIPLIER,
  getMethodology,
};
