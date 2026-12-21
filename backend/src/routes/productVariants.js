'use strict';

const router = require('express').Router();
const auth = require('../middleware/auth');
const db = require('../db/schema');
const { err } = require('../middleware/error');
const { UNITS, normalizeUnit } = require('../utils/produceUnits');

async function ownedProduct(productId, user) {
  const { rows } = await db.query('SELECT id, farmer_id FROM products WHERE id = $1', [productId]);
  return rows[0] && (user.role === 'admin' || String(rows[0].farmer_id) === String(user.id)) ? rows[0] : null;
}

router.get('/:productId/variants', async (req, res) => {
  const productId = Number.parseInt(req.params.productId, 10);
  if (!Number.isInteger(productId) || productId < 1) return err(res, 400, 'Invalid product id', 'validation_error');
  const { rows } = await db.query('SELECT id, product_id, name, price, quantity, unit FROM product_variants WHERE product_id = $1 AND active = true ORDER BY id', [productId]);
  return res.json({ success: true, data: rows });
});

router.post('/:productId/variants', auth, async (req, res) => {
  const productId = Number.parseInt(req.params.productId, 10);
  const product = await ownedProduct(productId, req.user);
  if (!product) return err(res, 404, 'Product not found or not yours', 'not_found');
  const name = String(req.body?.name || '').trim();
  const price = Number(req.body?.price);
  const quantity = Number(req.body?.quantity);
  const unit = normalizeUnit(req.body?.unit || 'unit');
  if (!name || name.length > 80 || !Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(quantity) || quantity < 0 || !Object.prototype.hasOwnProperty.call(UNITS, unit)) {
    return err(res, 400, 'Variant name, positive price, non-negative stock, and supported unit are required', 'validation_error');
  }
  const { rows } = await db.query('INSERT INTO product_variants (product_id, name, price, quantity, unit) VALUES ($1,$2,$3,$4,$5) RETURNING id, product_id, name, price, quantity, unit, active', [productId, name, price, quantity, unit]);
  return res.status(201).json({ success: true, data: rows[0] });
});

router.patch('/:productId/variants/:variantId', auth, async (req, res) => {
  const productId = Number.parseInt(req.params.productId, 10);
  if (!await ownedProduct(productId, req.user)) return err(res, 404, 'Product not found or not yours', 'not_found');
  const allowed = {};
  if (req.body?.name !== undefined) {
    allowed.name = String(req.body.name).trim();
    if (!allowed.name || allowed.name.length > 80) return err(res, 400, 'Variant name must be 1–80 characters', 'validation_error');
  }
  if (req.body?.price !== undefined) {
    allowed.price = Number(req.body.price);
    if (!Number.isFinite(allowed.price) || allowed.price <= 0) return err(res, 400, 'Variant price must be positive', 'validation_error');
  }
  if (req.body?.quantity !== undefined) {
    allowed.quantity = Number(req.body.quantity);
    if (!Number.isSafeInteger(allowed.quantity) || allowed.quantity < 0) return err(res, 400, 'Variant quantity must be non-negative', 'validation_error');
  }
  if (req.body?.unit !== undefined) {
    allowed.unit = normalizeUnit(req.body.unit);
    if (!Object.prototype.hasOwnProperty.call(UNITS, allowed.unit)) return err(res, 400, 'Unsupported variant unit', 'invalid_unit');
  }
  if (req.body?.active !== undefined) allowed.active = db.isPostgres ? !!req.body.active : Number(!!req.body.active);
  if (!Object.keys(allowed).length) return err(res, 400, 'No variant fields supplied', 'validation_error');
  allowed.updated_at = new Date().toISOString();
  const fields = Object.keys(allowed);
  const { rows } = await db.query(
    `UPDATE product_variants SET ${fields.map((field, index) => `${field} = $${index + 1}`).join(', ')}
     WHERE id = $${fields.length + 1} AND product_id = $${fields.length + 2}
     RETURNING id, product_id, name, price, quantity, unit, active`,
    [...Object.values(allowed), req.params.variantId, productId]
  );
  if (!rows[0]) return err(res, 404, 'Variant not found', 'not_found');
  return res.json({ success: true, data: rows[0] });
});

router.delete('/:productId/variants/:variantId', auth, async (req, res) => {
  const productId = Number.parseInt(req.params.productId, 10);
  if (!await ownedProduct(productId, req.user)) return err(res, 404, 'Product not found or not yours', 'not_found');
  const result = await db.query('UPDATE product_variants SET active = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND product_id = $3', [db.isPostgres ? false : 0, req.params.variantId, productId]);
  if (!result.rowCount) return err(res, 404, 'Variant not found', 'not_found');
  return res.json({ success: true });
});

module.exports = router;
