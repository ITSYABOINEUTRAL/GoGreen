/**
 * Farmer revenue and order reconciliation at /api/reconciliation (farmers only).
 *
 *   GET /?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Area/City[&format=csv]
 *
 * One row per order of the caller's own listings, built from the orders table.
 *
 * Rules:
 * - Included: orders that were completed (paid, processing, shipped, delivered)
 *   or refunded. Pending and failed orders never had money move, so they are left out.
 * - Date: an order falls in the report when its creation time, expressed in `tz`
 *   (an IANA name, default UTC), is on a calendar day from `from` to `to`, both inclusive.
 *   The timezone and range are echoed in the response and written into the CSV.
 * - gross = total_price. fee = the platform fee for that total (PLATFORM_FEE_PERCENT,
 *   0 when not configured). refund = total_price when the order is refunded, else 0.
 *   net = gross - fee - refund. No adjustment other than a full refund is recorded
 *   in this system, so `adjustments` is always 0.
 * - payout_status: "refunded" for a refunded order; "in escrow" while escrow is funded;
 *   otherwise "paid directly" (the buyer's payment went straight to the farmer's wallet).
 * - Each row carries order_id, product_id and stellar_tx_hash as its trace reference.
 * - A farmer only ever sees rows for their own listings: the query is scoped by
 *   products.farmer_id = the authenticated user.
 */
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { getPlatformFeeInfo } = require('../utils/stellar-payments');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COMPLETED = new Set(['paid', 'processing', 'shipped', 'delivered']);

function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function toDate(value) {
  if (value instanceof Date) return value;
  const text = String(value);
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : text.replace(' ', 'T') + 'Z');
}

function dayIn(tz, date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function money(n) {
  return Number(n.toFixed(7));
}

function csvCell(value) {
  const text = String(value ?? '');
  // Guard against spreadsheet formula injection as well as quoting.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

router.get('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can view reconciliation', 'forbidden');
  const { from, to } = req.query;
  const tz = req.query.tz || 'UTC';
  if (!DATE_RE.test(from || '') || !DATE_RE.test(to || '')) return err(res, 400, 'from and to must be YYYY-MM-DD', 'validation_error');
  if (from > to) return err(res, 400, 'from must not be after to', 'validation_error');
  if (!validTimeZone(tz)) return err(res, 400, 'tz must be an IANA time zone such as Africa/Lagos', 'validation_error');

  // Fetch a day either side in UTC, then filter by the calendar day in `tz` below.
  const lower = new Date(Date.parse(from + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
  const upper = new Date(Date.parse(to + 'T00:00:00Z') + 2 * 86_400_000).toISOString().slice(0, 10);
  const { rows } = await db.query(
    `SELECT o.id, o.product_id, p.name AS product_name, o.quantity, o.total_price, o.status,
            o.escrow_status, o.stellar_tx_hash, o.created_at
     FROM orders o JOIN products p ON p.id = o.product_id
     WHERE p.farmer_id = $1 AND o.status IN ('paid','processing','shipped','delivered','refunded')
       AND o.created_at >= $2 AND o.created_at < $3
     ORDER BY o.created_at ASC, o.id ASC`,
    [req.user.id, lower, upper],
  );

  const data = [];
  const totals = { gross: 0, fees: 0, refunds: 0, adjustments: 0, net: 0 };
  for (const o of rows) {
    const created = toDate(o.created_at);
    const day = dayIn(tz, created);
    if (day < from || day > to) continue;
    if (!COMPLETED.has(o.status) && o.status !== 'refunded') continue;
    const gross = money(Number(o.total_price));
    const fee = money(getPlatformFeeInfo(gross).feeAmount);
    const refund = o.status === 'refunded' ? gross : 0;
    const net = money(gross - fee - refund);
    data.push({
      order_id: o.id,
      order_ref: `/orders/${o.id}`,
      date: day,
      created_at: created.toISOString(),
      product_id: o.product_id,
      product_name: o.product_name,
      quantity: o.quantity,
      gross,
      platform_fee: fee,
      refund,
      adjustments: 0,
      net,
      order_status: o.status,
      payout_status: o.status === 'refunded' ? 'refunded' : o.escrow_status === 'funded' ? 'in escrow' : 'paid directly',
      stellar_tx_hash: o.stellar_tx_hash || '',
    });
    totals.gross += gross; totals.fees += fee; totals.refunds += refund; totals.net += net;
  }
  for (const k of Object.keys(totals)) totals[k] = money(totals[k]);

  if (req.query.format === 'csv') {
    const cols = ['order_id', 'date', 'product_name', 'quantity', 'gross', 'platform_fee', 'refund', 'adjustments', 'net', 'order_status', 'payout_status', 'stellar_tx_hash'];
    const lines = [
      `# GoGreen reconciliation,from ${from},to ${to},timezone ${tz},currency XLM`,
      cols.join(','),
      ...data.map((r) => cols.map((c) => csvCell(r[c])).join(',')),
      ['TOTAL', '', '', '', totals.gross, totals.fees, totals.refunds, totals.adjustments, totals.net, '', '', ''].join(','),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="reconciliation-${from}-to-${to}.csv"`);
    return res.send(lines.join('\n') + '\n');
  }
  res.json({ success: true, data: { from, to, timezone: tz, currency: 'XLM', totals, rows: data } });
});

module.exports = router;
