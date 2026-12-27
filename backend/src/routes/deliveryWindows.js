'use strict';
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const deliverySlots = require('../services/deliverySlots');

const MAX_CAPACITY = 10000;
const WINDOW_COLUMNS = 'id, farmer_id, starts_at, ends_at, cutoff_at, timezone, capacity, reserved_count, active';
const isId = (value) => /^[1-9]\d{0,9}$/.test(String(value));

function isTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Normalizes a window's fields, or returns { error }. Times must carry an offset. */
function parseWindow({ starts_at, ends_at, cutoff_at, capacity, timezone }) {
  const times = [starts_at, ends_at, cutoff_at].map((value) =>
    (value instanceof Date ? value.getTime()
      : /T.*(Z|[+-]\d{2}:?\d{2})$/i.test(String(value)) ? Date.parse(value) : NaN));
  if (!times.every(Number.isFinite)) return { error: 'starts_at, ends_at and cutoff_at must be ISO 8601 times with an offset' };
  const [start, end, cutoff] = times;
  if (end <= start) return { error: 'The window must end after it starts' };
  if (cutoff >= start) return { error: 'The order cutoff must be before the window starts' };
  const cap = Number(capacity);
  if (!Number.isInteger(cap) || cap < 1 || cap > MAX_CAPACITY) return { error: `capacity must be a whole number from 1 to ${MAX_CAPACITY}` };
  if (!isTimeZone(timezone)) return { error: 'timezone must be an IANA time zone such as Africa/Lagos' };
  const [starts, ends, cutoffAt] = times.map((ms) => new Date(ms).toISOString());
  return { value: { starts_at: starts, ends_at: ends, cutoff_at: cutoffAt, capacity: cap, timezone } };
}

router.get('/settings', auth, async (req, res) => {
  const farmerId = req.user.role === 'farmer' ? req.user.id : Number.parseInt(req.query.farmer_id, 10);
  if (!Number.isInteger(Number(farmerId)) || Number(farmerId) < 1) return err(res, 400, 'farmer_id is required', 'validation_error');
  const { rows } = await db.query('SELECT * FROM farmer_fulfillment_settings WHERE farmer_id=$1', [farmerId]);
  return res.json({ success: true, data: rows[0] || { farmer_id: Number(farmerId), pickup_enabled: false, delivery_enabled: true, delivery_fee: 0, pickup_instructions: '' } });
});

router.put('/settings', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can manage fulfillment settings', 'forbidden');
  const pickup = !!req.body.pickup_enabled, delivery = !!req.body.delivery_enabled;
  const fee = Number(req.body.delivery_fee ?? 0);
  if ((!pickup && !delivery) || !Number.isFinite(fee) || fee < 0) return err(res, 400, 'Enable pickup or delivery and provide a non-negative delivery fee', 'validation_error');
  const { rows } = await db.query(`INSERT INTO farmer_fulfillment_settings (farmer_id,pickup_enabled,delivery_enabled,delivery_fee,pickup_instructions)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (farmer_id) DO UPDATE SET pickup_enabled=EXCLUDED.pickup_enabled, delivery_enabled=EXCLUDED.delivery_enabled, delivery_fee=EXCLUDED.delivery_fee, pickup_instructions=EXCLUDED.pickup_instructions RETURNING *`,
    [req.user.id, db.isPostgres ? pickup : Number(pickup), db.isPostgres ? delivery : Number(delivery), fee, String(req.body.pickup_instructions || '').slice(0, 500)]);
  res.json({ success: true, data: rows[0] });
});

/**
 * @swagger
 * /api/v1/delivery-windows:
 *   get:
 *     summary: List a farmer's bookable delivery windows
 *     description: >
 *       Only windows that start in the future, are before their order cutoff and still have
 *       capacity. `selection_required` is true when the farmer has open windows, full or not:
 *       a delivery order must then name one.
 *     tags: [Delivery windows]
 *     parameters:
 *       - { in: query, name: farmer_id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Bookable windows, soonest first
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 selection_required: { type: boolean }
 *                 data: { type: array, items: { $ref: '#/components/schemas/DeliveryWindow' } }
 */
