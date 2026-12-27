const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { sendPayment, getBalance } = require('../utils/stellar');
const { decryptUserSecretKey } = require('../utils/crypto');
const deliverySlots = require('../services/deliverySlots');

// Run fn(q) atomically on Postgres; SQLite (single writer) runs statements directly.
async function withTx(fn) {
  if (!db.isPostgres) return fn((sql, params) => db.query(sql, params));
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const result = await fn((sql, params) => client.query(sql, params));
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// GET /api/bundles — public listing
router.get('/', async (req, res) => {
  const { rows: bundles } = await db.query(
    `SELECT b.*, u.name as farmer_name FROM bundles b
    JOIN users u ON b.farmer_id = u.id
    ORDER BY b.created_at DESC`
  );

  const data = await Promise.all(
    bundles.map(async (b) => {
      const { rows: items } = await db.query(
        `SELECT bi.*, p.name as product_name, p.unit, p.quantity as stock
        FROM bundle_items bi JOIN products p ON bi.product_id = p.id
        WHERE bi.bundle_id = $1`,
        [b.id]
      );
      return { ...b, items };
    })
  );
  res.json({ success: true, data });
});

// POST /api/bundles — farmer creates a bundle
router.post('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer')
    return err(res, 403, 'Only farmers can create bundles', 'forbidden');

  const { name, description, price, items } = req.body;
  if (!name || !name.trim()) return err(res, 400, 'name is required', 'validation_error');
  const bundlePrice = parseFloat(price);
  if (isNaN(bundlePrice) || bundlePrice <= 0)
    return err(res, 400, 'price must be a positive number', 'validation_error');
  if (!Array.isArray(items) || items.length === 0)
    return err(res, 400, 'items must be a non-empty array', 'validation_error');

  const invalidProductIds = [];
  for (const item of items) {
    if (!item.product_id || !Number.isInteger(item.quantity) || item.quantity < 1) {
      return err(
        res,
        400,
        'Each item needs product_id and a positive integer quantity',
        'validation_error'
      );
    }
    const product = (
      await db.query('SELECT id, farmer_id FROM products WHERE id = $1', [item.product_id])
    ).rows[0];
    if (!product || product.farmer_id !== req.user.id) {
      invalidProductIds.push(item.product_id);
    }
  }
  if (invalidProductIds.length > 0) {
    return err(res, 400, `Invalid product IDs: ${invalidProductIds.join(', ')}`, 'validation_error');
  }

  const id = await withTx(async (q) => {
    const { rows } = await q(
      'INSERT INTO bundles (farmer_id, name, description, price) VALUES ($1, $2, $3, $4) RETURNING id',
      [req.user.id, name.trim(), description || null, bundlePrice]
    );
    for (const item of items)
      await q('INSERT INTO bundle_items (bundle_id, product_id, quantity) VALUES ($1, $2, $3)', [
        rows[0].id,
        item.product_id,
        item.quantity,
      ]);
    return rows[0].id;
  });
  res.status(201).json({ success: true, id });
});

// DELETE /api/bundles/:id — farmer removes own bundle
router.delete('/:id', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const bundle = (
    await db.query('SELECT * FROM bundles WHERE id = $1 AND farmer_id = $2', [
      req.params.id,
      req.user.id,
    ])
  ).rows[0];
  if (!bundle) return err(res, 404, 'Bundle not found or not yours', 'not_found');
  await db.query('DELETE FROM bundles WHERE id = $1', [req.params.id]);
  res.json({ success: true });
});

