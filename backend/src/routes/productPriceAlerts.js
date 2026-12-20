'use strict';

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { sendPushToUser } = require('../utils/pushNotifications');

router.use(auth);

router.get('/', async (req, res) => {
  const { rows } = await db.query(
    `SELECT a.*, p.name AS product_name, p.price AS current_price
     FROM product_price_alerts a JOIN products p ON p.id = a.product_id
     WHERE a.buyer_id = $1 ORDER BY a.created_at DESC`, [req.user.id]);
  res.json({ success: true, data: rows });
});

router.post('/', async (req, res) => {
  const productId = Number.parseInt(req.body.product_id, 10);
  const target = Number(req.body.target_price);
  if (!Number.isInteger(productId) || productId < 1 || !Number.isFinite(target) || target <= 0)
    return err(res, 400, 'product_id and a positive target_price are required', 'validation_error');
  const product = (await db.query('SELECT id, price FROM products WHERE id = $1 AND active = true', [productId])).rows[0];
  if (!product) return err(res, 404, 'Product not found', 'not_found');
  const active = req.body.active === undefined ? true : !!req.body.active;
  const { rows } = await db.query(
    `INSERT INTO product_price_alerts (buyer_id, product_id, target_price, active)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (buyer_id, product_id) DO UPDATE SET target_price = EXCLUDED.target_price,
       active = EXCLUDED.active, last_notified_at = NULL
     RETURNING *`, [req.user.id, productId, target, db.isPostgres ? active : Number(active)]);
  res.status(201).json({ success: true, data: rows[0] });
});

router.patch('/:id', async (req, res) => {
  const allowed = {};
  if (req.body.target_price !== undefined) {
    const target = Number(req.body.target_price);
    if (!Number.isFinite(target) || target <= 0) return err(res, 400, 'target_price must be positive', 'validation_error');
    allowed.target_price = target;
    allowed.last_notified_at = null;
  }
  if (req.body.active !== undefined) allowed.active = db.isPostgres ? !!req.body.active : Number(!!req.body.active);
  if (!Object.keys(allowed).length) return err(res, 400, 'No alert fields supplied', 'validation_error');
  const keys = Object.keys(allowed);
  const { rows } = await db.query(`UPDATE product_price_alerts SET ${keys.map((k,i)=>`${k} = $${i+1}`).join(', ')} WHERE id = $${keys.length+1} AND buyer_id = $${keys.length+2} RETURNING *`, [...Object.values(allowed), req.params.id, req.user.id]);
  if (!rows[0]) return err(res, 404, 'Price alert not found', 'not_found');
  res.json({ success: true, data: rows[0] });
});

router.delete('/:id', async (req, res) => {
  const { rowCount } = await db.query('DELETE FROM product_price_alerts WHERE id = $1 AND buyer_id = $2', [req.params.id, req.user.id]);
  if (!rowCount) return err(res, 404, 'Price alert not found', 'not_found');
  res.json({ success: true });
});

async function evaluatePriceCrossing(productId, newPrice) {
  const inactive = db.isPostgres ? false : 0;
  const active = db.isPostgres ? true : 1;
  await db.query('UPDATE product_price_alerts SET last_notified_at = NULL WHERE product_id = $1 AND active = $2 AND target_price < $3', [productId, active, newPrice]);
  const { rows } = await db.query(
    `UPDATE product_price_alerts SET last_notified_at = CURRENT_TIMESTAMP
     WHERE product_id = $1 AND active = $2 AND target_price >= $3 AND last_notified_at IS NULL
     RETURNING buyer_id, target_price`, [productId, active, newPrice]);
  const product = (await db.query('SELECT name FROM products WHERE id = $1', [productId])).rows[0];
  await Promise.all(rows.map(({ buyer_id, target_price }) => sendPushToUser(buyer_id, {
    title: 'Your price alert was reached',
    body: `${product?.name || 'A product'} is now ${newPrice} XLM (target ${target_price} XLM).`,
    url: `/product/${productId}`,
  }).catch(() => {})));
  return rows.length;
}

module.exports = router;
module.exports.evaluatePriceCrossing = evaluatePriceCrossing;
