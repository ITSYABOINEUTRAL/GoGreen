'use strict';

/**
 * Delivery slot reservations (#336).
 *
 * A window's `reserved_count` is only ever changed together with a row in
 * delivery_slot_reservations, inside a transaction that first locks the window
 * row. The increment itself is conditional on `reserved_count < capacity`, so
 * concurrent checkouts cannot take more slots than the window has.
 *
 * Lifecycle: held (time-limited) → pending (attached to an unpaid order) →
 * confirmed (paid), or back to the window as released / expired.
 */

const crypto = require('crypto');
const db = require('../db/schema');
const logger = require('../logger');

const HOLD_TTL_MS = 10 * 60 * 1000;
const ACTIVE = ['held', 'pending', 'confirmed'];
const DEAD_ORDER_STATUSES = ['failed', 'payment_failed', 'cancelled', 'refunded'];

function slotError(status, code, message) {
  return Object.assign(new Error(message), { status, code, slotError: true });
}

const unavailable = () =>
  slotError(409, 'delivery_window_unavailable', 'The selected delivery window is full or closed');
const holdExpired = () =>
  slotError(409, 'delivery_reservation_expired', 'Your delivery slot hold has expired. Choose a delivery window again.');

/** SQL: does this farmer have a window that is still open for booking, full or not? */
function openWindowExistsSql(farmerColumn, nowParam) {
  return `EXISTS (SELECT 1 FROM delivery_windows odw WHERE odw.farmer_id = ${farmerColumn}
    AND odw.active = true AND odw.starts_at > ${nowParam} AND odw.cutoff_at > ${nowParam})`;
}

async function lockWindow(tx, windowId) {
  // SQLite transactions are BEGIN IMMEDIATE, so the write lock is already held.
  const { rows } = await tx.query(
    `SELECT * FROM delivery_windows WHERE id = $1${db.isPostgres ? ' FOR NO KEY UPDATE' : ''}`,
    [windowId]
  );
  return rows[0] || null;
}

/** Returns timed-out holds to a locked window. */
async function sweepWindow(tx, windowId, now) {
  const { rowCount } = await tx.query(
    `UPDATE delivery_slot_reservations SET status = 'expired'
     WHERE window_id = $1 AND status = 'held' AND expires_at <= $2`,
    [windowId, now]
  );
  if (rowCount) {
    await tx.query('UPDATE delivery_windows SET reserved_count = reserved_count - $1 WHERE id = $2', [rowCount, windowId]);
  }
  return rowCount;
}

async function takeSlot(tx, windowId) {
  const { rowCount } = await tx.query(
    'UPDATE delivery_windows SET reserved_count = reserved_count + 1 WHERE id = $1 AND reserved_count < capacity',
    [windowId]
  );
  return rowCount > 0;
}

/**
 * Holds one slot for a buyer. With `reuse`, an unexpired hold the buyer already
 * has on the window is returned instead of taking a second slot.
 */
async function holdSlot({ windowId, buyerId, farmerId = null, reuse = false }) {
  return db.withTransaction(async (tx) => {
    const window = await lockWindow(tx, windowId);
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const cutoffMs = window ? new Date(window.cutoff_at).getTime() : 0;
    if (!window || !window.active || cutoffMs <= nowMs || new Date(window.starts_at).getTime() <= nowMs ||
        (farmerId != null && String(window.farmer_id) !== String(farmerId))) throw unavailable();

    await sweepWindow(tx, windowId, now);
    if (reuse) {
      const { rows } = await tx.query(
        "SELECT id, window_id, expires_at FROM delivery_slot_reservations WHERE window_id = $1 AND buyer_id = $2 AND status = 'held'",
        [windowId, buyerId]
      );
      if (rows[0]) return rows[0];
    }
    if (!(await takeSlot(tx, windowId))) throw unavailable();

    // A hold never outlives the cutoff.
    const expiresAt = new Date(Math.min(nowMs + HOLD_TTL_MS, cutoffMs)).toISOString();
    const id = crypto.randomUUID();
    await tx.query(
      "INSERT INTO delivery_slot_reservations (id, window_id, buyer_id, status, expires_at) VALUES ($1, $2, $3, 'held', $4)",
      [id, windowId, buyerId, expiresAt]
    );
    return { id, window_id: window.id, expires_at: expiresAt };
  });
}

/**
 * Attaches an order to a hold; call it in the transaction that inserts the order.
 * Several lines of one checkout may share a slot (it is one delivery), but only
 * until the hold's original expiry, so a paid slot cannot be reused later.
 * @returns {Promise<number>} the window id
 */
