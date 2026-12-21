/**
 * Inventory adjustment ledger (farmers only), mounted under /api/products.
 *
 *   POST /:id/adjust-stock    { delta, reason }  manual correction, reason required
 *   GET  /:id/adjustments     ?page&limit        paginated history, newest first
 *
 * A database trigger (migration 051) appends a ledger row for every change to
 * products.quantity, so orders, returns, restocks and edits are recorded without
 * each code path having to remember. A manual adjustment runs in one transaction:
 * the quantity update fires the trigger, and the row it wrote is then stamped
 * with the actor and the farmer's reason.
 */
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const cache = require('../cache');
const { err } = require('../middleware/error');
const { sanitizeText } = require('../utils/sanitize');
const { broadcastStockUpdate } = require('../utils/stockUpdates');

function requireFarmer(req, res) {
  if (req.user.role !== 'farmer') {
    err(res, 403, 'Only farmers can use the inventory ledger', 'forbidden');
    return false;
  }
  return true;
}

router.post('/:id/adjust-stock', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const id = Number(req.params.id);
  const delta = Number(req.body?.delta);
  const reason = typeof req.body?.reason === 'string' ? sanitizeText(req.body.reason.trim()).slice(0, 200) : '';
  if (!Number.isInteger(id) || id < 1) return err(res, 400, 'Invalid product id', 'validation_error');
  if (!Number.isInteger(delta) || delta === 0) return err(res, 400, 'delta must be a non-zero whole number', 'validation_error');
  if (!reason) return err(res, 400, 'A reason is required', 'validation_error');

  const result = await db.withTransaction(async (tx) => {
    const { rows } = await tx.query(
      'UPDATE products SET quantity = quantity + $1 WHERE id = $2 AND farmer_id = $3 AND quantity + $1 >= 0 RETURNING quantity',
      [delta, id, req.user.id],
    );
    if (!rows[0]) return null;
    await tx.query(
      `UPDATE inventory_adjustments SET actor_id = $1, reason = $2, source = 'manual'
       WHERE id = (SELECT MAX(id) FROM inventory_adjustments WHERE product_id = $3)`,
      [req.user.id, reason, id],
    );
    return rows[0];
  });
  if (!result) {
    const { rows } = await db.query('SELECT id FROM products WHERE id = $1 AND farmer_id = $2', [id, req.user.id]);
    if (!rows[0]) return err(res, 404, 'Listing not found or not yours', 'not_found');
    return err(res, 409, 'Stock cannot go below zero', 'insufficient_stock');
  }
  broadcastStockUpdate(id, result.quantity);
  await cache.delByPattern('products:*');
  res.json({ success: true, data: { product_id: id, quantity: Number(result.quantity) } });
});

router.get('/:id/adjustments', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return err(res, 400, 'Invalid product id', 'validation_error');
  const { rows: owned } = await db.query('SELECT id FROM products WHERE id = $1 AND farmer_id = $2', [id, req.user.id]);
  if (!owned[0]) return err(res, 404, 'Listing not found or not yours', 'not_found');

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const { rows: count } = await db.query('SELECT COUNT(*) AS count FROM inventory_adjustments WHERE product_id = $1', [id]);
  const total = parseInt(count[0].count, 10);
  const { rows } = await db.query(
    `SELECT id, actor_id, delta, quantity_after, reason, source, created_at
     FROM inventory_adjustments WHERE product_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
    [id, limit, (page - 1) * limit],
  );
  res.json({ success: true, data: rows, total, page, limit, totalPages: Math.ceil(total / limit) });
});

module.exports = router;
