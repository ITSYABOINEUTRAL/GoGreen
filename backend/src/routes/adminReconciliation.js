'use strict';

/**
 * Admin-only Stellar payment reconciliation view.
 *
 * GET /api/admin/reconciliation/payments
 *   status  — filter by stored order status (pending|paid|processing|shipped|delivered|failed|refunded)
 *   q       — search by order reference (id) or transaction hash
 *   page    — page number (default 1)
 *   limit   — results per page (default 50, max 200)
 *
 * GET /api/admin/reconciliation/payments/:id/network
 *   Looks the stored transaction hash up on the configured Stellar network and
 *   reports the network status/amount alongside the stored values, flagging
 *   missing or mismatched fields for review.
 *
 * #377
 */

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');
const { server } = require('../utils/stellar-config');

const ORDER_STATUSES = [
  'pending',
  'paid',
  'processing',
  'shipped',
  'delivered',
  'failed',
  'refunded',
];

// Horizon reports a transaction as successful when successful === true.
function networkStatusOf(tx) {
  if (!tx) return 'not_found';
  return tx.successful === true ? 'successful' : 'failed';
}

// Sum the native XLM amount moved by a transaction, if any.
function networkAmountOf(tx) {
  if (!tx) return null;
  const ops = Array.isArray(tx.operations) ? tx.operations : [];
  let total = 0;
  let found = false;
  for (const op of ops) {
    if (op && op.type === 'payment' && op.asset_type === 'native' && op.amount) {
      const value = parseFloat(op.amount);
      if (!Number.isNaN(value)) {
        total += value;
        found = true;
      }
    }
  }
  return found ? Number(total.toFixed(7)) : null;
}

// Compare stored order data against the network result and list review flags.
function buildFlags(order, network) {
  const flags = [];
  if (!order.stellar_tx_hash) {
    flags.push({ field: 'stellar_tx_hash', issue: 'missing', message: 'Order has no stored transaction hash' });
  }
  if (network.status === 'not_found') {
    flags.push({ field: 'transaction', issue: 'missing', message: 'Transaction not found on the configured Stellar network' });
  }
  if (network.status === 'failed') {
    flags.push({ field: 'transaction', issue: 'mismatch', message: 'Network reports the transaction as failed' });
  }
  if (network.amount !== null && order.total_price !== null && order.total_price !== undefined) {
    const stored = Number(order.total_price);
    if (Math.abs(stored - network.amount) > 0.0000001) {
      flags.push({
        field: 'total_price',
        issue: 'mismatch',
        message: `Stored total ${stored} does not match network amount ${network.amount}`,
      });
    }
  }
  if (network.amount === null && order.stellar_tx_hash) {
    flags.push({ field: 'amount', issue: 'missing', message: 'Network transaction exposes no native payment amount' });
  }
  return flags;
}

async function lookupNetwork(txHash) {
  if (!txHash) return { status: 'not_found', amount: null, hash: null };
  try {
    const tx = await server.transactions().transaction(txHash).call();
    return { status: networkStatusOf(tx), amount: networkAmountOf(tx), hash: tx.hash || txHash };
  } catch (err) {
    if (err && err.response && err.response.status === 404) {
      return { status: 'not_found', amount: null, hash: txHash };
    }
    return { status: 'unavailable', amount: null, hash: txHash, error: err.message };
  }
}

// GET /api/admin/reconciliation/payments
router.get('/payments', auth, requireAdmin, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;

  const conditions = [];
  const params = [];

  if (req.query.status) {
    if (!ORDER_STATUSES.includes(req.query.status)) {
      return res.status(400).json({ error: `status must be one of: ${ORDER_STATUSES.join(', ')}` });
    }
    params.push(req.query.status);
    conditions.push(`o.status = $${params.length}`);
  }

  if (req.query.q) {
    const term = String(req.query.q).trim();
    params.push(`%${term}%`);
    const idx = params.length;
    conditions.push(`(CAST(o.id AS TEXT) LIKE $${idx} OR o.stellar_tx_hash LIKE $${idx})`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await db.query(
    `SELECT o.id, o.buyer_id, o.product_id, o.quantity, o.total_price, o.status,
            o.stellar_tx_hash, o.created_at,
            u.name AS buyer_name, u.email AS buyer_email,
            p.name AS product_name
     FROM orders o
     LEFT JOIN users u ON u.id = o.buyer_id
     LEFT JOIN products p ON p.id = o.product_id
     ${where}
     ORDER BY o.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  res.json({ page, limit, records: rows });
});

// GET /api/admin/reconciliation/payments/:id/network
router.get('/payments/:id/network', auth, requireAdmin, async (req, res) => {
  const { rows } = await db.query(
    `SELECT o.id, o.buyer_id, o.product_id, o.quantity, o.total_price, o.status,
            o.stellar_tx_hash, o.created_at,
            u.name AS buyer_name, u.email AS buyer_email,
            p.name AS product_name
     FROM orders o
     LEFT JOIN users u ON u.id = o.buyer_id
     LEFT JOIN products p ON p.id = o.product_id
     WHERE o.id = $1`,
    [req.params.id]
  );

  const order = rows[0];
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const network = await lookupNetwork(order.stellar_tx_hash);
  const flags = buildFlags(order, network);

  res.json({
    order,
    network,
    flags,
    needsReview: flags.length > 0,
  });
});

module.exports = router;