async function claimSlot(tx, { reservationId, buyerId, farmerId }) {
  const find = async () => (await tx.query(
    'SELECT * FROM delivery_slot_reservations WHERE id = $1 AND buyer_id = $2', [reservationId, buyerId]
  )).rows[0];
  const found = await find();
  if (!found) throw holdExpired();
  const window = await lockWindow(tx, found.window_id);
  const reservation = await find();
  if (!window || String(window.farmer_id) !== String(farmerId)) throw unavailable();
  if (!ACTIVE.includes(reservation.status) || new Date(reservation.expires_at).getTime() <= Date.now()) throw holdExpired();
  if (reservation.status === 'held') {
    await tx.query("UPDATE delivery_slot_reservations SET status = 'pending' WHERE id = $1", [reservationId]);
  }
  return window.id;
}

/**
 * Brings a reservation in line with the orders attached to it: confirmed when one
 * is paid, pending while one awaits payment, otherwise released. `keepHold` returns
 * an unexpired slot to `held` so the rest of a cart checkout can still use it.
 */
async function settleSlot(reservationId, { keepHold = false, tx = null } = {}) {
  const work = async (q) => {
    const find = async () => (await q.query('SELECT * FROM delivery_slot_reservations WHERE id = $1', [reservationId])).rows[0];
    const found = await find();
    if (!found) return null;
    await lockWindow(q, found.window_id);
    const current = await find();
    const { rows: orders } = await q.query(
      'SELECT status, buyer_cancelled, escrow_status FROM orders WHERE delivery_reservation_id = $1', [reservationId]);
    const { rows: bundleOrders } = await q.query(
      'SELECT status FROM bundle_orders WHERE delivery_reservation_id = $1', [reservationId]);

    const live = [...orders, ...bundleOrders].filter((o) =>
      !DEAD_ORDER_STATUSES.includes(o.status) && !(o.status === 'pending' && Number(o.buyer_cancelled || 0)) &&
      (o.escrow_status !== 'refunded' || o.status === 'delivered'));
    let next = 'released';
    if (live.some((o) => o.status !== 'pending')) next = 'confirmed';
    else if (live.length) next = 'pending';
    else if (keepHold && new Date(current.expires_at).getTime() > Date.now()) next = 'held';

    const wasActive = ACTIVE.includes(current.status);
    const isActive = ACTIVE.includes(next);
    if (!wasActive && !isActive) return current.status;
    if (!wasActive && !(await takeSlot(q, current.window_id))) {
      logger.error('[delivery] A paid order lost its delivery slot and the window is full', { reservationId });
      return current.status;
    }
    if (wasActive && !isActive) {
      await q.query('UPDATE delivery_windows SET reserved_count = reserved_count - 1 WHERE id = $1', [current.window_id]);
    }
    if (next !== current.status) {
      await q.query('UPDATE delivery_slot_reservations SET status = $1 WHERE id = $2', [next, reservationId]);
    }
    return next;
  };
  return tx ? work(tx) : db.withTransaction(work);
}

/** settleSlot for code that has already moved money: logs instead of throwing. */
async function settleSlotSafely(reservationId, options) {
  if (!reservationId) return null;
  try {
    return await settleSlot(reservationId, options);
  } catch (error) {
    logger.error('[delivery] Failed to settle delivery slot', { reservationId, error: error.message });
    return null;
  }
}

/** Releases a buyer's own hold. A slot that an order still needs is left alone. */
async function releaseHold(reservationId, buyerId) {
  const { rows } = await db.query(
    'SELECT id FROM delivery_slot_reservations WHERE id = $1 AND buyer_id = $2', [reservationId, buyerId]);
  return rows[0] ? settleSlot(reservationId) : null;
}

/** False when the order's slot has been given back to the window. */
async function slotIsActive(reservationId) {
  const { rows } = await db.query('SELECT status FROM delivery_slot_reservations WHERE id = $1', [reservationId]);
  return !!rows[0] && ACTIVE.includes(rows[0].status);
}

/** Job: expires timed-out holds. Returns how many slots went back. */
async function releaseExpiredHolds() {
  const now = new Date().toISOString();
  const { rows } = await db.query(
    "SELECT DISTINCT window_id FROM delivery_slot_reservations WHERE status = 'held' AND expires_at <= $1", [now]);
  let released = 0;
  for (const { window_id: windowId } of rows) {
    released += await db.withTransaction(async (tx) => {
      await lockWindow(tx, windowId);
      return sweepWindow(tx, windowId, now);
    });
  }
  return released;
}

module.exports = {
  HOLD_TTL_MS,
  openWindowExistsSql,
  lockWindow,
  sweepWindow,
  holdSlot,
  claimSlot,
  settleSlot,
  settleSlotSafely,
  releaseHold,
  releaseExpiredHolds,
  slotIsActive,
};
