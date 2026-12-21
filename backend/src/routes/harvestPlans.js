/**
 * Harvest plans at /api/harvest-plans (farmers only).
 *
 *   GET    /                       list plans; filters: from, to (YYYY-MM-DD, overlap), crop, status
 *   POST   /                       create a plan
 *   PATCH  /:id                    edit a plan that is still "planned"
 *   DELETE /:id                    cancel a plan that is still "planned"
 *   POST   /:id/confirm            confirm the harvested quantity ("harvested")
 *   POST   /:id/draft-listing      create an unpublished draft listing from the plan
 *
 * A plan is a forecast. It never touches products.quantity: sellable stock
 * only changes when the farmer confirms harvested stock, and then only on the
 * plan's draft listing, which stays inactive until the farmer publishes it.
 */
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { sanitizeText } = require('../utils/sanitize');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLUMNS =
  'id, farmer_id, crop, category, unit, expected_start, expected_end, estimated_quantity, ' +
  'status, confirmed_quantity, draft_product_id, notes, created_at, updated_at';

function requireFarmer(req, res) {
  if (req.user.role !== 'farmer') {
    err(res, 403, 'Only farmers can manage harvest plans', 'forbidden');
    return false;
  }
  return true;
}

function isDate(value) {
  return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z'));
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Validates the editable fields. `partial` allows leaving fields out (PATCH). */
function parseFields(body, partial) {
  const out = {};
  const fail = (message) => ({ error: message });

  if (!partial || body.crop !== undefined) {
    const crop = typeof body.crop === 'string' ? sanitizeText(body.crop.trim()) : '';
    if (!crop || crop.length > 100) return fail('crop is required (up to 100 characters)');
    out.crop = crop;
  }
  if (body.category !== undefined) out.category = sanitizeText(String(body.category)).slice(0, 50) || 'other';
  if (body.unit !== undefined) out.unit = sanitizeText(String(body.unit)).slice(0, 30) || 'unit';
  if (!partial || body.expected_start !== undefined) {
    if (!isDate(body.expected_start)) return fail('expected_start must be a date as YYYY-MM-DD');
    out.expected_start = body.expected_start;
  }
  if (!partial || body.expected_end !== undefined) {
    if (!isDate(body.expected_end)) return fail('expected_end must be a date as YYYY-MM-DD');
    out.expected_end = body.expected_end;
  }
  if (!partial || body.estimated_quantity !== undefined) {
    const q = positiveInt(body.estimated_quantity);
    if (q === null) return fail('estimated_quantity must be a positive whole number');
    out.estimated_quantity = q;
  }
  if (body.notes !== undefined) out.notes = body.notes === null ? null : sanitizeText(String(body.notes)).slice(0, 1000);
  return { fields: out };
}

async function loadOwnPlan(req, res) {
  const id = positiveInt(req.params.id);
  if (id === null) {
    err(res, 400, 'Invalid plan id', 'validation_error');
    return null;
  }
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM harvest_plans WHERE id = $1 AND farmer_id = $2`, [
    id,
    req.user.id,
  ]);
  if (!rows[0]) {
    err(res, 404, 'Harvest plan not found', 'not_found');
    return null;
  }
  return rows[0];
}

router.get('/', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const { from, to, crop, status } = req.query;
  const where = ['farmer_id = $1'];
  const params = [req.user.id];

  // A plan matches a date range when the two ranges overlap.
  if (from !== undefined) {
    if (!isDate(from)) return err(res, 400, 'from must be a date as YYYY-MM-DD', 'validation_error');
    params.push(from);
    where.push(`expected_end >= $${params.length}`);
  }
  if (to !== undefined) {
    if (!isDate(to)) return err(res, 400, 'to must be a date as YYYY-MM-DD', 'validation_error');
    params.push(to);
    where.push(`expected_start <= $${params.length}`);
  }
  if (crop) {
    params.push('%' + String(crop).toLowerCase() + '%');
    where.push(`LOWER(crop) LIKE $${params.length}`);
  }
  if (status !== undefined) {
    if (!['planned', 'harvested', 'cancelled'].includes(status)) {
      return err(res, 400, 'status must be planned, harvested or cancelled', 'validation_error');
    }
    params.push(status);
    where.push(`status = $${params.length}`);
  } else {
    where.push("status <> 'cancelled'");
  }

  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM harvest_plans WHERE ${where.join(' AND ')} ORDER BY expected_start ASC, id ASC`,
    params,
  );
  res.json({ success: true, data: rows });
});

