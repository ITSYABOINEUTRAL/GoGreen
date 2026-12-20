const router = require('express').Router();
const crypto = require('crypto');
const auth = require('../middleware/auth');
const db = require('../db/schema');
const { broadcastStockUpdate } = require('../utils/stockUpdates');

const RESERVATION_TTL_MS = 10 * 60 * 1000;

function buyerOnly(req, res, next) {
  if (req.user?.role !== 'buyer') return res.status(403).json({ success: false, code: 'buyer_required' });
  next();
}

router.use(auth, buyerOnly);

router.get('/', async (req, res) => {
  const { rows } = await db.query(
    `SELECT c.product_id, c.quantity AS cart_quantity, p.name, p.price, p.quantity AS stock,
            p.active, p.unit, p.flash_sale_price, p.flash_sale_starts_at, p.flash_sale_ends_at,
            p.farmer_id, u.name AS farmer_name
     FROM buyer_cart_items c
     LEFT JOIN products p ON p.id = c.product_id
     LEFT JOIN users u ON u.id = p.farmer_id
     WHERE c.buyer_id = $1 ORDER BY c.updated_at DESC, c.product_id`,
    [req.user.id]
  );
  const now = Date.now();
  return res.json({
    success: true,
    items: rows.map((item) => {
      const saleActive = item.flash_sale_price != null && item.flash_sale_ends_at &&
        new Date(item.flash_sale_ends_at).getTime() > now &&
        (!item.flash_sale_starts_at || new Date(item.flash_sale_starts_at).getTime() <= now);
      const available = item.name != null && item.active !== false && item.active !== 0 && Number(item.stock) >= item.cart_quantity;
      return {
        ...item,
        available,
        availability_message: item.name == null ? 'This product is no longer available' :
          !item.active ? 'This product is inactive' : Number(item.stock) < item.cart_quantity ? 'Not enough stock for this quantity' : null,
        current_unit_price: saleActive ? Number(item.flash_sale_price) : Number(item.price || 0),
      };
    }),
  });
});

router.put('/items/:productId', async (req, res) => {
  const productId = Number(req.params.productId);
  const quantity = Number(req.body?.quantity);
  if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) {
    return res.status(400).json({ success: false, code: 'invalid_cart_item', message: 'Choose a product and a quantity from 1 to 99.' });
  }
  const { rows: productRows } = await db.query('SELECT id, active FROM products WHERE id = $1', [productId]);
  if (!productRows[0] || !productRows[0].active) return res.status(404).json({ success: false, code: 'product_unavailable' });
  await db.query(
    `INSERT INTO buyer_cart_items (buyer_id, product_id, quantity, updated_at)
     VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
     ON CONFLICT (buyer_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = CURRENT_TIMESTAMP`,
    [req.user.id, productId, quantity]
  );
  return res.json({ success: true });
});

router.delete('/items/:productId', async (req, res) => {
  await db.query('DELETE FROM buyer_cart_items WHERE buyer_id = $1 AND product_id = $2', [req.user.id, Number(req.params.productId)]);
  return res.json({ success: true });
});