// POST /api/orders/bundle — buyer purchases a bundle
router.post('/purchase', auth, async (req, res) => {
  if (req.user.role !== 'buyer')
    return err(res, 403, 'Only buyers can purchase bundles', 'forbidden');

  const { bundle_id, delivery_window_id, fulfillment_method = 'delivery' } = req.body;
  if (!Number.isInteger(bundle_id) || bundle_id < 1)
    return err(res, 400, 'bundle_id must be a positive integer', 'validation_error');
  if (!['pickup', 'delivery'].includes(fulfillment_method))
    return err(res, 400, 'fulfillment_method must be pickup or delivery', 'validation_error');
  if (delivery_window_id != null && (!Number.isInteger(delivery_window_id) || delivery_window_id < 1))
    return err(res, 400, 'delivery_window_id must be a positive integer', 'validation_error');
  if (delivery_window_id != null && fulfillment_method === 'pickup')
    return err(res, 400, 'Delivery windows are only available for delivery orders', 'invalid_delivery_window');

  const bundle = (
    await db.query(
      `SELECT b.*, u.stellar_public_key as farmer_wallet, s.pickup_enabled,
      ${deliverySlots.openWindowExistsSql('b.farmer_id', '$2')} AS delivery_window_required
    FROM bundles b JOIN users u ON b.farmer_id = u.id
    LEFT JOIN farmer_fulfillment_settings s ON s.farmer_id = b.farmer_id
    WHERE b.id = $1`,
      [bundle_id, new Date().toISOString()]
    )
  ).rows[0];
  if (!bundle) return err(res, 404, 'Bundle not found', 'not_found');
  if (fulfillment_method === 'pickup' && !bundle.pickup_enabled)
    return err(res, 409, 'This farmer does not offer pickup', 'fulfillment_unavailable');
  if (fulfillment_method === 'delivery' && !delivery_window_id && bundle.delivery_window_required)
    return err(res, 409, 'Choose a delivery window before ordering from this farmer', 'delivery_window_required');

  const { rows: items } = await db.query(
    `SELECT bi.*, p.quantity as stock, p.name as product_name
    FROM bundle_items bi JOIN products p ON bi.product_id = p.id
    WHERE bi.bundle_id = $1`,
    [bundle_id]
  );

  // Check stock for all items
  for (const item of items) {
    if (item.stock < item.quantity)
      return err(res, 400, `Insufficient stock for "${item.product_name}"`, 'insufficient_stock');
  }

  const buyer = (await db.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0];
  const balance = await getBalance(buyer.stellar_public_key);
  if (balance < bundle.price + 0.00001)
    return res
      .status(402)
      .json({ success: false, message: 'Insufficient XLM balance', code: 'insufficient_balance' });

  let hold = null;
  if (delivery_window_id) {
    try {
      hold = await deliverySlots.holdSlot({
        windowId: delivery_window_id,
        buyerId: req.user.id,
        farmerId: bundle.farmer_id,
      });
    } catch (e) {
      if (!e.slotError) throw e;
      return err(res, e.status, e.message, e.code);
    }
  }

  // Atomically decrement stock for all items and create bundle_order record
  let orderId;
  try {
    orderId = await withTx(async (q) => {
      for (const item of items) {
        const result = await q(
          'UPDATE products SET quantity = quantity - $1 WHERE id = $2 AND quantity >= $3',
          [item.quantity, item.product_id, item.quantity]
        );
        if (!result.rowCount) throw new Error(`Insufficient stock for "${item.product_name}"`);
      }
      const windowId = hold
        ? await deliverySlots.claimSlot(
            { query: q },
            { reservationId: hold.id, buyerId: req.user.id, farmerId: bundle.farmer_id }
          )
        : null;
      const { rows } = await q(
        `INSERT INTO bundle_orders (buyer_id, bundle_id, total_price, status, delivery_window_id, delivery_reservation_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [req.user.id, bundle_id, bundle.price, 'pending', windowId, hold?.id || null]
      );
      return rows[0].id;
    });
  } catch (e) {
    await deliverySlots.settleSlotSafely(hold?.id);
    if (e.slotError) return err(res, e.status, e.message, e.code);
    return err(res, 400, e.message, 'insufficient_stock');
  }

  try {
    const txHash = await sendPayment({
      senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
      receiverPublicKey: bundle.farmer_wallet,
      amount: bundle.price,
      memo: `Bundle#${orderId}`,
    });

    await db.query('UPDATE bundle_orders SET status = $1, stellar_tx_hash = $2 WHERE id = $3', [
      'paid',
      txHash,
      orderId,
    ]);
    await deliverySlots.settleSlotSafely(hold?.id);

    res.json({ success: true, orderId, txHash, totalPrice: bundle.price });
  } catch (e) {
    await withTx(async (q) => {
      await q('UPDATE bundle_orders SET status = $1 WHERE id = $2', ['failed', orderId]);
      for (const item of items)
        await q('UPDATE products SET quantity = quantity + $1 WHERE id = $2', [
          item.quantity,
          item.product_id,
        ]);
    });
    await deliverySlots.settleSlotSafely(hold?.id);
    res
      .status(402)
      .json({
        success: false,
        message: 'Payment failed: ' + e.message,
        code: 'payment_failed',
        orderId,
      });
  }
});

// GET /api/bundles/orders — buyer's bundle order history
router.get('/orders', auth, async (req, res) => {
  const { rows: data } = await db.query(
    `SELECT bo.*, b.name as bundle_name, b.description as bundle_description,
      dw.starts_at as delivery_window_starts_at, dw.ends_at as delivery_window_ends_at,
      dw.timezone as delivery_window_timezone, dsr.status as delivery_slot_status
    FROM bundle_orders bo JOIN bundles b ON bo.bundle_id = b.id
    LEFT JOIN delivery_windows dw ON dw.id = bo.delivery_window_id
    LEFT JOIN delivery_slot_reservations dsr ON dsr.id = bo.delivery_reservation_id
    WHERE bo.buyer_id = $1
    ORDER BY bo.created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, data });
});

module.exports = router;
