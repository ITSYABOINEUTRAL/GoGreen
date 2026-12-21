'use strict';
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');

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

router.get('/', async (req, res) => {
  const farmerId = Number.parseInt(req.query.farmer_id, 10);
  if (!Number.isInteger(farmerId)) return err(res, 400, 'farmer_id is required', 'validation_error');
  const { rows } = await db.query(`SELECT id, farmer_id, starts_at, ends_at, timezone, capacity, cutoff_at, capacity-reserved_count AS remaining
    FROM delivery_windows WHERE farmer_id=$1 AND active=true AND starts_at>CURRENT_TIMESTAMP AND cutoff_at>CURRENT_TIMESTAMP AND reserved_count<capacity ORDER BY starts_at`, [farmerId]);
  res.json({ success: true, data: rows });
});

router.post('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can publish delivery windows', 'forbidden');
  const { starts_at, ends_at, cutoff_at, capacity, timezone = 'UTC' } = req.body;
  const start = Date.parse(starts_at), end = Date.parse(ends_at), cutoff = Date.parse(cutoff_at), cap = Number.parseInt(capacity, 10);
  if (![start, end, cutoff].every(Number.isFinite) || end <= start || cutoff >= start || cutoff <= Date.now() || cap < 1)
    return err(res, 400, 'A future window, earlier future cutoff, and positive capacity are required', 'validation_error');
  const { rows } = await db.query(`INSERT INTO delivery_windows (farmer_id, starts_at, ends_at, cutoff_at, capacity, timezone) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [req.user.id, new Date(start).toISOString(), new Date(end).toISOString(), new Date(cutoff).toISOString(), cap, String(timezone).slice(0, 64)]);
  res.status(201).json({ success: true, data: rows[0] });
});
module.exports = router;
