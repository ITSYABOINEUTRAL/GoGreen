// Carbon footprint estimation utilities

/**
 * Versioned methodology for carbon footprint estimates.
 *
 * Any change to the factor table below or to the formulas in this module MUST
 * bump METHODOLOGY_VERSION and be recorded in docs/carbon-methodology.md with a
 * migration or comparison note for previously recorded estimates.
 */
const METHODOLOGY_VERSION = '1.0.0';
const METHODOLOGY_UPDATED_AT = '2026-12-18';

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
};

const CARBON_METHODOLOGY = {
  version: METHODOLOGY_VERSION,
  updatedAt: METHODOLOGY_UPDATED_AT,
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
  factorSources: FACTOR_SOURCES,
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

function buildEstimateMetadata(product, quantity, distanceKm, suppliedCarbon, baseCarbon) {
  const category = product?.category ?? 'other';
  return {
    methodologyVersion: METHODOLOGY_VERSION,
    methodologyUpdatedAt: METHODOLOGY_UPDATED_AT,
    factorSource: suppliedCarbon === null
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
      transportKgPerKm: TRANSPORT_FACTOR_KG_PER_KM,
      supermarketMultiplier: SUPERMARKET_MULTIPLIER,
    },
  };
}

/**
 * Estimate carbon footprint for a product
 * @param {Object} product - Product with category and optional carbon_kg_per_unit
 * @param {number} quantity - Quantity ordered
 * @param {number} distanceKm - Distance from farm to buyer (optional)
 * @returns {Object} estimate including methodology version, factor sources and inputs
 */
function estimateCarbonFootprint(product, quantity, distanceKm = 0) {
  const numericQuantity = Number(quantity);
  const distance = toNonNegativeNumber(distanceKm) ?? 0;
  const suppliedCarbon = toNonNegativeNumber(product?.carbon_kg_per_unit);
  const baseCarbon = suppliedCarbon ?? getCategoryDefault(product?.category);
  const metadata = buildEstimateMetadata(product, numericQuantity, distance, suppliedCarbon, baseCarbon);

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
 * Return a copy of the published methodology metadata.
 */
function getMethodology() {
  return JSON.parse(JSON.stringify(CARBON_METHODOLOGY));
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
  calculateDistance,
  CATEGORY_DEFAULTS,
  getCategoryDefault,
  calculateTransportEmissions,
  calculateSavingsPercent,
  CARBON_METHODOLOGY,
  FACTOR_SOURCES,
  METHODOLOGY_VERSION,
  METHODOLOGY_UPDATED_AT,
  TRANSPORT_FACTOR_KG_PER_KM,
  SUPERMARKET_MULTIPLIER,
  getMethodology,
};