router.get('/', async (req, res) => {
  if (!isId(req.query.farmer_id)) return err(res, 400, 'farmer_id is required', 'validation_error');
  // Bind the time: SQLite stores ISO strings, which do not sort against CURRENT_TIMESTAMP's format.
  const now = new Date().toISOString();
  const { rows } = await db.query(
    `SELECT w.id, w.farmer_id, w.starts_at, w.ends_at, w.timezone, w.capacity, w.cutoff_at,
            w.capacity - w.reserved_count + (
              SELECT COUNT(*) FROM delivery_slot_reservations r
              WHERE r.window_id = w.id AND r.status = 'held' AND r.expires_at <= $2) AS remaining
     FROM delivery_windows w
     WHERE w.farmer_id = $1 AND w.active = true AND w.starts_at > $2 AND w.cutoff_at > $2
     ORDER BY w.starts_at, w.id`, [Number(req.query.farmer_id), now]);
  const windows = rows.map((row) => ({ ...row, remaining: Number(row.remaining) }));
  res.json({ success: true, selection_required: windows.length > 0, data: windows.filter((w) => w.remaining > 0) });
});

/**
 * @swagger
 * /api/v1/delivery-windows/mine:
 *   get:
 *     summary: List the farmer's own windows with their bookings
 *     description: Windows that have not ended yet, including full and closed ones.
 *     tags: [Delivery windows]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Windows, each with a bookings array }
 *       403: { description: Farmers only }
 */
router.get('/mine', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const params = [req.user.id, new Date().toISOString()];
  const { rows: windows } = await db.query(
    `SELECT ${WINDOW_COLUMNS} FROM delivery_windows WHERE farmer_id = $1 AND ends_at > $2 ORDER BY starts_at, id`, params);
  const { rows: slots } = await db.query(
    `SELECT r.id, r.window_id, r.status, r.expires_at, u.name AS buyer_name
     FROM delivery_slot_reservations r
     JOIN delivery_windows w ON w.id = r.window_id
     JOIN users u ON u.id = r.buyer_id
     WHERE w.farmer_id = $1 AND w.ends_at > $2
       AND (r.status IN ('pending', 'confirmed') OR (r.status = 'held' AND r.expires_at > $2))
     ORDER BY r.created_at, ${db.isPostgres ? 'r.ctid' : 'r.rowid'}`, params);
  const { rows: orders } = await db.query(
    `SELECT o.delivery_reservation_id, o.id, o.status, o.quantity, p.name AS name, 'order' AS kind
     FROM orders o JOIN products p ON p.id = o.product_id
     JOIN delivery_windows w ON w.id = o.delivery_window_id
     WHERE w.farmer_id = $1 AND w.ends_at > $2
     UNION ALL
     SELECT bo.delivery_reservation_id, bo.id, bo.status, 1, b.name, 'bundle'
     FROM bundle_orders bo JOIN bundles b ON b.id = bo.bundle_id
     JOIN delivery_windows w ON w.id = bo.delivery_window_id
     WHERE w.farmer_id = $1 AND w.ends_at > $2`, params);
  const bookings = slots.map(({ window_id, ...slot }) => ({
    ...slot,
    window_id,
    orders: orders.filter((o) => o.delivery_reservation_id === slot.id)
      .map(({ delivery_reservation_id: _id, ...order }) => order),
  }));
  res.json({
    success: true,
    data: windows.map((window) => {
      const own = bookings.filter((b) => b.window_id === window.id);
      return { ...window, remaining: Math.max(0, window.capacity - own.length), bookings: own };
    }),
  });
});

/**
 * @swagger
 * /api/v1/delivery-windows:
 *   post:
 *     summary: Publish a delivery window (farmer only)
 *     tags: [Delivery windows]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/DeliveryWindowInput' }
 *     responses:
 *       201: { description: Window published }
 *       400: { description: Invalid times, capacity or time zone }
 *       403: { description: Farmers only }
 */
router.post('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can publish delivery windows', 'forbidden');
  const { value, error } = parseWindow({ timezone: 'UTC', ...req.body });
  if (error) return err(res, 400, error, 'validation_error');
  if (Date.parse(value.cutoff_at) <= Date.now()) return err(res, 400, 'The order cutoff must be in the future', 'validation_error');
  const { rows } = await db.query(
    `INSERT INTO delivery_windows (farmer_id, starts_at, ends_at, cutoff_at, capacity, timezone)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${WINDOW_COLUMNS}`,
    [req.user.id, value.starts_at, value.ends_at, value.cutoff_at, value.capacity, value.timezone]);
  res.status(201).json({ success: true, data: rows[0] });
});

