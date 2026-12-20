/**
 * Bulk edit of stock and listing status (farmers only).
 *
 *   POST /api/products/bulk-edit    body: { ids, stock?, status?, dry_run? }
 *   GET  /api/products/history      listing history; filters: product_id, limit
 *
 * `stock` is { mode: 'set', value } or { mode: 'adjust', value } (a signed
 * whole number). `status` is 'active' or 'paused'. With `dry_run: true` the
 * route only validates and returns the per-listing outcome, which the
 * dashboard shows as the confirmation summary before the real call.
 *
 * Each listing is validated and written on its own: an invalid or foreign
 * row is reported and left untouched, and never blocks the others. A listing's
 * quantity and its history row are written in one transaction.
 */
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const cache = require('../cache');
const { err } = require('../middleware/error');
const { broadcastStockUpdate } = require('../utils/stockUpdates');
const { evaluateLowStock } = require('../utils/lowStock');

const MAX_ROWS = 100;
const MAX_QUANTITY = 1000000;

function toBool(value) {
  return value === true || value === 1 || value === '1';
}

function dbBool(value) {
  return db.isPostgres ? !!value : value ? 1 : 0;
}

function parseRequest(body) {
  if (!Array.isArray(body.ids) || body.ids.length === 0) return { error: 'ids must be a non-empty array' };
  if (body.ids.length > MAX_ROWS) return { error: `At most ${MAX_ROWS} listings can be edited at once` };
  const ids = [];
  for (const raw of body.ids) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id < 1) return { error: 'ids must be positive whole numbers' };
    if (!ids.includes(id)) ids.push(id);
  }

  const change = {};
  if (body.stock !== undefined && body.stock !== null) {
    const { mode, value } = body.stock;
    const n = Number(value);
    if (mode !== 'set' && mode !== 'adjust') return { error: "stock.mode must be 'set' or 'adjust'" };
    if (!Number.isInteger(n)) return { error: 'stock.value must be a whole number' };
    if (mode === 'set' && (n < 0 || n > MAX_QUANTITY)) {
      return { error: `stock.value must be between 0 and ${MAX_QUANTITY}` };
    }
    if (mode === 'adjust' && (n === 0 || Math.abs(n) > MAX_QUANTITY)) {
      return { error: 'stock.value must be a non-zero whole number' };
    }
    change.stock = { mode, value: n };
  }
  if (body.status !== undefined && body.status !== null) {
    if (body.status !== 'active' && body.status !== 'paused') return { error: "status must be 'active' or 'paused'" };
    change.status = body.status;
  }
  if (!change.stock && !change.status) return { error: 'Provide stock, status or both' };
  return { ids, change, dryRun: body.dry_run === true };
}

/** Pure per-row check; returns the planned values or a rejection reason. */
function planRow(product, farmerId, change, today) {
  if (!product || Number(product.farmer_id) !== Number(farmerId)) {
    return { ok: false, reason: 'Listing not found or not yours' };
  }
  const before = { quantity: Number(product.quantity), status: toBool(product.active) ? 'active' : 'paused' };
  const after = { ...before };

  if (change.stock) {
    after.quantity = change.stock.mode === 'set' ? change.stock.value : before.quantity + change.stock.value;
    if (after.quantity < 0) return { ok: false, reason: 'Stock cannot go below zero', before };
    if (after.quantity > MAX_QUANTITY) return { ok: false, reason: `Stock cannot exceed ${MAX_QUANTITY}`, before };
  }
  if (change.status) {
    after.status = change.status;
    const bestBefore = product.best_before ? String(product.best_before).slice(0, 10) : null;
    if (change.status === 'active' && before.status !== 'active' && bestBefore && bestBefore < today) {
      return { ok: false, reason: 'Past its best-before date; edit the date before reactivating', before };
    }
  }
  return { ok: true, before, after };
}