router.post('/reservations', async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const reservationId = typeof req.body?.reservation_id === 'string' ? req.body.reservation_id : crypto.randomUUID();
  if (!items.length || items.length > 50) return res.status(400).json({ success: false, code: 'invalid_reservation' });
  const normalized = new Map();
  for (const item of items) {
    const productId = Number(item?.product_id);
    const quantity = Number(item?.quantity);
    if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) {
      return res.status(400).json({ success: false, code: 'invalid_reservation_item' });
    }
    const totalQuantity = (normalized.get(productId) || 0) + quantity;
    if (totalQuantity > 99) return res.status(400).json({ success: false, code: 'invalid_reservation_item' });
    normalized.set(productId, totalQuantity);
  }

  const stockChanges = await db.withTransaction(async (tx) => {
    const { rows: existing } = await tx.query('SELECT id FROM inventory_reservations WHERE id = $1 AND buyer_id = $2', [reservationId, req.user.id]);
    if (existing.length) {
      const { rows: active } = await tx.query("SELECT product_id, quantity FROM inventory_reservation_items WHERE reservation_id = $1 AND status = 'active'", [reservationId]);
      const sameItems = active.length === normalized.size && active.every((item) => normalized.get(Number(item.product_id)) === Number(item.quantity));
      if (!sameItems) throw Object.assign(new Error('Reservation retry does not match its original items'), { status: 409 });
      return [];
    }
    const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS).toISOString();
    await tx.query('INSERT INTO inventory_reservations (id, buyer_id, expires_at) VALUES ($1, $2, $3)', [reservationId, req.user.id, expiresAt]);
    const changes = [];
    for (const [productId, quantity] of normalized) {
      const { rows } = await tx.query(
        `UPDATE products SET quantity = quantity - $1
         WHERE id = $2 AND quantity >= $1 AND active = true
           AND (available_from IS NULL OR available_from <= CURRENT_TIMESTAMP)
           AND (available_until IS NULL OR available_until >= CURRENT_TIMESTAMP)
           AND (best_before IS NULL OR best_before >= CURRENT_DATE)
         RETURNING quantity`,
        [quantity, productId]
      );
      if (!rows.length) throw Object.assign(new Error(`Product ${productId} is unavailable or has insufficient stock`), { status: 409 });
      await tx.query('INSERT INTO inventory_reservation_items (reservation_id, product_id, quantity) VALUES ($1, $2, $3)', [reservationId, productId, quantity]);
      changes.push({ productId, quantity: rows[0].quantity });
    }
    return changes;
  }).catch((error) => {
    if (error.status) throw error;
    throw error;
  });
  for (const change of stockChanges) broadcastStockUpdate(change.productId, change.quantity);
  const { rows } = await db.query('SELECT expires_at FROM inventory_reservations WHERE id = $1', [reservationId]);
  return res.status(201).json({ success: true, reservation_id: reservationId, expires_at: rows[0]?.expires_at });
});

async function releaseReservation(reservationId, buyerId, terminalStatus = 'released') {
  return db.withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `UPDATE inventory_reservation_items SET status = $3
       WHERE reservation_id = $1 AND status = 'active'
         AND EXISTS (SELECT 1 FROM inventory_reservations r WHERE r.id = $1 AND r.buyer_id = $2)
       RETURNING product_id, quantity`,
      [reservationId, buyerId, terminalStatus]
    );
    const changes = [];
    for (const item of rows) {
      const { rows: stockRows } = await tx.query('UPDATE products SET quantity = quantity + $1 WHERE id = $2 RETURNING quantity', [item.quantity, item.product_id]);
      if (stockRows[0]) changes.push({ productId: item.product_id, quantity: stockRows[0].quantity });
    }
    return changes;
  });
}

router.delete('/reservations/:id', async (req, res) => {
  const changes = await releaseReservation(req.params.id, req.user.id);
  for (const change of changes) broadcastStockUpdate(change.productId, change.quantity);
  return res.json({ success: true, released: changes.length });
});

async function releaseExpiredReservations() {
  const expiredPredicate = db.isPostgres ? 'expires_at <= CURRENT_TIMESTAMP' : 'datetime(expires_at) <= CURRENT_TIMESTAMP';
  const { rows: reservations } = await db.query(
    `SELECT id, buyer_id FROM inventory_reservations WHERE ${expiredPredicate}`
  );
  let released = 0;
  for (const reservation of reservations) {
    const changes = await releaseReservation(reservation.id, reservation.buyer_id, 'expired');
    for (const change of changes) broadcastStockUpdate(change.productId, change.quantity);
    released += changes.length;
  }
  return released;
}

module.exports = router;
module.exports.releaseExpiredReservations = releaseExpiredReservations;
module.exports.releaseReservation = releaseReservation;