/**
 * @swagger
 * /api/v1/delivery-windows/{id}:
 *   patch:
 *     summary: Change, close or reopen a window (its farmer only)
 *     description: >
 *       Capacity cannot go below the slots already taken, and the times and time zone are fixed
 *       once a buyer has a slot. `active: false` stops new bookings and keeps existing ones.
 *     tags: [Delivery windows]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/DeliveryWindowInput' }
 *     responses:
 *       200: { description: Updated window }
 *       400: { description: Invalid times, capacity or time zone }
 *       404: { description: No such window for this farmer }
 *       409: { description: window_has_bookings or capacity_below_reserved }
 */
router.patch('/:id', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  if (!isId(req.params.id)) return err(res, 404, 'Delivery window not found', 'not_found');
  const body = req.body || {};
  if (body.active !== undefined && typeof body.active !== 'boolean') return err(res, 400, 'active must be true or false', 'validation_error');

  const result = await db.withTransaction(async (tx) => {
    // The same lock checkout takes, so capacity cannot drop below a slot being booked.
    let current = await deliverySlots.lockWindow(tx, Number(req.params.id));
    if (!current || String(current.farmer_id) !== String(req.user.id)) return [404, 'Delivery window not found', 'not_found'];
    await deliverySlots.sweepWindow(tx, current.id, new Date().toISOString());
    current = await deliverySlots.lockWindow(tx, current.id);

    const { value, error } = parseWindow({ ...current, ...body });
    if (error) return [400, error, 'validation_error'];
    const moved = (field) => Date.parse(value[field]) !== new Date(current[field]).getTime();
    if (moved('cutoff_at') && Date.parse(value.cutoff_at) <= Date.now()) return [400, 'The order cutoff must be in the future', 'validation_error'];
    if (current.reserved_count > 0 && (moved('starts_at') || moved('ends_at') || value.timezone !== current.timezone))
      return [409, 'Buyers have booked this window, so its time cannot change', 'window_has_bookings'];
    if (value.capacity < current.reserved_count)
      return [409, `${current.reserved_count} slot(s) are already taken`, 'capacity_below_reserved'];

    const active = body.active === undefined ? !!current.active : body.active;
    const { rows } = await tx.query(
      `UPDATE delivery_windows SET starts_at=$1, ends_at=$2, cutoff_at=$3, capacity=$4, timezone=$5, active=$6
       WHERE id=$7 RETURNING ${WINDOW_COLUMNS}`,
      [value.starts_at, value.ends_at, value.cutoff_at, value.capacity, value.timezone, db.isPostgres ? active : Number(active), current.id]);
    return { window: rows[0] };
  });
  if (Array.isArray(result)) return err(res, ...result);
  res.json({ success: true, data: result.window });
});

/**
 * @swagger
 * /api/v1/delivery-windows/{id}/reservations:
 *   post:
 *     summary: Hold a slot during checkout (buyer only)
 *     description: >
 *       Holds one slot for up to 10 minutes, never past the cutoff. Pass the returned id as
 *       `delivery_reservation_id` to POST /orders; lines of one checkout may share it. Asking
 *       again for the same window returns the hold the buyer already has.
 *     tags: [Delivery windows]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       201: { description: "Slot held: reservation_id, window_id and expires_at" }
 *       403: { description: Buyers only }
 *       409: { description: delivery_window_unavailable (full, closed or past its cutoff) }
 */
router.post('/:id/reservations', auth, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Only buyers can reserve a delivery slot', 'forbidden');
  if (!isId(req.params.id)) return err(res, 404, 'Delivery window not found', 'not_found');
  try {
    const hold = await deliverySlots.holdSlot({ windowId: Number(req.params.id), buyerId: req.user.id, reuse: true });
    return res.status(201).json({ success: true, reservation_id: hold.id, window_id: hold.window_id, expires_at: hold.expires_at });
  } catch (error) {
    if (!error.slotError) throw error;
    return err(res, error.status, error.message, error.code);
  }
});

/**
 * @swagger
 * /api/v1/delivery-windows/reservations/{reservationId}:
 *   delete:
 *     summary: Release a held slot (its buyer only)
 *     description: A slot that a pending or paid order uses is kept.
 *     tags: [Delivery windows]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: reservationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: The reservation's status after the call }
 *       404: { description: No such reservation for this buyer }
 */
router.delete('/reservations/:reservationId', auth, async (req, res) => {
  const status = await deliverySlots.releaseHold(req.params.reservationId, req.user.id);
  if (!status) return err(res, 404, 'Reservation not found', 'not_found');
  res.json({ success: true, status });
});

module.exports = router;
