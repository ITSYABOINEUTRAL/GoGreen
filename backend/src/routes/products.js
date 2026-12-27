const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const optionalAuth = require('../middleware/optionalAuth');
const requireEmailVerified = require('../middleware/requireEmailVerified');
const cache = require('../cache');
const validate = require('../middleware/validate');
const upload = require('../middleware/upload');
const { err } = require('../middleware/error');
const { sanitizeText } = require('../utils/sanitize');
const { checkGeoFence } = require('../utils/geocheck');
const { availabilityState } = require('../utils/availability');
const { rewriteImageUrl } = require('../utils/cdn');
const { sendBackInStockEmail } = require('../utils/mailer');
const AutomaticOrderProcessor = require('../services/AutomaticOrderProcessor');
const WaitlistService = require('../services/WaitlistService');
const logger = require('../logger');
const { stockClients, broadcastStockUpdate } = require('../utils/stockUpdates');
const { notifyFollowersAboutListing } = require('../services/farmerListingNotifications');
const { UNITS, normalizeUnit, unitPrice } = require('../utils/produceUnits');
const batchAllocations = require('../utils/batchAllocations');
const { evaluateLowStock } = require('../utils/lowStock');


const VALID_ALLERGENS = ['gluten', 'nuts', 'dairy', 'eggs', 'soy', 'shellfish'];

function parseAllowedRegions(value) {
  if (value === undefined || value === null) return { regions: null };
  if (!Array.isArray(value)) return { error: 'allowed_regions must be an array' };
  if (value.length === 0) return { regions: null };
  return { regions: JSON.stringify(value.map((c) => String(c).toUpperCase().trim()).filter(Boolean)) };
}

function parseAndValidateAllergens(value) {
  if (value === undefined || value === null) return { allergens: null };
  if (!Array.isArray(value)) return { error: 'allergens must be an array' };
  const arr = value;
  const invalid = arr.find((a) => !VALID_ALLERGENS.includes(a));
  if (invalid) return { error: `Invalid allergen: "${invalid}". Must be one of: ${VALID_ALLERGENS.join(', ')}` };
  return { allergens: arr.length > 0 ? JSON.stringify(arr) : null };
}

function normalizePreorderInput(body) {
  const isPreorder = body.is_preorder === true || body.is_preorder === 1 || body.is_preorder === '1';
  let preorderDeliveryDate = body.preorder_delivery_date || null;
  if (preorderDeliveryDate) preorderDeliveryDate = String(preorderDeliveryDate).trim();
  if (isPreorder && (!preorderDeliveryDate || !/^\d{4}-\d{2}-\d{2}$/.test(preorderDeliveryDate))) {
    return { error: 'preorder_delivery_date must be provided as YYYY-MM-DD' };
  }
  return { isPreorder, preorderDeliveryDate };
}

/**
 * @swagger
 * /api/products:
 *   get:
 *     summary: Browse all products (paginated, filterable)
 *     tags: [Products]
 */
