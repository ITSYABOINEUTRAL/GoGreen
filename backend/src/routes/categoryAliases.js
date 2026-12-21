/**
 * Localized crop names at /api/category-aliases.
 *
 *   GET    /?category=slug   list aliases (public)
 *   POST   /                 { category, alias }  add one (admin)
 *   DELETE /:id              remove one (admin)
 *
 * Aliases are data keyed by the stable category slug, so canonical category ids
 * never change. Product search matches a query against these aliases and
 * returns that category's listings, which keep the farmer's own listing name.
 */
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const cache = require('../cache');
const { err } = require('../middleware/error');
const { sanitizeText } = require('../utils/sanitize');

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return err(res, 403, 'Admins only', 'forbidden');
  next();
}

router.get('/', async (req, res) => {
  const params = [];
  let where = '';
  if (req.query.category) {
    params.push(String(req.query.category));
    where = 'WHERE category_slug = $1';
  }
  const { rows } = await db.query(
    `SELECT id, category_slug, alias FROM category_aliases ${where} ORDER BY category_slug, alias`,
    params,
  );
  res.json({ success: true, data: rows });
});

router.post('/', auth, adminOnly, async (req, res) => {
  const category = sanitizeText(String(req.body?.category || '')).trim().toLowerCase();
  const alias = sanitizeText(String(req.body?.alias || '')).trim();
  if (!category || !/^[a-z0-9-]+$/.test(category)) return err(res, 400, 'category must be a category slug', 'validation_error');
  if (!alias || alias.length > 60) return err(res, 400, 'alias is required (up to 60 characters)', 'validation_error');
  try {
    const { rows } = await db.query(
      'INSERT INTO category_aliases (category_slug, alias) VALUES ($1, $2) RETURNING id',
      [category, alias],
    );
    await cache.delByPattern('products:*');
    res.status(201).json({ success: true, data: { id: rows[0].id, category_slug: category, alias } });
  } catch (e) {
    if (e.code === '23505' || /UNIQUE/i.test(e.message || '')) return err(res, 409, 'That alias already exists', 'duplicate_alias');
    throw e;
  }
});

router.delete('/:id', auth, adminOnly, async (req, res) => {
  const { rowCount } = await db.query('DELETE FROM category_aliases WHERE id = $1', [req.params.id]);
  if (!rowCount) return err(res, 404, 'Alias not found', 'not_found');
  await cache.delByPattern('products:*');
  res.json({ success: true });
});

module.exports = router;
