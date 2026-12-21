const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');

const FILTERS = ['search', 'category', 'minPrice', 'maxPrice', 'grade', 'available'];
function normalizeFilters(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const clean = {};
  for (const key of FILTERS) {
    const v = value[key];
    if (v === undefined || v === '') continue;
    if (key === 'search' || key === 'category' || key === 'grade') {
      if (typeof v !== 'string' || v.length > 100) return null;
      clean[key] = v.trim();
    } else if (key === 'available') {
      if (typeof v !== 'boolean' && !['true', 'false'].includes(v)) return null;
      clean[key] = String(v);
    } else {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null;
      clean[key] = String(n);
    }
  }
  return clean;
}
function buyerOnly(req, res, next) {
  if (req.user.role !== 'buyer') return err(res, 403, 'Only buyers can manage saved searches', 'forbidden');
  next();
}

router.use(auth, buyerOnly);
router.get('/', async (req, res) => {
  const { rows } = await db.query('SELECT id, name, filters, created_at, updated_at FROM saved_marketplace_searches WHERE buyer_id = $1 ORDER BY updated_at DESC', [req.user.id]);
  res.json({ success: true, data: rows.map((row) => {
    let filters = {};
    try { filters = normalizeFilters(JSON.parse(row.filters)) || {}; } catch { /* Skip invalid persisted input safely. */ }
    return { ...row, filters };
  }) });
});
router.post('/', async (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const filters = normalizeFilters(req.body.filters);
  if (!name || name.length > 60) return err(res, 400, 'Name must be between 1 and 60 characters', 'validation_error');
  if (!filters) return err(res, 400, 'Search filters are invalid', 'validation_error');
  try {
    const { rows } = await db.query('INSERT INTO saved_marketplace_searches (buyer_id, name, filters) VALUES ($1, $2, $3) RETURNING id, name, filters, created_at, updated_at', [req.user.id, name, JSON.stringify(filters)]);
    res.status(201).json({ success: true, data: { ...rows[0], filters } });
  } catch (e) {
    if (e.code === '23505' || /UNIQUE/i.test(e.message)) return err(res, 409, 'A saved search with that name already exists', 'duplicate_name');
    throw e;
  }
});
router.delete('/:id', async (req, res) => {
  const { rowCount } = await db.query('DELETE FROM saved_marketplace_searches WHERE id = $1 AND buyer_id = $2', [req.params.id, req.user.id]);
  if (!rowCount) return err(res, 404, 'Saved search not found', 'not_found');
  res.json({ success: true });
});
module.exports = router;