// GET /api/products - public browse with optional filters
async function listProducts(req, res) {
  const role = req.user?.role || 'public';
  const { lat, lng, radius, q } = req.query;
  const isGeoQuery = lat !== undefined || lng !== undefined || radius !== undefined;
  const isSearchQuery = q !== undefined && q !== '';
  const shouldCache = !isGeoQuery && !isSearchQuery;

  let cacheKey;
  if (shouldCache) {
    const sortedQuery = Object.keys(req.query).sort().reduce((acc, k) => { acc[k] = req.query[k]; return acc; }, {});
    cacheKey = `products:${role}:${JSON.stringify(sortedQuery)}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json(cached);
  }

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;
  const { category, minPrice, maxPrice, seller, available = 'true', grade } = req.query;

  const conditions = [];
  const params = [];
  const categoryJoin = category
    ? `JOIN product_categories pc ON pc.product_id = p.id
       JOIN categories c ON c.id = pc.category_id`
    : '';

  if (available === 'true') conditions.push('p.quantity > 0');
  // Paused listings (active = false) are hidden from buyers.
  conditions.push(db.isPostgres ? 'p.active = TRUE' : 'p.active = 1');
  conditions.push(`(p.best_before IS NULL OR p.best_before >= CURRENT_DATE)`);
  const now = db.isPostgres ? 'NOW()' : "datetime('now')";
  // By default only listings inside their window are returned. Buyers browsing
  // the marketplace pass include_windowed=true to also see upcoming and ended ones.
  if (req.query.include_windowed !== 'true') {
    conditions.push(`(p.available_from IS NULL OR p.available_from <= ${now})`);
    conditions.push(`(p.available_until IS NULL OR p.available_until >= ${now})`);
  }
  if (category) { conditions.push(`c.slug = $${params.length + 1}`); params.push(category); }
  if (minPrice !== undefined) { const min = parseFloat(minPrice); if (!Number.isNaN(min)) { conditions.push(`p.price >= $${params.length + 1}`); params.push(min); } }
  if (maxPrice !== undefined) { const max = parseFloat(maxPrice); if (!Number.isNaN(max)) { conditions.push(`p.price <= $${params.length + 1}`); params.push(max); } }
  if (seller) { conditions.push(`u.name ${db.isPostgres ? 'ILIKE' : 'LIKE'} $${params.length + 1}`); params.push(`%${seller}%`); }
  if (grade) {
    const VALID_GRADES = ['A', 'B', 'C', 'Ungraded'];
    if (VALID_GRADES.includes(grade)) { conditions.push(`p.grade = $${params.length + 1}`); params.push(grade); }
  }

  // Full-text search: PostgreSQL uses tsvector/GIN; SQLite falls back to LIKE
  let tsRankSelect = '';
  let tsOrderBy = null;
  if (q && q.trim()) {
    // A query that equals a configured alias also matches that category's listings.
    const aliasMatch = (n) => `p.category IN (SELECT category_slug FROM category_aliases WHERE LOWER(alias) = LOWER($${n}))`;
    if (db.isPostgres) {
      const tsParam = params.length + 1;
      conditions.push(`(p.search_vector @@ plainto_tsquery('english', $${tsParam}) OR ${aliasMatch(tsParam + 1)})`);
      params.push(q.trim(), q.trim());
      tsRankSelect = `, ts_rank(p.search_vector, plainto_tsquery('english', $${tsParam})) as _ts_rank`;
      tsOrderBy = '_ts_rank DESC';
    } else {
      const likeQ = `%${q.trim()}%`;
      const base = params.length;
      conditions.push(`(p.name LIKE $${base + 1} OR p.description LIKE $${base + 2} OR ${aliasMatch(base + 3)})`);
      params.push(likeQ, likeQ, q.trim());
    }
  }

  const filterLat = parseFloat(lat);
  const filterLng = parseFloat(lng);
  const filterRadius = parseFloat(radius);
  if (!Number.isNaN(filterLat) && !Number.isNaN(filterLng) && !Number.isNaN(filterRadius) && filterRadius > 0) {
    conditions.push('u.latitude IS NOT NULL AND u.longitude IS NOT NULL');
    conditions.push(
      `(6371 * acos(LEAST(1.0, cos(radians($${params.length + 1})) * cos(radians(u.latitude)) * cos(radians(u.longitude) - radians($${params.length + 2})) + sin(radians($${params.length + 1})) * sin(radians(u.latitude))))) <= $${params.length + 3}`
    );
    params.push(filterLat, filterLng, filterRadius);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows: countRows } = await db.query(
    `SELECT COUNT(*) as count FROM products p JOIN users u ON p.farmer_id = u.id ${categoryJoin} ${where}`,
    params
  );
  const total = parseInt(countRows[0].count);

  const VALID_SORTS = { price_asc: 'p.price ASC', price_desc: 'p.price DESC', newest: 'p.created_at DESC', popular: 'order_count DESC' };
  const sortKey = VALID_SORTS[req.query.sort] ? req.query.sort : 'newest';
  // Text search results ordered by relevance rank; other sorts apply normally
  const orderBy = tsOrderBy || VALID_SORTS[sortKey];
  const popularJoin = sortKey === 'popular' && !tsOrderBy
    ? `LEFT JOIN (SELECT product_id, COUNT(*) as order_count FROM orders WHERE status='paid' GROUP BY product_id) oc ON oc.product_id = p.id`
    : '';
  const popularSelect = sortKey === 'popular' && !tsOrderBy ? ', COALESCE(oc.order_count, 0) as order_count' : '';

  const { rows: products } = await db.query(
    `SELECT p.*, u.name as farmer_name, u.latitude as farmer_lat, u.longitude as farmer_lng, u.farm_address as farmer_farm_address,
            ROUND(AVG(r.rating)${db.isPostgres ? '::numeric' : ''}, 1) as avg_rating,
            COUNT(r.id) as review_count${popularSelect}${tsRankSelect}
     FROM products p
     JOIN users u ON p.farmer_id = u.id
     LEFT JOIN reviews r ON r.product_id = p.id AND r.status = 'approved'
     ${categoryJoin}
     ${popularJoin}
     ${where}
     GROUP BY p.id, u.name, u.latitude, u.longitude, u.farm_address${sortKey === 'popular' ? ', oc.order_count' : ''}
     ORDER BY p.is_featured DESC, ${orderBy} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  // Rewrite local upload paths to CDN in production
  const productsWithImages = products.map((p) => ({
    ...p,
    availability_state: availabilityState(p),
    image_url: rewriteImageUrl(p.image_url),
    farmer_avatar: rewriteImageUrl(p.farmer_avatar),
    normalized_unit_price: unitPrice(p.price, 1, p.unit),
  }));

  const payload = { success: true, data: productsWithImages, total, page, limit, totalPages: Math.ceil(total / limit) };
  if (role !== 'farmer') {
    payload.data = payload.data.map(({ low_stock_threshold: _low_stock_threshold, ...rest }) => rest);
  }
  if (shouldCache) await cache.set(cacheKey, payload, 60);
  res.json(payload);
}

router.get('/', optionalAuth, listProducts);

// GET /api/products/allergens — returns the canonical allergen whitelist
router.get('/allergens', (req, res) => {
  res.json({ success: true, allergens: VALID_ALLERGENS });
});

// GET /api/products/categories — compatibility alias used by the marketplace client.
router.get('/categories', async (_req, res) => {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.slug, COUNT(p.id) AS product_count
     FROM categories c
     LEFT JOIN products p ON p.category_id = c.id
     GROUP BY c.id, c.name, c.slug
     ORDER BY c.name`
  );
  res.json({ success: true, data: rows });
});

// GET /api/products/search — search alias used by the marketplace client.
router.get('/search', optionalAuth, listProducts);

// GET /api/products/:id
router.get('/:id', async (req, res) => {
  const product = (await db.query(`
    SELECT p.*, u.name AS farmer_name, u.stellar_public_key AS farmer_wallet
    FROM products p
    JOIN users u ON p.farmer_id = u.id
    WHERE p.id = $1
  `, [req.params.id])).rows[0];
  if (!product) return err(res, 404, 'Product not found', 'not_found');

  // A listing that has not opened yet is still shown, labelled `upcoming`
  // (availability_state), so buyers can see when it will be available.
  // Ordering is still refused until it opens unless it is a pre-order.

  const supply = product.batch_tracked
    ? await batchAllocations.listingSummary(product.id)
    : { hasAllocations: false, sellable: 0 };

  res.json({
    success: true,
    data: {
      ...product,
      avg_rating: product.avg_rating ?? 0,
      review_count: product.review_count ?? 0,
      availability_state: availabilityState(product),
      // Units still held by the listing's harvest batches; null when it has none.
      batch_sellable_quantity: supply.hasAllocations ? supply.sellable : null,
    },
  });
});

/**
 * @swagger
 * /api/products/{id}:
 *   get:
 *     summary: Get product by ID
 *     tags: [Products]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Product detail
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/Product' }
 *       404:
 *         description: Product not found
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
/**
 * @swagger
 * /api/products:
 *   post:
 *     summary: Create a new product listing (farmer only)
 *     tags: [Products]
 */
// POST /api/products
router.post('/', auth, requireEmailVerified, validate.product, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can list products', 'forbidden');

  const {
    name, description, unit, category, image_url, nutrition, pricing_type, min_weight,
    max_weight, min_order_quantity, pricing_model, min_price, low_stock_threshold,
  } = req.body;
  const price = parseFloat(req.body.price);
  const quantity = parseInt(req.body.quantity, 10);
  const normalizedUnit = normalizeUnit(unit || 'unit');
  if (!Object.prototype.hasOwnProperty.call(UNITS, normalizedUnit)) return err(res, 400, 'Unsupported produce unit', 'invalid_unit');

  if (!name || !name.trim()) return err(res, 400, 'Product name is required', 'validation_error');
  if (Number.isNaN(price) || price <= 0) return err(res, 400, 'Price must be a positive number', 'validation_error');
  if (Number.isNaN(quantity) || quantity < 1) return err(res, 400, 'Quantity must be a positive integer', 'validation_error');

  const preorder = normalizePreorderInput(req.body);
  if (preorder.error) return err(res, 400, preorder.error, 'validation_error');
  const preorderValue = db.isPostgres ? preorder.isPreorder : Number(preorder.isPreorder);

  const { weight_kg, available_from, available_until } = req.body;

  if (available_until != null) {
    const until = new Date(available_until);
    if (Number.isNaN(until.getTime()) || until <= new Date())
      return err(res, 400, 'available_until must be in the future', 'validation_error');
  }
  if (available_from != null && Number.isNaN(new Date(available_from).getTime())) {
    return err(res, 400, 'available_from must be a valid date', 'validation_error');
  }
  if (available_from != null && available_until != null) {
    if (new Date(available_from) >= new Date(available_until))
      return err(res, 400, 'available_from must be before available_until', 'validation_error');
  }

  const allergenResult = parseAndValidateAllergens(req.body.allergens);
  if (allergenResult.error) return err(res, 400, allergenResult.error, 'invalid_allergen');
  const regionResult = parseAllowedRegions(req.body.allowed_regions);
  if (regionResult.error) return err(res, 400, regionResult.error, 'validation_error');
  const allowedRegions = regionResult.regions;

  const columns = [
    'farmer_id', 'name', 'description', 'category', 'price', 'quantity', 'unit', 'weight_kg',
    'image_url', 'nutrition', 'available_from', 'available_until', 'is_preorder',
    'preorder_delivery_date', 'allergens', 'allowed_regions', 'pricing_type', 'min_weight',
    'max_weight', 'min_order_quantity', 'pricing_model', 'min_price', 'low_stock_threshold',
  ];
  const values = [
    req.user.id, name, description || '', category || 'other', price, quantity, normalizedUnit,
    weight_kg ?? 1.0, image_url || null, nutrition ? JSON.stringify(nutrition) : null,
    available_from || null, available_until || null, preorderValue,
    preorder.isPreorder ? preorder.preorderDeliveryDate : null, allergenResult.allergens,
    allowedRegions, pricing_type || 'unit', min_weight ?? null, max_weight ?? null,
    min_order_quantity ?? 1, pricing_model || 'fixed', min_price ?? null,
    low_stock_threshold ?? 5,
  ];
  const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
  const { rows } = await db.query(
    `INSERT INTO products (${columns.join(', ')}) VALUES (${placeholders}) RETURNING id`,
    values
  );
  const productId = rows[0].id;

  if (available_from) {
    await db.query('INSERT INTO product_scheduling (product_id, available_from) VALUES ($1, $2)', [
      productId,
      available_from,
    ]);
  }

  await cache.delByPattern('products:*');
  await notifyFollowersAboutListing({
    id: productId,
    farmer_id: req.user.id,
    name,
  });
  res.json({ success: true, id: productId, message: 'Product listed' });
});

// PUT /api/products/:id/schedule - farmer sets or updates pre-order availability
router.put('/:id/schedule', auth, async (req, res) => {
  if (req.user.role !== 'farmer')
    return res.status(403).json({ error: 'Only farmers can schedule products' });

  const product = (await db.query('SELECT id FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id])).rows[0];
  if (!product) return res.status(404).json({ error: 'Product not found or not yours' });

  const { available_from } = req.body;
  if (!available_from)
    return res.status(400).json({ error: 'available_from required (ISO 8601 datetime)' });

  await db.query(`
    INSERT INTO product_scheduling (product_id, available_from)
    VALUES ($1, $2)
    ON CONFLICT(product_id) DO UPDATE SET available_from = excluded.available_from
  `, [req.params.id, available_from]);

  res.json({ message: 'Schedule updated', product_id: req.params.id, available_from });
});

// DELETE /api/products/:id/schedule - farmer removes scheduling (makes immediately available)
router.delete('/:id/schedule', auth, async (req, res) => {
  if (req.user.role !== 'farmer')
    return res.status(403).json({ error: 'Farmers only' });

  const product = (await db.query('SELECT id FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id])).rows[0];
  if (!product) return res.status(404).json({ error: 'Product not found or not yours' });

  await db.query('DELETE FROM product_scheduling WHERE product_id = $1', [req.params.id]);
  res.json({ message: 'Schedule removed, product is now immediately available' });
});

// POST /api/products/:id/duplicate - copy an existing listing into a new private draft
router.post('/:id/duplicate', auth, requireEmailVerified, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can duplicate products', 'forbidden');

  const source = (await db.query('SELECT * FROM products WHERE id = $1', [req.params.id])).rows[0];
  if (!source) return err(res, 404, 'Product not found', 'not_found');

  // Owner or an authorized member of the same cooperative may duplicate.
  let authorized = source.farmer_id === req.user.id;
  if (!authorized) {
    const member = (await db.query(
      `SELECT 1 FROM cooperative_members cm
       JOIN cooperative_members owner ON owner.cooperative_id = cm.cooperative_id
       WHERE cm.user_id = $1 AND owner.user_id = $2`,
      [req.user.id, source.farmer_id]
    )).rows[0];
    authorized = Boolean(member);
  }
  if (!authorized) return err(res, 403, 'Not authorized to duplicate this listing', 'forbidden');

  const price = parseFloat(req.body.price ?? source.price);
  const quantity = parseInt(req.body.quantity ?? 0, 10);
  if (Number.isNaN(price) || price <= 0) return err(res, 400, 'Price must be a positive number', 'validation_error');
  if (Number.isNaN(quantity) || quantity < 0) return err(res, 400, 'Quantity must be non-negative', 'validation_error');

  const name = sanitizeText(req.body.name ?? `${source.name} (copy)`);
  const availableFrom = req.body.available_from ?? null;
  const availableUntil = req.body.available_until ?? null;
  if (availableFrom != null && Number.isNaN(new Date(availableFrom).getTime())) {
    return err(res, 400, 'available_from must be a valid date', 'validation_error');
  }
  if (availableUntil != null) {
    const until = new Date(availableUntil);
    if (Number.isNaN(until.getTime()) || until <= new Date()) {
      return err(res, 400, 'available_until must be in the future', 'validation_error');
    }
  }
  if (availableFrom != null && availableUntil != null && new Date(availableFrom) >= new Date(availableUntil)) {
    return err(res, 400, 'available_from must be before available_until', 'validation_error');
  }

  const columns = [
    'farmer_id', 'name', 'description', 'category', 'price', 'quantity', 'unit', 'weight_kg',
    'image_url', 'nutrition', 'available_from', 'available_until', 'is_preorder',
    'preorder_delivery_date', 'allergens', 'allowed_regions', 'pricing_type', 'min_weight',
    'max_weight', 'min_order_quantity', 'pricing_model', 'min_price', 'low_stock_threshold',
    'status',
  ];
  const values = [
    req.user.id, name, source.description || '', source.category || 'other', price, quantity,
    source.unit || 'unit', source.weight_kg ?? 1.0, source.image_url || null,
    source.nutrition ?? null, availableFrom, availableUntil, 0, null,
    source.allergens ?? null, source.allowed_regions ?? null, source.pricing_type || 'unit',
    source.min_weight ?? null, source.max_weight ?? null, source.min_order_quantity ?? 1,
    source.pricing_model || 'fixed', source.min_price ?? null, source.low_stock_threshold ?? 5,
    'draft',
  ];
  const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
  const { rows } = await db.query(
    `INSERT INTO products (${columns.join(', ')}) VALUES (${placeholders}) RETURNING id`,
    values
  );
  const productId = rows[0].id;

  if (availableFrom) {
    await db.query('INSERT INTO product_scheduling (product_id, available_from) VALUES ($1, $2)', [
      productId,
      availableFrom,
    ]);
  }

  await cache.delByPattern('products:*');
  res.json({
    success: true,
    id: productId,
    status: 'draft',
    message: 'Draft listing created from existing listing',
  });
});

// GET /api/products/mine/list - farmer's own products (includes unscheduled ones)
router.get('/mine/list', auth, async (req, res) => {
  if (req.user.role !== 'farmer')
    return err(res, 403, 'Farmers only', 'forbidden');

  const { rows: products } = await db.query(`
    SELECT p.*, ps.available_from
    FROM products p
    LEFT JOIN product_scheduling ps ON p.id = ps.product_id
    WHERE p.farmer_id = $1
    ORDER BY p.created_at DESC
  `, [req.user.id]);
  res.json({ success: true, data: products });
});

// PATCH /api/products/:id
router.patch('/:id', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can edit products', 'forbidden');

  const { rows: existing } = await db.query(
    'SELECT * FROM products WHERE id = $1 AND farmer_id = $2',
    [req.params.id, req.user.id]
  );
  if (!existing[0]) return err(res, 404, 'Not found or not yours', 'not_found');
  const product = existing[0];

  const allowed = [
    'name', 'description', 'price', 'quantity', 'unit', 'category',
    'low_stock_threshold', 'nutrition', 'pricing_type', 'min_weight', 'max_weight',
    'batch_id', 'is_preorder', 'preorder_delivery_date', 'allergens', 'allowed_regions',
    'grade', 'carbon_kg_per_unit', 'available_from', 'available_until', 'best_before',
  ];
  const updates = {};
  for (const key of allowed) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }
  if (Object.keys(updates).length === 0) return err(res, 400, 'No valid fields to update', 'validation_error');

  if (updates.name !== undefined) updates.name = sanitizeText(updates.name);
  if (updates.description !== undefined) updates.description = sanitizeText(updates.description);
  if (updates.unit !== undefined) {
    updates.unit = normalizeUnit(sanitizeText(updates.unit));
    if (!Object.prototype.hasOwnProperty.call(UNITS, updates.unit)) return err(res, 400, 'Unsupported produce unit', 'invalid_unit');
  }
  if (updates.category !== undefined) updates.category = sanitizeText(updates.category);
  if (updates.carbon_kg_per_unit !== undefined) {
    if (updates.carbon_kg_per_unit === null) {
      updates.carbon_kg_per_unit = null;
    } else {
      updates.carbon_kg_per_unit = parseFloat(updates.carbon_kg_per_unit);
      if (!Number.isFinite(updates.carbon_kg_per_unit) || updates.carbon_kg_per_unit < 0) {
        return err(res, 400, 'carbon_kg_per_unit must be a non-negative number or null', 'validation_error');
      }
    }
  }
  if (updates.price !== undefined) {
    updates.price = parseFloat(updates.price);
    if (Number.isNaN(updates.price) || updates.price <= 0) return err(res, 400, 'Price must be a positive number', 'validation_error');
  }
  if (updates.quantity !== undefined) {
    updates.quantity = parseInt(updates.quantity, 10);
    if (Number.isNaN(updates.quantity) || updates.quantity < 0) return err(res, 400, 'Quantity must be non-negative', 'validation_error');
  }
  if (updates.low_stock_threshold !== undefined) {
    updates.low_stock_threshold = parseInt(updates.low_stock_threshold, 10);
    if (Number.isNaN(updates.low_stock_threshold) || updates.low_stock_threshold < 0) {
      return err(res, 400, 'Threshold must be non-negative', 'validation_error');
    }
  }
  if (updates.nutrition !== undefined) {
    updates.nutrition = updates.nutrition ? JSON.stringify(updates.nutrition) : null;
  }
  if (updates.allergens !== undefined) {
    const allergenResult = parseAndValidateAllergens(updates.allergens);
    if (allergenResult.error) return err(res, 400, allergenResult.error, 'invalid_allergen');
    updates.allergens = allergenResult.allergens;
  }
  if (updates.allowed_regions !== undefined) {
    const rResult = parseAllowedRegions(updates.allowed_regions);
    if (rResult.error) return err(res, 400, rResult.error, 'validation_error');
    updates.allowed_regions = rResult.regions;
  }
  if (updates.grade !== undefined) {
    const VALID_GRADES = ['A', 'B', 'C', 'Ungraded'];
    if (!VALID_GRADES.includes(updates.grade)) return err(res, 400, 'grade must be A, B, C, or Ungraded', 'validation_error');
  }
  if (updates.best_before !== undefined) {
    if (updates.best_before !== null && !/^\d{4}-\d{2}-\d{2}$/.test(updates.best_before)) {
      return err(res, 400, 'best_before must be YYYY-MM-DD or null', 'validation_error');
    }
    const currentBestBefore = product.best_before ? String(product.best_before).split('T')[0] : null;
    const today = new Date().toISOString().split('T')[0];
    if (updates.best_before !== currentBestBefore && updates.best_before && updates.best_before > today) {
      updates.expiry_notified_at = null;
    }
  }
  if (updates.batch_id !== undefined) {
    if (updates.batch_id === null || updates.batch_id === '') {
      updates.batch_id = null;
    } else {
      const bid = parseInt(updates.batch_id, 10);
      if (Number.isNaN(bid) || bid < 1) return err(res, 400, 'batch_id must be a positive integer or null', 'validation_error');
      const { rows: bRows } = await db.query('SELECT id FROM harvest_batches WHERE id = $1 AND farmer_id = $2', [bid, req.user.id]);
      if (!bRows[0]) return err(res, 400, 'Invalid batch_id or not your batch', 'invalid_batch');
      updates.batch_id = bid;
    }
  }

  // An empty value clears that end of the window.
  for (const key of ['available_from', 'available_until']) {
    if (updates[key] === '') updates[key] = null;
  }
  if (updates.available_until != null) {
    if (new Date(updates.available_until) <= new Date()) return err(res, 400, 'available_until must be in the future', 'validation_error');
  }
  if (updates.available_from != null && Number.isNaN(new Date(updates.available_from).getTime())) {
    return err(res, 400, 'available_from must be a valid date', 'validation_error');
  }
  const patchFrom = updates.available_from !== undefined ? updates.available_from : product.available_from;
  const patchUntil = updates.available_until !== undefined ? updates.available_until : product.available_until;
  if (patchFrom != null && patchUntil != null) {
    if (new Date(patchFrom) >= new Date(patchUntil)) return err(res, 400, 'available_from must be before available_until', 'validation_error');
  }

  const nextIsPreorder = updates.is_preorder !== undefined
    ? (updates.is_preorder === true || updates.is_preorder === 1 || updates.is_preorder === '1')
    : !!product.is_preorder;
  const nextDeliveryDate = updates.preorder_delivery_date !== undefined
    ? (updates.preorder_delivery_date ? String(updates.preorder_delivery_date).trim() : null)
    : product.preorder_delivery_date;
  if (nextIsPreorder) {
    if (!nextDeliveryDate || !/^\d{4}-\d{2}-\d{2}$/.test(nextDeliveryDate)) {
      return err(res, 400, 'preorder_delivery_date must be provided as YYYY-MM-DD for pre-order products', 'validation_error');
    }
    updates.is_preorder = 1;
    updates.preorder_delivery_date = nextDeliveryDate;
  } else {
    updates.is_preorder = 0;
    updates.preorder_delivery_date = null;
  }

  const newQty = updates.quantity ?? product.quantity;
  const newThreshold = updates.low_stock_threshold ?? product.low_stock_threshold ?? 5;
  if (newQty > newThreshold) updates.low_stock_alerted = 0;

  const keys = Object.keys(updates);
  const setClauses = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
  await db.query(
    `UPDATE products SET ${setClauses} WHERE id = $${keys.length + 1}`,
    [...Object.values(updates), req.params.id]
  );

  if (updates.price !== undefined) {
    await db.query('INSERT INTO price_history (product_id, price) VALUES ($1, $2)', [req.params.id, updates.price]);
    await require('./productPriceAlerts').evaluatePriceCrossing(Number(req.params.id), updates.price);
  }
  // Keep the scheduling row in step with the listing's window.
  if (updates.available_from !== undefined) {
    if (updates.available_from) {
      await db.query(
        `INSERT INTO product_scheduling (product_id, available_from) VALUES ($1, $2)
         ON CONFLICT(product_id) DO UPDATE SET available_from = excluded.available_from`,
        [req.params.id, updates.available_from]
      );
    } else {
      await db.query('DELETE FROM product_scheduling WHERE product_id = $1', [req.params.id]);
    }
  }

  // Lowering the quantity, or raising the threshold, can cross the alert line.
  // A threshold of 0 turns alerts off.
  if (
    (updates.quantity !== undefined || updates.low_stock_threshold !== undefined) &&
    newThreshold > 0 && newQty <= newThreshold && !product.low_stock_alerted
  ) {
    await evaluateLowStock(req.params.id);
  }

  await cache.delByPattern('products:*');
  res.json({ success: true, message: 'Product updated' });
});

/**
 * @swagger
 * /api/products/{id}:
 *   delete:
 *     summary: Delete a product listing (farmer only)
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Product deleted
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *       404:
 *         description: Not found or not yours
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 *       409:
 *         description: Conflict - product has open or paid orders
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 error: { type: string }
 *                 code: { type: string }
 *                 openOrders: { type: array }
 */
// DELETE /api/products/:id
router.delete('/:id', auth, async (req, res) => {
  const { rowCount } = await db.query(
    'DELETE FROM products WHERE id = $1 AND farmer_id = $2',
    [req.params.id, req.user.id]
  );
  if (rowCount === 0) return err(res, 404, 'Not found or not yours', 'not_found');
  await cache.delByPattern('products:*');
  res.json({ success: true, message: 'Deleted' });
});

async function restockProduct(req, res) {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can restock products', 'forbidden');
  const quantity = parseInt(req.body.quantity, 10);
  if (Number.isNaN(quantity) || quantity <= 0) return err(res, 400, 'Quantity must be a positive integer', 'validation_error');

  try {
    const { rows } = await db.query('SELECT * FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id]);
    const product = rows[0];
    if (!product) return err(res, 404, 'Product not found or not yours', 'not_found');

    const wasOutOfStock = product.quantity === 0;
    // Restocking above the threshold re-arms the next low-stock alert.
    await db.query(
      `UPDATE products
       SET quantity = quantity + $1,
           low_stock_alerted = CASE WHEN quantity + $1 > COALESCE(low_stock_threshold, 0) THEN 0 ELSE low_stock_alerted END
       WHERE id = $2`,
      [quantity, req.params.id]
    );
    await cache.delByPattern('products:*');

    let waitlistResults = null;
    if (wasOutOfStock) {
      const processor = new AutomaticOrderProcessor();
      waitlistResults = await processor.processWaitlistOnRestock(parseInt(req.params.id), quantity);
      if (!waitlistResults.success) logger.error('[Restock] Waitlist processing failed', { error: waitlistResults.error });

      const { rows: subscribers } = await db.query(
        `SELECT u.email, u.name FROM stock_alerts sa JOIN users u ON sa.user_id = u.id WHERE sa.product_id = $1`,
        [req.params.id]
      );
      if (subscribers.length > 0) {
        await db.query('DELETE FROM stock_alerts WHERE product_id = $1', [req.params.id]);
        Promise.all(subscribers.map((s) => sendBackInStockEmail({ email: s.email, name: s.name, productName: product.name })))
          .catch((e) => logger.error('[stock-alert] Email send failed', { error: e.message }));
      }
    }

    const response = { success: true, message: 'Restocked successfully' };
    if (waitlistResults) {
      if (waitlistResults.success === false) {
        response.waitlist = {
          success: false,
          error: waitlistResults.error,
          code: waitlistResults.code,
        };
      } else {
        response.waitlist = {
          success: true,
          processed: waitlistResults.processed || 0,
          skipped: waitlistResults.skipped || 0,
          totalEntries: waitlistResults.totalEntries || 0,
          remainingStock: waitlistResults.remainingStock || quantity,
          errors: waitlistResults.errors || [],
        };
      }
    }
    res.json(response);
  } catch (error) {
    logger.error('[Restock] Error processing restock', { error: error.message, stack: error.stack });
    return err(res, 500, 'Internal server error during restock', 'internal_error');
  }
}

router.patch('/:id/restock', auth, restockProduct);
// Preserve the old POST method while sharing the canonical restock behavior.
router.post('/:id/restock', auth, restockProduct);

// POST /api/products/:id/alert
router.post('/:id/alert', auth, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Only buyers can set alerts', 'forbidden');
  const { rows } = await db.query('SELECT id, quantity FROM products WHERE id = $1', [req.params.id]);
  if (!rows[0]) return err(res, 404, 'Product not found', 'not_found');
  if (rows[0].quantity > 0) return err(res, 400, 'Product is already in stock', 'in_stock');
  try {
    await db.query('INSERT INTO stock_alerts (user_id, product_id) VALUES ($1, $2)', [req.user.id, req.params.id]);
    res.json({ success: true, message: 'Alert set' });
  } catch (e) {
    if (e.message.includes('UNIQUE') || e.code === '23505') return err(res, 409, 'Alert already set', 'conflict');
    throw e;
  }
});

// DELETE /api/products/:id/alert
router.delete('/:id/alert', auth, async (req, res) => {
  await db.query('DELETE FROM stock_alerts WHERE user_id = $1 AND product_id = $2', [req.user.id, req.params.id]);
  res.json({ success: true, message: 'Alert removed' });
});

// GET /api/products/:id/alert/status
router.get('/:id/alert/status', auth, async (req, res) => {
  const { rows } = await db.query('SELECT id FROM stock_alerts WHERE user_id = $1 AND product_id = $2', [req.user.id, req.params.id]);
  res.json({ success: true, subscribed: !!rows[0] });
});

// GET /api/products/:id/images
router.get('/:id/images', async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM product_images WHERE product_id = $1 ORDER BY sort_order ASC, id ASC',
    [req.params.id]
  );
  res.json({ success: true, data: rows });
});

// POST /api/products/:id/images
router.post('/:id/images', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can upload images', 'forbidden');
  const { rows } = await db.query('SELECT * FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id]);
  if (!rows[0]) return err(res, 404, 'Product not found or not yours', 'not_found');

  upload.array('images', 5)(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr.code === 'LIMIT_FILE_SIZE') return err(res, 400, 'Each image must be 5 MB or smaller', 'file_too_large');
      if (uploadErr.code === 'LIMIT_UNEXPECTED_FILE') return err(res, 400, 'Maximum 5 images allowed', 'too_many_files');
      if (uploadErr.code === 'INVALID_TYPE') return err(res, 400, uploadErr.message, 'invalid_file_type');
      return err(res, 400, 'Upload failed', 'upload_error');
    }
    if (!req.files || req.files.length === 0) return err(res, 400, 'No image files provided', 'no_file');

    const { rows: countRows } = await db.query('SELECT COUNT(*) as count FROM product_images WHERE product_id = $1', [req.params.id]);
    const existing = parseInt(countRows[0].count);
    if (existing + req.files.length > 5) return err(res, 400, `Cannot exceed 5 images. Currently have ${existing}.`, 'too_many_files');

    const { rows: maxRows } = await db.query('SELECT MAX(sort_order) as m FROM product_images WHERE product_id = $1', [req.params.id]);
    const maxOrder = maxRows[0].m ?? -1;

    for (let i = 0; i < req.files.length; i++) {
      await db.query(
        'INSERT INTO product_images (product_id, url, sort_order) VALUES ($1, $2, $3)',
        [req.params.id, `/uploads/${req.files[i].filename}`, maxOrder + 1 + i]
      );
    }

    const { rows: images } = await db.query(
      'SELECT * FROM product_images WHERE product_id = $1 ORDER BY sort_order ASC, id ASC',
      [req.params.id]
    );
    if (images.length > 0) await db.query('UPDATE products SET image_url = $1 WHERE id = $2', [images[0].url, req.params.id]);
    res.json({ success: true, data: images });
  });
});

// DELETE /api/products/:id/images/:imgId
router.delete('/:id/images/:imgId', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can delete images', 'forbidden');
  const { rows: pRows } = await db.query('SELECT * FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id]);
  if (!pRows[0]) return err(res, 404, 'Product not found or not yours', 'not_found');
  const { rows: iRows } = await db.query('SELECT * FROM product_images WHERE id = $1 AND product_id = $2', [req.params.imgId, req.params.id]);
  if (!iRows[0]) return err(res, 404, 'Image not found', 'not_found');

  await db.query('DELETE FROM product_images WHERE id = $1', [req.params.imgId]);
  const fs = require('fs');
  const filePath = require('path').join(__dirname, '../../uploads', require('path').basename(iRows[0].url));
  try { fs.unlinkSync(filePath); } catch { /* File may already have been removed. */ }

  const { rows: firstRows } = await db.query(
    'SELECT url FROM product_images WHERE product_id = $1 ORDER BY sort_order ASC, id ASC LIMIT 1',
    [req.params.id]
  );
  await db.query('UPDATE products SET image_url = $1 WHERE id = $2', [firstRows[0]?.url ?? null, req.params.id]);
  res.json({ success: true, message: 'Image deleted' });
});

// PATCH /api/products/:id/images/reorder
router.patch('/:id/images/reorder', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can reorder images', 'forbidden');
  const { rows } = await db.query('SELECT * FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id]);
  if (!rows[0]) return err(res, 404, 'Product not found or not yours', 'not_found');

  const { order } = req.body;
  if (!Array.isArray(order)) return err(res, 400, 'order must be an array', 'validation_error');
  for (const { id, sort_order } of order) {
    await db.query('UPDATE product_images SET sort_order = $1 WHERE id = $2 AND product_id = $3', [sort_order, id, req.params.id]);
  }

  const { rows: firstRows } = await db.query(
    'SELECT url FROM product_images WHERE product_id = $1 ORDER BY sort_order ASC, id ASC LIMIT 1',
    [req.params.id]
  );
  if (firstRows[0]) await db.query('UPDATE products SET image_url = $1 WHERE id = $2', [firstRows[0].url, req.params.id]);

  res.json({ success: true, message: 'Images reordered' });
});

// GET /api/products/:id/carbon
router.get('/:id/carbon', async (req, res) => {
  const { lat, lng } = req.query;
  const { rows } = await db.query(
    `SELECT p.*, u.location, u.name as farmer_name FROM products p JOIN users u ON p.farmer_id = u.id WHERE p.id = $1`,
    [req.params.id]
  );
  if (!rows[0]) return err(res, 404, 'Product not found', 'not_found');

  const product = rows[0];
  const { explainCarbonFootprint, calculateDistance } = require('../utils/carbon');
  const { getCarbonInputsForProduct } = require('../utils/carbonInputs');
  let distanceKm = null;
  if (lat && lng && product.location) {
    const locMatch = product.location.match(/(-?\d+\.?\d*),\s*(-?\d+\.?\d*)/);
    if (locMatch) distanceKm = calculateDistance(parseFloat(lat), parseFloat(lng), parseFloat(locMatch[1]), parseFloat(locMatch[2]));
  }
  const carbonInputs = await getCarbonInputsForProduct(db, product.farmer_id, product.id);
  const estimate = explainCarbonFootprint(product, 1, distanceKm, { carbonInputs });
  res.json({
    success: true,
    data: {
      productId: product.id,
      productName: product.name,
      category: product.category,
      carbonKgPerUnit: estimate.carbonKg,
      supermarketCarbonKg: estimate.supermarketCarbonKg,
      savingsPercent: estimate.savingsPercent,
      distanceKm: distanceKm === null ? null : Math.round(distanceKm),
      isEstimate: estimate.isEstimate,
      methodology: estimate.methodology,
      methodologyVersion: estimate.methodologyVersion,
      methodologyUpdatedAt: estimate.methodologyUpdatedAt,
      factorSource: estimate.factorSource,
      factorSources: estimate.factorSources,
      inputs: estimate.inputs,
      factors: estimate.factors,
      dataQuality: estimate.dataQuality,
      verifiedFarmData: estimate.verifiedFarmData,
      reviewStatus: estimate.reviewStatus,
      declined: estimate.declined,
      fallbackMethodology: estimate.methodologyVersion,
      missingInputs: estimate.missingInputs,
    },
  });
});

// GET /api/products/:id/tiers
router.get('/:id/tiers', async (req, res) => {
  const { rows } = await db.query(
    'SELECT id, min_quantity, price_per_unit FROM price_tiers WHERE product_id = $1 ORDER BY min_quantity ASC',
    [req.params.id]
  );
  res.json({ success: true, data: rows });
});

// POST /api/products/:id/tiers
router.post('/:id/tiers', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can manage price tiers', 'forbidden');
  const { rows } = await db.query('SELECT * FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id]);
  if (!rows[0]) return err(res, 404, 'Product not found or not yours', 'not_found');

  const { tiers } = req.body;
  if (!Array.isArray(tiers)) return err(res, 400, 'tiers must be an array', 'validation_error');

  const sortedTiers = [...tiers].sort((a, b) => a.min_quantity - b.min_quantity);
  for (let i = 0; i < sortedTiers.length; i++) {
    const tier = sortedTiers[i];
    if (!tier.min_quantity || tier.min_quantity < 1 || !Number.isInteger(tier.min_quantity)) return err(res, 400, 'min_quantity must be a positive integer', 'validation_error');
    if (!tier.price_per_unit || tier.price_per_unit <= 0) return err(res, 400, 'price_per_unit must be a positive number', 'validation_error');
    if (i > 0 && tier.min_quantity <= sortedTiers[i - 1].min_quantity) return err(res, 409, 'Overlapping tier ranges detected', 'tier_overlap');
    // Volume discount: each successive tier must have a lower or equal price
    if (i > 0 && tier.price_per_unit > sortedTiers[i - 1].price_per_unit) return err(res, 400, 'price_per_unit must be <= the price of the previous tier (volume discount required)', 'validation_error');
  }

  await db.query('DELETE FROM price_tiers WHERE product_id = $1', [req.params.id]);
  for (const tier of sortedTiers) {
    await db.query('INSERT INTO price_tiers (product_id, min_quantity, price_per_unit) VALUES ($1, $2, $3)', [req.params.id, tier.min_quantity, tier.price_per_unit]);
  }

  const { rows: newTiers } = await db.query(
    'SELECT id, min_quantity, price_per_unit FROM price_tiers WHERE product_id = $1 ORDER BY min_quantity ASC',
    [req.params.id]
  );
  res.json({ success: true, data: newTiers });
});

// DELETE /api/products/:id/tiers/:tierId
router.delete('/:id/tiers/:tierId', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can manage price tiers', 'forbidden');
  const { rows: prodRows } = await db.query('SELECT * FROM products WHERE id = $1 AND farmer_id = $2', [req.params.id, req.user.id]);
  if (!prodRows[0]) return err(res, 404, 'Product not found or not yours', 'not_found');

  const { rows: tierRows } = await db.query('SELECT * FROM price_tiers WHERE id = $1 AND product_id = $2', [req.params.tierId, req.params.id]);
  if (!tierRows[0]) return err(res, 404, 'Tier not found', 'not_found');

  const deletedTier = tierRows[0];
  await db.query('DELETE FROM price_tiers WHERE id = $1', [req.params.tierId]);

  // Recalculate active subscriptions that used this tier's quantity bracket
  // Set their next price to be recalculated at next order time by clearing any cached price
  // (subscriptions use live getTierPrice at order time, so deleting the tier is sufficient;
  //  but we log affected subscriptions for visibility)
  const { rows: affected } = await db.query(
    'SELECT id FROM subscriptions WHERE product_id = $1 AND quantity >= $2 AND active = 1',
    [req.params.id, deletedTier.min_quantity]
  );
  if (affected.length > 0) {
    logger.info('[tiers] Deleted tier may affect subscriptions; prices will recalculate at next order', {
      tierId: req.params.tierId, productId: req.params.id, affectedSubscriptions: affected.length,
    });
  }

  res.json({ success: true });
});

// GET /api/products/:id/price-history
router.get('/:id/price-history', async (req, res) => {
  const cutoff = db.isPostgres ? `NOW() - INTERVAL '30 days'` : `datetime('now', '-30 days')`;
  const { rows } = await db.query(
    `SELECT price, recorded_at FROM price_history WHERE product_id = $1 AND recorded_at >= ${cutoff} ORDER BY recorded_at ASC`,
    [req.params.id]
  );
  res.json({ success: true, data: rows });
});

// GET /api/products/:id/stock-stream — public SSE endpoint
router.get('/:id/stock-stream', async (req, res) => {
  const productId = req.params.id;
  const { rows } = await db.query('SELECT quantity FROM products WHERE id = $1', [productId]);
  if (!rows[0]) return res.status(404).json({ error: 'Product not found' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Send current stock immediately
  res.write(`data: ${JSON.stringify({ quantity: rows[0].quantity })}\n\n`);

  // Register client
  if (!stockClients.has(productId)) stockClients.set(productId, new Set());
  stockClients.get(productId).add(res);

  // Heartbeat every 30 s to prevent proxy timeouts
  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 30000);

  req.on('close', () => {
    clearInterval(heartbeat);
    const clients = stockClients.get(productId);
    if (clients) {
      clients.delete(res);
      if (clients.size === 0) stockClients.delete(productId);
    }
  });
});

/**
 * @swagger
 * /api/products/{id}/batches:
 *   get:
 *     summary: Get harvest batch traceability details for a product
 *     tags: [Products]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *         description: Product ID
 *     responses:
 *       200:
 *         description: Harvest batch details for the product
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: integer }
 *                       batch_code: { type: string }
 *                       harvest_date: { type: string, format: date }
 *                       location: { type: string, nullable: true }
 *                       certifications: { type: string, nullable: true }
 *                       notes: { type: string, nullable: true }
 *                       created_at: { type: string, format: date-time }
 *       404:
 *         description: Product not found
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
// GET /api/products/:id/region-availability — can this viewer order the listing?
// Returns only a status and the farmer's published region codes. The order
// service stays the final authority and still enforces the restriction.
router.get('/:id/region-availability', optionalAuth, async (req, res) => {
  const { rows } = await db.query('SELECT id, allowed_regions FROM products WHERE id = $1', [req.params.id]);
  if (!rows[0]) return err(res, 404, 'Product not found', 'not_found');
  let regions = [];
  try { regions = rows[0].allowed_regions ? JSON.parse(rows[0].allowed_regions) : []; } catch { regions = []; }
  if (!Array.isArray(regions) || regions.length === 0) {
    return res.json({ success: true, data: { restricted: false, status: 'unrestricted', regions: [] } });
  }
  let buyer = null;
  if (req.user) buyer = (await db.query('SELECT * FROM users WHERE id = $1', [req.user.id])).rows[0] || null;
  const { allowed, country } = await checkGeoFence(rows[0], buyer, req.ip || req.socket?.remoteAddress || '');
  // checkGeoFence fails open when the buyer's country is unknown.
  const status = country ? (allowed ? 'available' : 'not_available') : 'unknown';
  res.json({ success: true, data: { restricted: true, status, regions } });
});

// GET /api/products/:id/trace — buyer-facing provenance for the product's batch.
// A response allowlist: only the farm name, harvest date, location, an opaque
// batch reference (the batch UUID) and the batch state. Internal batch ids,
// certification documents, notes and farmer contact data are never returned.
router.get('/:id/trace', async (req, res) => {
  const { rows } = await db.query(
    `SELECT hb.uuid, hb.harvest_date, hb.location, hb.status, u.name AS farm_name
     FROM products p
     JOIN harvest_batches hb ON hb.id = p.batch_id
     JOIN users u ON u.id = p.farmer_id
     WHERE p.id = $1`,
    [req.params.id],
  );
  if (!rows[0]) return err(res, 404, 'No trace record for this product', 'not_found');
  const b = rows[0];
  res.json({
    success: true,
    data: {
      farm_name: b.farm_name,
      harvest_date: b.harvest_date,
      location: b.location || null,
      batch_ref: b.uuid,
      state: b.status || 'active',
    },
  });
});

// GET /api/products/:id/batches — public traceability endpoint
router.get('/:id/batches', async (req, res) => {
  const productId = parseInt(req.params.id, 10);
  if (!productId || productId < 1) return res.status(400).json({ success: false, error: 'Invalid product id', code: 'validation_error' });

  const { rows: prodRows } = await db.query(
    'SELECT batch_id FROM products WHERE id = $1',
    [productId],
  );
  if (!prodRows[0]) return res.status(404).json({ success: false, error: 'Product not found', code: 'not_found' });

  if (!prodRows[0].batch_id) {
    return res.json({ success: true, data: [] });
  }

  const { rows } = await db.query(
    `SELECT id, batch_code, harvest_date, location, certifications, notes, created_at
     FROM harvest_batches WHERE id = $1`,
    [prodRows[0].batch_id],
  );
  res.json({ success: true, data: rows });
});


// POST /api/products/:id/waitlist — join the waitlist for an out-of-stock product
router.post('/:id/waitlist', auth, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Only buyers can join waitlists', 'forbidden');

  const productId = parseInt(req.params.id, 10);
  const quantity = req.body.quantity === undefined ? 1 : Number(req.body.quantity);
  if (!Number.isInteger(productId) || productId < 1) {
    return err(res, 400, 'Product ID must be a positive integer', 'invalid_product_id');
  }
  if (!Number.isInteger(quantity) || quantity < 1) {
    return err(res, 400, 'Quantity must be a positive integer', 'invalid_quantity');
  }

  try {
    const service = new WaitlistService();
    const result = await service.joinWaitlist(req.user.id, productId, quantity);
    if (!result.success) {
      const statusCode = ['BUYER_NOT_FOUND', 'PRODUCT_NOT_FOUND'].includes(result.code)
        ? 404
        : result.code === 'INTERNAL_ERROR'
          ? 500
          : 400;
      return err(res, statusCode, result.error, result.code || 'waitlist_error');
    }

    return res.status(201).json({
      success: true,
      message: 'Joined waitlist',
      position: result.position,
      totalWaiting: result.totalWaiting,
      data: result.entry,
    });
  } catch (error) {
    logger.error('[Waitlist] join failed', { error: error.message });
    return err(res, 500, 'Internal server error', 'internal_error');
  }
});

// DELETE /api/products/:id/waitlist — leave waitlist
router.delete('/:id/waitlist', auth, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Only buyers can leave waitlists', 'forbidden');
  try {
    const service = new WaitlistService();
    const result = await service.leaveWaitlist(req.user.id, parseInt(req.params.id, 10));
    if (!result.success) return err(res, 400, result.error, result.code || 'waitlist_error');
    res.json({ success: true, message: result.message || 'Left waitlist' });
  } catch (error) {
    logger.error('[Waitlist] leave failed', { error: error.message });
    return err(res, 500, 'Internal server error', 'internal_error');
  }
});

module.exports = router;
module.exports.broadcastStockUpdate = broadcastStockUpdate;