router.post('/', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const parsed = parseFields(req.body || {}, false);
  if (parsed.error) return err(res, 400, parsed.error, 'validation_error');
  const f = parsed.fields;
  if (f.expected_end < f.expected_start) {
    return err(res, 400, 'expected_end must not be before expected_start', 'validation_error');
  }

  const { rows } = await db.query(
    `INSERT INTO harvest_plans (farmer_id, crop, category, unit, expected_start, expected_end, estimated_quantity, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${COLUMNS}`,
    [req.user.id, f.crop, f.category || 'other', f.unit || 'unit', f.expected_start, f.expected_end, f.estimated_quantity, f.notes ?? null],
  );
  res.status(201).json({ success: true, data: rows[0] });
});

router.patch('/:id', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const plan = await loadOwnPlan(req, res);
  if (!plan) return;
  if (plan.status !== 'planned') {
    return err(res, 409, `A ${plan.status} plan cannot be edited`, 'plan_not_editable');
  }

  const parsed = parseFields(req.body || {}, true);
  if (parsed.error) return err(res, 400, parsed.error, 'validation_error');
  const merged = { ...plan, ...parsed.fields };
  if (merged.expected_end < merged.expected_start) {
    return err(res, 400, 'expected_end must not be before expected_start', 'validation_error');
  }

  const keys = Object.keys(parsed.fields);
  if (keys.length === 0) return err(res, 400, 'No editable fields given', 'validation_error');
  const sets = keys.map((k, i) => `${k} = $${i + 1}`);
  const params = keys.map((k) => parsed.fields[k]);
  params.push(plan.id, req.user.id);
  const { rows } = await db.query(
    `UPDATE harvest_plans SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP
     WHERE id = $${keys.length + 1} AND farmer_id = $${keys.length + 2}
     RETURNING ${COLUMNS}`,
    params,
  );
  res.json({ success: true, data: rows[0] });
});

router.delete('/:id', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const plan = await loadOwnPlan(req, res);
  if (!plan) return;
  if (plan.status !== 'planned') {
    return err(res, 409, `A ${plan.status} plan cannot be cancelled`, 'plan_not_cancellable');
  }
  // Cancelling keeps the row (and any draft listing) so history is not lost.
  const { rows } = await db.query(
    `UPDATE harvest_plans SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND farmer_id = $2
     RETURNING ${COLUMNS}`,
    [plan.id, req.user.id],
  );
  res.json({ success: true, data: rows[0] });
});

router.post('/:id/confirm', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const plan = await loadOwnPlan(req, res);
  if (!plan) return;
  if (plan.status !== 'planned') {
    return err(res, 409, `A ${plan.status} plan cannot be confirmed`, 'plan_not_confirmable');
  }
  const confirmed = positiveInt(req.body && req.body.confirmed_quantity);
  if (confirmed === null) {
    return err(res, 400, 'confirmed_quantity must be a positive whole number', 'validation_error');
  }

  const { rows } = await db.query(
    `UPDATE harvest_plans
     SET status = 'harvested', confirmed_quantity = $1, updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND farmer_id = $3
     RETURNING ${COLUMNS}`,
    [confirmed, plan.id, req.user.id],
  );

  // Confirmed stock, and only confirmed stock, reaches the draft listing.
  // The listing stays inactive: publishing it is the farmer's own step.
  if (plan.draft_product_id) {
    await db.query('UPDATE products SET quantity = $1 WHERE id = $2 AND farmer_id = $3', [
      confirmed,
      plan.draft_product_id,
      req.user.id,
    ]);
  }
  res.json({ success: true, data: rows[0] });
});

router.post('/:id/draft-listing', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const plan = await loadOwnPlan(req, res);
  if (!plan) return;
  if (plan.status === 'cancelled') {
    return err(res, 409, 'A cancelled plan cannot seed a listing', 'plan_not_editable');
  }
  if (plan.draft_product_id) {
    return err(res, 409, 'This plan already has a draft listing', 'draft_exists');
  }
  const price = Number(req.body && req.body.price);
  if (!Number.isFinite(price) || price <= 0) {
    return err(res, 400, 'price must be a positive number', 'validation_error');
  }

  // quantity 0 and active 0: nothing is for sale, and nothing is published.
  const description = [`Planned harvest ${plan.expected_start} to ${plan.expected_end}.`, plan.notes]
    .filter(Boolean)
    .join(' ');
  const created = await db.query(
    `INSERT INTO products (farmer_id, name, description, category, price, quantity, unit, available_from, available_until, active)
     VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, 0)
     RETURNING id`,
    [req.user.id, plan.crop, description, plan.category, price, plan.unit, plan.expected_start, plan.expected_end],
  );
  const productId = created.rows[0].id;
  const { rows } = await db.query(
    `UPDATE harvest_plans SET draft_product_id = $1, updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND farmer_id = $3
     RETURNING ${COLUMNS}`,
    [productId, plan.id, req.user.id],
  );
  res.status(201).json({ success: true, data: { plan: rows[0], product_id: productId } });
});

module.exports = router;
