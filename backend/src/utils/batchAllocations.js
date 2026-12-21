'use strict';

/**
 * Harvest batch allocations: how many units of a batch supply a listing.
 *
 * An allocation row holds the units set aside (quantity) and how many of
 * those have been sold (sold_quantity). A listing's sellable quantity from
 * batches is the sum of quantity - sold_quantity over its allocations. A
 * listing without allocations is unaffected, so the feature is opt-in.
 */

const db = require('../db/schema');

/** Units of `batchId` not yet set aside for any listing; null if untracked. */
async function batchAvailable(batchId, q = db) {
  const { rows } = await q.query(
    `SELECT hb.quantity,
            COALESCE((SELECT SUM(a.quantity) FROM batch_allocations a WHERE a.batch_id = hb.id), 0) AS allocated
     FROM harvest_batches hb WHERE hb.id = $1`,
    [batchId],
  );
  if (!rows[0] || rows[0].quantity === null || rows[0].quantity === undefined) return null;
  return Number(rows[0].quantity) - Number(rows[0].allocated);
}

/** { hasAllocations, sellable, rows } for a listing. */
async function listingSummary(productId, q = db) {
  const { rows } = await q.query(
    `SELECT a.id, a.batch_id, a.quantity, a.sold_quantity, hb.batch_code, hb.harvest_date
     FROM batch_allocations a JOIN harvest_batches hb ON hb.id = a.batch_id
     WHERE a.product_id = $1
     ORDER BY hb.harvest_date ASC, a.id ASC`,
    [productId],
  );
  const sellable = rows.reduce((sum, r) => sum + (Number(r.quantity) - Number(r.sold_quantity)), 0);
  return {
    hasAllocations: rows.length > 0,
    sellable,
    rows: rows.map((r) => ({ ...r, remaining: Number(r.quantity) - Number(r.sold_quantity) })),
  };
}

/** Takes `quantity` units from the oldest batches first. Returns units taken. */
async function consume(productId, quantity, q = db) {
  const { rows, hasAllocations } = await listingSummary(productId, q);
  if (!hasAllocations) return 0;
  let left = quantity;
  for (const row of rows) {
    if (left <= 0) break;
    const take = Math.min(left, row.remaining);
    if (take <= 0) continue;
    const { rowCount } = await q.query(
      `UPDATE batch_allocations SET sold_quantity = sold_quantity + $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND sold_quantity + $1 <= quantity`,
      [take, row.id],
    );
    if (rowCount) left -= take;
  }
  return quantity - left;
}

/** Gives `quantity` units back, newest batches first. Returns units restored. */
async function restore(productId, quantity, q = db) {
  const { rows, hasAllocations } = await listingSummary(productId, q);
  if (!hasAllocations) return 0;
  let left = quantity;
  for (const row of [...rows].reverse()) {
    if (left <= 0) break;
    const give = Math.min(left, Number(row.sold_quantity));
    if (give <= 0) continue;
    const { rowCount } = await q.query(
      `UPDATE batch_allocations SET sold_quantity = sold_quantity - $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND sold_quantity >= $1`,
      [give, row.id],
    );
    if (rowCount) left -= give;
  }
  return quantity - left;
}

/** Keeps products.batch_tracked in step with the listing's allocation rows. */
async function syncTracked(productId, q = db) {
  await q.query(
    `UPDATE products
     SET batch_tracked = CASE WHEN EXISTS (SELECT 1 FROM batch_allocations WHERE product_id = $1) THEN 1 ELSE 0 END
     WHERE id = $1`,
    [productId],
  );
}

module.exports = { batchAvailable, listingSummary, consume, restore, syncTracked };
