// Carbon footprint estimation utilities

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

// Supermarket multiplier (typically 2-3x due to supply chain)
const SUPERMARKET_MULTIPLIER = 2.5;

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
  return parseFloat(((distance * 0.1) / units).toFixed(2));
}

function calculateSavingsPercent(localCarbonKg, supermarketCarbonKg) {
  const local = toNonNegativeNumber(localCarbonKg);
  const supermarket = toNonNegativeNumber(supermarketCarbonKg);
  if (local === null || supermarket === null || supermarket <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, ((supermarket - local) / supermarket) * 100)));
}

/**
 * Estimate carbon footprint for a product
 * @param {Object} product - Product with category and optional carbon_kg_per_unit
 * @param {number} quantity - Quantity ordered
 * @param {number} distanceKm - Distance from farm to buyer (optional)
 * @param {Object} options - { carbonInputs } verified production-input row
 * @returns {Object} { carbonKg, supermarketCarbonKg, savingsPercent, factors, dataQuality }
 */
function estimateCarbonFootprint(product, quantity, distanceKm = 0, options = {}) {
  // No quantity means no footprint to estimate — avoids dividing by zero
  // below (transportCarbon) which previously produced NaN/Infinity.
  if (!(quantity > 0)) {
    return { carbonKg: 0, supermarketCarbonKg: 0, savingsPercent: 0 };
  }

  const { resolveProductionInputs } = require('./carbonInputs');
  const inputs = resolveProductionInputs(product, options.carbonInputs || null);

  // Verified farm values replace the default for their factor; everything
  // else keeps the published category fallback.
  const baseCarbon = inputs.baseFactorKgPerUnit + inputs.packagingKgPerUnit;
  const distance =
    inputs.transportDistanceKm !== null
      ? inputs.transportDistanceKm
      : toNonNegativeNumber(distanceKm) ?? 0;

  const transportCarbon = calculateTransportEmissions(distance, quantity);

  const carbonKg = (baseCarbon + transportCarbon) * quantity;
  const supermarketCarbonKg = carbonKg * SUPERMARKET_MULTIPLIER;
  const savingsPercent = calculateSavingsPercent(carbonKg, supermarketCarbonKg);

  return {
    carbonKg: parseFloat(carbonKg.toFixed(2)),
    supermarketCarbonKg: parseFloat(supermarketCarbonKg.toFixed(2)),
    savingsPercent,
    factors: inputs.factors,
    dataQuality: inputs.dataQuality,
    verifiedFarmData: inputs.verifiedFarmData,
    reviewStatus: inputs.reviewStatus,
    declined: inputs.declined,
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
  calculateDistance,
  CATEGORY_DEFAULTS,
  getCategoryDefault,
  calculateTransportEmissions,
  calculateSavingsPercent,
};
