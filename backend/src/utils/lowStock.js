'use strict';

/**
 * Low-stock alerts, evaluated after every stock-changing path.
 *
 * A listing alerts when its quantity falls to or below its threshold. The
 * `low_stock_alerted` flag is claimed with a conditional UPDATE, so concurrent
 * or repeated evaluations send at most one alert per crossing. Once the
 * quantity rises above the threshold the flag is cleared and the next downward
 * crossing alerts again. A threshold of 0 (or NULL) disables alerts.
 */

const db = require('../db/schema');
const logger = require('../logger');
const { sendLowStockAlert } = require('./mailer');
const { sendPushToUser } = require('./pushNotifications');

/**
 * @param {number|string} productId
 * @returns {Promise<'disabled'|'ok'|'rearmed'|'already_alerted'|'alerted'|'missing'>}
 */
async function evaluateLowStock(productId) {
  try {
    const { rows } = await db.query(
      `SELECT p.id, p.name, p.quantity, p.unit, p.low_stock_threshold, p.low_stock_alerted,
              u.id AS farmer_id, u.name AS farmer_name, u.email AS farmer_email
       FROM products p JOIN users u ON u.id = p.farmer_id
       WHERE p.id = $1`,
      [productId],
    );
    const product = rows[0];
    if (!product) return 'missing';

    const threshold = Number(product.low_stock_threshold) || 0;
    const alerted = product.low_stock_alerted === true || Number(product.low_stock_alerted) === 1;

    if (threshold <= 0) {
      // Alerts are off. Clear a stale flag so turning them back on starts fresh.
      if (alerted) await db.query('UPDATE products SET low_stock_alerted = 0 WHERE id = $1', [product.id]);
      return 'disabled';
    }
    if (Number(product.quantity) > threshold) {
      if (!alerted) return 'ok';
      await db.query('UPDATE products SET low_stock_alerted = 0 WHERE id = $1', [product.id]);
      return 'rearmed';
    }
    if (alerted) return 'already_alerted';

    // Claim the alert. Only the caller whose UPDATE changes the row sends it.
    const { rowCount } = await db.query(
      'UPDATE products SET low_stock_alerted = 1 WHERE id = $1 AND COALESCE(low_stock_alerted, 0) = 0',
      [product.id],
    );
    if (!rowCount) return 'already_alerted';

    const farmer = { id: product.farmer_id, name: product.farmer_name, email: product.farmer_email };
    Promise.resolve(sendLowStockAlert({ product, farmer })).catch((e) =>
      logger.error('[low-stock] Email alert failed', { productId: product.id, error: e.message }),
    );
    Promise.resolve(
      sendPushToUser(farmer.id, {
        title: 'Low stock',
        body: `${product.name} is down to ${product.quantity} ${product.unit || 'unit'} (alert at ${threshold}).`,
        url: '/dashboard',
      }),
    ).catch((e) => logger.error('[low-stock] Push alert failed', { productId: product.id, error: e.message }));
    return 'alerted';
  } catch (e) {
    logger.error('[low-stock] Evaluation failed', { productId, error: e.message });
    return 'missing';
  }
}

module.exports = { evaluateLowStock };
