/**
 * Private listing performance report.
 *
 *   POST /api/listing-events   record impressions or views (public, anonymous)
 *   GET  /api/listing-report   per-listing counts for the signed-in farmer
 *
 * Metric definitions (also shown in the dashboard page and docs/farmer-tools.md):
 *   impressions       times a listing was shown in the marketplace results
 *   views             times a listing's detail page was opened
 *   cart additions    orders placed for the listing (GoGreen has no separate
 *                     cart, so placing an order is the add-to-cart step)
 *   completed orders  those orders that were paid (status paid, processing,
 *                     shipped or delivered)
 *
 * Date range: `from` and `to` are UTC calendar days, both inclusive.
 * Privacy: the report only returns counts for the caller's own listings and
 * never any buyer information. Events store no user or network identifier.
 */
const eventsRouter = require('express').Router();
const reportRouter = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// A client-generated id (UUID) that makes retries and refreshes idempotent.
const EVENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const TYPES = ['impression', 'view'];
const MAX_BATCH = 50;
const COMPLETED = "('paid', 'processing', 'shipped', 'delivered')";

function isDate(value) {
  return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'));
}

function addDays(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

// POST /api/listing-events  { type, events: [{ product_id, event_id }] }
// Idempotent: the same (product, type, event_id) is stored once, so a retry,
// a refresh that re-sends the same id, or a double submit does not double-count.
eventsRouter.post('/', async (req, res) => {
  const { type, events } = req.body || {};
  if (!TYPES.includes(type)) return err(res, 400, 'type must be impression or view', 'validation_error');
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_BATCH) {
    return err(res, 400, `events must be a list of 1 to ${MAX_BATCH} items`, 'validation_error');
  }
  for (const e of events) {
    if (!e || !Number.isInteger(e.product_id) || e.product_id < 1 || !EVENT_ID_RE.test(String(e.event_id))) {
      return err(res, 400, 'each event needs an integer product_id and an event_id of 8 to 64 characters', 'validation_error');
    }
  }

  let recorded = 0;
  for (const e of events) {
    // Only listings that exist can collect events; the insert is a no-op on a repeat.
    const result = await db.query(
      `INSERT INTO listing_events (product_id, event_type, event_id)
       SELECT id, CAST($2 AS TEXT), CAST($3 AS TEXT) FROM products WHERE id = $1
       ON CONFLICT (product_id, event_type, event_id) DO NOTHING`,
      [e.product_id, type, String(e.event_id)],
    );
    recorded += result.rowCount || 0;
  }
  res.status(202).json({ success: true, data: { received: events.length, recorded } });
});

// GET /api/listing-report?from=YYYY-MM-DD&to=YYYY-MM-DD
reportRouter.get('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can view listing reports', 'forbidden');

  const today = new Date().toISOString().slice(0, 10);
  const to = req.query.to === undefined ? today : req.query.to;
  const from = req.query.from === undefined ? addDays(to, -29) : req.query.from;
  if (!isDate(from) || !isDate(to)) return err(res, 400, 'from and to must be dates as YYYY-MM-DD', 'validation_error');
  if (from > to) return err(res, 400, 'from must not be after to', 'validation_error');
  if (Date.parse(to) - Date.parse(from) > 366 * 86400000) {
    return err(res, 400, 'The date range can be at most one year', 'validation_error');
  }

  const start = from;
  const endExclusive = addDays(to, 1);
  const { rows } = await db.query(
    `SELECT p.id, p.name,
       (SELECT COUNT(*) FROM listing_events e
         WHERE e.product_id = p.id AND e.event_type = 'impression' AND e.created_at >= $2 AND e.created_at < $3) AS impressions,
       (SELECT COUNT(*) FROM listing_events e
         WHERE e.product_id = p.id AND e.event_type = 'view' AND e.created_at >= $2 AND e.created_at < $3) AS views,
       (SELECT COUNT(*) FROM orders o
         WHERE o.product_id = p.id AND o.created_at >= $2 AND o.created_at < $3) AS cart_additions,
       (SELECT COUNT(*) FROM orders o
         WHERE o.product_id = p.id AND o.status IN ${COMPLETED} AND o.created_at >= $2 AND o.created_at < $3) AS completed_orders
     FROM products p
     WHERE p.farmer_id = $1
     ORDER BY p.name ASC, p.id ASC`,
    [req.user.id, start, endExclusive],
  );

  const listings = rows.map((r) => ({
    product_id: r.id,
    name: r.name,
    impressions: Number(r.impressions),
    views: Number(r.views),
    cart_additions: Number(r.cart_additions),
    completed_orders: Number(r.completed_orders),
  }));
  res.json({
    success: true,
    data: {
      from,
      to,
      listings,
      totals: listings.reduce(
        (t, l) => ({
          impressions: t.impressions + l.impressions,
          views: t.views + l.views,
          cart_additions: t.cart_additions + l.cart_additions,
          completed_orders: t.completed_orders + l.completed_orders,
        }),
        { impressions: 0, views: 0, cart_additions: 0, completed_orders: 0 },
      ),
    },
  });
});

module.exports = { eventsRouter, reportRouter };
