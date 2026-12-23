const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { validateCarbonInputSubmission } = require('../utils/carbonInputs');

/** Farmers: list their own input records. */
router.get('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const { rows } = await db.query(
    `SELECT ci.*, p.name AS product_name
       FROM carbon_production_inputs ci
       LEFT JOIN products p ON p.id = ci.product_id
      WHERE ci.farmer_id = $1
      ORDER BY ci.product_id IS NULL DESC, ci.updated_at DESC`,
    [req.user.id],
  );
  res.json({ success: true, data: rows });
});

/**
 * Farmers: submit or replace the production inputs for their farm or one of
 * their listings. Changing any value returns the record to `pending` review.
 */
router.put('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');

  const validated = validateCarbonInputSubmission(req.body);
  if (validated.error) return err(res, 400, validated.error, validated.code);
  const input = validated.value;

  let productId = null;
  if (req.body.product_id !== undefined && req.body.product_id !== null && req.body.product_id !== '') {
    productId = Number(req.body.product_id);
    if (!Number.isInteger(productId) || productId < 1) {
      return err(res, 400, 'product_id must be a positive integer', 'validation_error');
    }
    const { rows: products } = await db.query(
      'SELECT id FROM products WHERE id = $1 AND farmer_id = $2',
      [productId, req.user.id],
    );
    if (!products[0]) {
      return err(res, 404, 'Product not found or not yours', 'not_found');
    }
  }

  const { rows: existing } = await db.query(
    `SELECT id FROM carbon_production_inputs
      WHERE farmer_id = $1 AND (product_id = $2 OR (product_id IS NULL AND $2 IS NULL))`,
    [req.user.id, productId],
  );

  let row;
  if (existing[0]) {
    const { rows } = await db.query(
      `UPDATE carbon_production_inputs
          SET production_method = $1,
              packaging = $2,
              transport_distance_km = $3,
              evidence_url = $4,
              declined = $5,
              review_status = 'pending',
              review_note = NULL,
              reviewed_by = NULL,
              reviewed_at = NULL,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $6
        RETURNING *`,
      [
        input.production_method,
        input.packaging,
        input.transport_distance_km,
        input.evidence_url,
        input.declined,
        existing[0].id,
      ],
    );
    row = rows[0];
  } else {
    const { rows } = await db.query(
      `INSERT INTO carbon_production_inputs
         (farmer_id, product_id, production_method, packaging, transport_distance_km,
          evidence_url, declined, review_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING *`,
      [
        req.user.id,
        productId,
        input.production_method,
        input.packaging,
        input.transport_distance_km,
        input.evidence_url,
        input.declined,
      ],
    );
    row = rows[0];
  }

  res.json({ success: true, data: row });
});

module.exports = router;
