/**
 * Batch allocations at /api/batch-allocations (farmers only).
 *
 *   GET    /?product_id=N            allocations and sellable quantity for a listing
 *   PUT    /                         set aside units of a batch for a listing
 *   DELETE /:productId/:batchId      release the unsold units of an allocation
 *
 * Both the listing and the batch must belong to the caller. An allocation
 * cannot exceed the batch's unallocated quantity, and cannot be lowered below
 * what has already been sold from it. Sold units stay on the allocation so the
 * order keeps its link to the batch for traceability.
 */
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const cache = require('../cache');
const { err } = require('../middleware/error');
const { batchAvailable, listingSummary, syncTracked } = require('../utils/batchAllocations');

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function requireFarmer(req, res) {
  if (req.user.role !== 'farmer') {
    err(res, 403, 'Only farmers can manage batch allocations', 'forbidden');
    return false;
  }
  return true;
}

async function ownProduct(productId, farmerId) {
  const { rows } = await db.query('SELECT id, name, quantity FROM products WHERE id = $1 AND farmer_id = $2', [productId, farmerId]);
  return rows[0] || null;
}

router.get('/', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const productId = positiveInt(req.query.product_id);
  if (productId === null) return err(res, 400, 'product_id is required', 'validation_error');
  const product = await ownProduct(productId, req.user.id);
  if (!product) return err(res, 404, 'Listing not found or not yours', 'not_found');
  const summary = await listingSummary(productId);
  res.json({
    success: true,
    data: { product_id: productId, listing_quantity: Number(product.quantity), sellable_quantity: summary.hasAllocations ? summary.sellable : null, allocations: summary.rows },
  });
});

router.put('/', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const productId = positiveInt(req.body?.product_id);
  const batchId = positiveInt(req.body?.batch_id);
  const quantity = Number(req.body?.quantity);
  if (productId === null || batchId === null) return err(res, 400, 'product_id and batch_id are required', 'validation_error');
  if (!Number.isInteger(quantity) || quantity < 1) return err(res, 400, 'quantity must be a positive whole number', 'validation_error');

  const product = await ownProduct(productId, req.user.id);
  if (!product) return err(res, 404, 'Listing not found or not yours', 'not_found');
  const { rows: batchRows } = await db.query('SELECT id, quantity FROM harvest_batches WHERE id = $1 AND farmer_id = $2', [batchId, req.user.id]);
  if (!batchRows[0]) return err(res, 404, 'Batch not found or not yours', 'not_found');
  if (batchRows[0].quantity === null || batchRows[0].quantity === undefined) {
    return err(res, 409, 'Set the batch quantity before allocating from it', 'batch_quantity_missing');
  }

  const { rows: existingRows } = await db.query('SELECT id, quantity, sold_quantity FROM batch_allocations WHERE product_id = $1 AND batch_id = $2', [productId, batchId]);
  const existing = existingRows[0];
  if (existing && quantity < Number(existing.sold_quantity)) {
    return err(res, 409, `${existing.sold_quantity} unit(s) are already sold from this batch; the allocation cannot go below that`, 'allocation_below_sold');
  }

  const available = await batchAvailable(batchId);
  const increase = quantity - (existing ? Number(existing.quantity) : 0);
  if (increase > available) {
    return err(res, 409, `Only ${available} unit(s) of this batch are unallocated`, 'batch_over_allocated');
  }

  if (existing) {
    await db.query('UPDATE batch_allocations SET quantity = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [quantity, existing.id]);
  } else {
    await db.query('INSERT INTO batch_allocations (product_id, batch_id, quantity) VALUES ($1, $2, $3)', [productId, batchId, quantity]);
  }
  await syncTracked(productId);
  await cache.delByPattern('products:*');
  const summary = await listingSummary(productId);
  res.status(existing ? 200 : 201).json({ success: true, data: { sellable_quantity: summary.sellable, allocations: summary.rows } });
});

router.delete('/:productId/:batchId', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const productId = positiveInt(req.params.productId);
  const batchId = positiveInt(req.params.batchId);
  if (productId === null || batchId === null) return err(res, 400, 'Invalid id', 'validation_error');
  const product = await ownProduct(productId, req.user.id);
  if (!product) return err(res, 404, 'Listing not found or not yours', 'not_found');

  const { rows } = await db.query('SELECT id, sold_quantity FROM batch_allocations WHERE product_id = $1 AND batch_id = $2', [productId, batchId]);
  if (!rows[0]) return err(res, 404, 'Allocation not found', 'not_found');

  if (Number(rows[0].sold_quantity) > 0) {
    // Keep the sold units so their link to the batch survives.
    await db.query('UPDATE batch_allocations SET quantity = sold_quantity, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [rows[0].id]);
  } else {
    await db.query('DELETE FROM batch_allocations WHERE id = $1', [rows[0].id]);
  }
  await syncTracked(productId);
  await cache.delByPattern('products:*');
  const summary = await listingSummary(productId);
  res.json({ success: true, data: { sellable_quantity: summary.hasAllocations ? summary.sellable : null, allocations: summary.rows } });
});

module.exports = router;