router.post('/bulk-edit', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can edit listings', 'forbidden');
  const parsed = parseRequest(req.body || {});
  if (parsed.error) return err(res, 400, parsed.error, 'validation_error');
  const { ids, change, dryRun } = parsed;

  const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
  const { rows: found } = await db.query(
    `SELECT id, farmer_id, name, quantity, active, best_before FROM products WHERE id IN (${placeholders})`,
    ids,
  );
  const byId = new Map(found.map((p) => [Number(p.id), p]));
  const today = new Date().toISOString().slice(0, 10);

  const results = [];
  for (const id of ids) {
    const product = byId.get(id);
    const plan = planRow(product, req.user.id, change, today);
    const row = { id, name: plan.ok || (product && Number(product.farmer_id) === Number(req.user.id)) ? product.name : null };
    if (!plan.ok) {
      results.push({ ...row, result: 'rejected', reason: plan.reason, before: plan.before || null });
      continue;
    }
    if (dryRun) {
      results.push({ ...row, result: 'ok', before: plan.before, after: plan.after });
      continue;
    }

    try {
      const applied = await db.withTransaction(async (tx) => {
        // Re-check the stock rule in SQL so a concurrent order cannot push an
        // adjustment below zero between the read and the write.
        const sets = [];
        const params = [];
        if (change.stock) {
          params.push(change.stock.value);
          sets.push(change.stock.mode === 'set' ? `quantity = $${params.length}` : `quantity = quantity + $${params.length}`);
        }
        if (change.status) {
          params.push(dbBool(change.status === 'active'));
          sets.push(`active = $${params.length}`);
        }
        params.push(id, req.user.id);
        const { rows } = await tx.query(
          `UPDATE products SET ${sets.join(', ')}
           WHERE id = $${params.length - 1} AND farmer_id = $${params.length}${
             change.stock && change.stock.mode === 'adjust' ? ` AND quantity + $1 >= 0` : ''
           }
           RETURNING quantity, active`,
          params,
        );
        if (!rows[0]) return null;
        const after = { quantity: Number(rows[0].quantity), status: toBool(rows[0].active) ? 'active' : 'paused' };
        await tx.query(
          `INSERT INTO listing_history (product_id, farmer_id, actor_id, action, details)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, req.user.id, req.user.id, 'bulk_edit', JSON.stringify({ change, before: plan.before, after })],
        );
        return after;
      });
      if (!applied) {
        results.push({ ...row, result: 'rejected', reason: 'Stock changed while saving; review and try again', before: plan.before });
      } else {
        results.push({ ...row, result: 'ok', before: plan.before, after: applied });
        if (change.stock) {
          broadcastStockUpdate(id, applied.quantity);
          await evaluateLowStock(id);
        }
      }
    } catch (e) {
      results.push({ ...row, result: 'rejected', reason: 'Could not save this listing', before: plan.before });
    }
  }

  if (!dryRun && results.some((r) => r.result === 'ok')) await cache.delByPattern('products:*');
  const applied = results.filter((r) => r.result === 'ok').length;
  res.json({
    success: true,
    data: { dry_run: dryRun, applied, rejected: results.length - applied, rows: results },
  });
});

router.get('/history', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can view listing history', 'forbidden');
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const params = [req.user.id];
  let where = 'h.farmer_id = $1';
  if (req.query.product_id !== undefined) {
    const productId = Number(req.query.product_id);
    if (!Number.isInteger(productId) || productId < 1) return err(res, 400, 'product_id must be a positive whole number', 'validation_error');
    params.push(productId);
    where += ` AND h.product_id = $${params.length}`;
  }
  params.push(limit);
  const { rows } = await db.query(
    `SELECT h.id, h.product_id, p.name AS product_name, h.actor_id, h.action, h.details, h.created_at
     FROM listing_history h JOIN products p ON p.id = h.product_id
     WHERE ${where} ORDER BY h.created_at DESC, h.id DESC LIMIT $${params.length}`,
    params,
  );
  res.json({
    success: true,
    data: rows.map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null })),
  });
});

module.exports = router;
module.exports.planRow = planRow;
module.exports.parseRequest = parseRequest;
