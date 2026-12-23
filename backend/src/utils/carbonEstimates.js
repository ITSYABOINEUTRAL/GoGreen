/**
 * Persistence helpers for versioned carbon estimates.
 *
 * Each recorded estimate stores the methodology version, factor source and the
 * inputs that produced it. Rows are immutable: an order's first recorded
 * estimate keeps the methodology that produced it even after newer versions
 * are published.
 */

const { METHODOLOGY_VERSION } = require('./carbon');

function buildCarbonEstimateRecord({ orderId, productId = null, estimate }) {
  if (!estimate || typeof estimate !== 'object') {
    throw new TypeError('estimate is required');
  }
  const predictedKg = Number(estimate.carbonKg);
  if (!Number.isFinite(predictedKg) || predictedKg < 0) {
    throw new TypeError('estimate.carbonKg must be a non-negative number');
  }
  const version = estimate.methodologyVersion || METHODOLOGY_VERSION;

  return {
    orderId: Number(orderId),
    productId: productId ?? null,
    category: estimate.inputs?.category ?? null,
    quantity: Number(estimate.inputs?.quantity ?? 0),
    distanceKm: Number(estimate.inputs?.distanceKm ?? 0),
    carbonKg: predictedKg,
    supermarketCarbonKg: Number(estimate.supermarketCarbonKg ?? 0),
    savingsPercent: Number(estimate.savingsPercent ?? 0),
    methodologyVersion: version,
    factorSource: estimate.factorSource || null,
    inputsJson: JSON.stringify(estimate.inputs ?? {}),
  };
}

async function saveCarbonEstimate(db, record) {
  await db.query(
    `INSERT INTO carbon_estimates
       (order_id, product_id, category, quantity, distance_km, carbon_kg,
        supermarket_carbon_kg, savings_percent, methodology_version, factor_source, inputs_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (order_id) DO NOTHING`,
    [
      record.orderId,
      record.productId,
      record.category,
      record.quantity,
      record.distanceKm,
      record.carbonKg,
      record.supermarketCarbonKg,
      record.savingsPercent,
      record.methodologyVersion,
      record.factorSource,
      record.inputsJson,
    ]
  );
  return record;
}

async function findCarbonEstimate(db, orderId) {
  const { rows } = await db.query(
    `SELECT order_id, product_id, category, quantity, distance_km, carbon_kg,
            supermarket_carbon_kg, savings_percent, methodology_version,
            factor_source, inputs_json, created_at
     FROM carbon_estimates
     WHERE order_id = $1`,
    [Number(orderId)]
  );
  const row = rows?.[0];
  if (!row) return null;
  let inputs = {};
  try {
    inputs = row.inputs_json ? JSON.parse(row.inputs_json) : {};
  } catch {
    inputs = {};
  }
  return {
    orderId: row.order_id,
    productId: row.product_id,
    category: row.category,
    quantity: row.quantity,
    distanceKm: row.distance_km,
    carbonKg: row.carbon_kg,
    supermarketCarbonKg: row.supermarket_carbon_kg,
    savingsPercent: row.savings_percent,
    methodologyVersion: row.methodology_version,
    factorSource: row.factor_source,
    inputs,
    createdAt: row.created_at,
  };
}

module.exports = {
  buildCarbonEstimateRecord,
  saveCarbonEstimate,
  findCarbonEstimate,
};
