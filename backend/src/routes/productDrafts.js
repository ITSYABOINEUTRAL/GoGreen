/**
 * Private listing drafts at /api/product-drafts (farmers only).
 *
 *   GET    /        the caller's drafts, newest first
 *   POST   /        create a draft   { data }
 *   PUT    /:id     autosave a draft { data }
 *   DELETE /:id     discard a draft
 *
 * A draft is a JSON snapshot of the product form. It lives in its own table,
 * is scoped to the owning farmer in every query, and is published by submitting
 * the form through the normal POST /api/products, so publishing uses the same
 * validation as any listing.
 */
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');

const MAX_BYTES = 20000;

function farmerOnly(req, res, next) {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can keep drafts', 'forbidden');
  next();
}

function parseData(body) {
  const data = body && body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'data must be an object' };
  const text = JSON.stringify(data);
  if (text.length > MAX_BYTES) return { error: 'Draft is too large' };
  return { text };
}

router.get('/', auth, farmerOnly, async (req, res) => {
  const { rows } = await db.query(
    'SELECT id, data, updated_at FROM product_drafts WHERE farmer_id = $1 ORDER BY updated_at DESC, id DESC',
    [req.user.id],
  );
  res.json({ success: true, data: rows.map((r) => ({ id: r.id, updated_at: r.updated_at, data: JSON.parse(r.data) })) });
});

router.post('/', auth, farmerOnly, async (req, res) => {
  const parsed = parseData(req.body);
  if (parsed.error) return err(res, 400, parsed.error, 'validation_error');
  const { rows } = await db.query(
    'INSERT INTO product_drafts (farmer_id, data) VALUES ($1, $2) RETURNING id',
    [req.user.id, parsed.text],
  );
  res.status(201).json({ success: true, data: { id: rows[0].id } });
});

router.put('/:id', auth, farmerOnly, async (req, res) => {
  const parsed = parseData(req.body);
  if (parsed.error) return err(res, 400, parsed.error, 'validation_error');
  const { rowCount } = await db.query(
    'UPDATE product_drafts SET data = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND farmer_id = $3',
    [parsed.text, req.params.id, req.user.id],
  );
  if (!rowCount) return err(res, 404, 'Draft not found', 'not_found');
  res.json({ success: true });
});

router.delete('/:id', auth, farmerOnly, async (req, res) => {
  const { rowCount } = await db.query('DELETE FROM product_drafts WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id]);
  if (!rowCount) return err(res, 404, 'Draft not found', 'not_found');
  res.json({ success: true });
});

module.exports = router;
