const router = require('express').Router();
const db = require('../db/schema');
const { monthBucket, sixMonthsAgo } = require('../db/dialect');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');

// All analytics routes require authentication
router.use(auth);

// GET /api/analytics/farmer
router.get('/farmer', async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const farmerId = req.user.id;

  const { rows: totalsRows } = await db.query(
    `SELECT COUNT(*) as order_count, COALESCE(SUM(o.total_price), 0) as total_revenue
     FROM orders o JOIN products p ON o.product_id = p.id
     WHERE p.farmer_id = $1 AND o.status = 'paid'`,
    [farmerId]
  );

  const { rows: topProducts } = await db.query(
    `SELECT p.name, COALESCE(SUM(o.total_price), 0) as revenue, COUNT(*) as orders
     FROM orders o JOIN products p ON o.product_id = p.id
     WHERE p.farmer_id = $1 AND o.status = 'paid'
     GROUP BY p.id, p.name ORDER BY revenue DESC LIMIT 5`,
    [farmerId]
  );

  const monthlyQuery = `SELECT ${monthBucket('o.created_at', db.isPostgres)} as month,
          COALESCE(SUM(o.total_price), 0) as revenue, COUNT(*) as orders
   FROM orders o JOIN products p ON o.product_id = p.id
   WHERE p.farmer_id = $1 AND o.status = 'paid'
     AND o.created_at >= ${sixMonthsAgo(db.isPostgres)}
   GROUP BY month ORDER BY month ASC`;

  const { rows: monthly } = await db.query(monthlyQuery, [farmerId]);

  res.json({
    success: true,
    data: {
      total_revenue: totalsRows[0].total_revenue,
      order_count: totalsRows[0].order_count,
      top_products: topProducts,
      monthly,
    },
  });
});

// GET /api/analytics/farmer/waitlist — waitlist analytics per product (farmer only)
router.get('/farmer/waitlist', async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const farmerId = req.user.id;

  // Queue length: active waitlist entries per product
  const { rows: queueRows } = await db.query(
    `SELECT w.product_id, p.name AS product_name, COUNT(*) AS queue_length
     FROM waitlist_entries w
     JOIN products p ON w.product_id = p.id
     WHERE p.farmer_id = $1
     GROUP BY w.product_id, p.name`,
    [farmerId]
  );

  // Average wait time: time from waitlist join to first paid order for that buyer+product
  const { rows: waitRows } = await db.query(
    db.isPostgres
      ? `SELECT w.product_id,
                AVG(EXTRACT(EPOCH FROM (o.created_at - w.created_at)) / 3600) AS avg_wait_hours
         FROM waitlist_entries w
         JOIN orders o ON o.product_id = w.product_id AND o.buyer_id = w.buyer_id AND o.status = 'paid'
         JOIN products p ON w.product_id = p.id
         WHERE p.farmer_id = $1
         GROUP BY w.product_id`
      : `SELECT w.product_id,
                AVG((julianday(o.created_at) - julianday(w.created_at)) * 24) AS avg_wait_hours
         FROM waitlist_entries w
         JOIN orders o ON o.product_id = w.product_id AND o.buyer_id = w.buyer_id AND o.status = 'paid'
         JOIN products p ON w.product_id = p.id
         WHERE p.farmer_id = ?
         GROUP BY w.product_id`,
    [farmerId]
  );

  // Conversion rate: paid orders / total waitlist joins per product
  const { rows: convRows } = await db.query(
    `SELECT w.product_id,
            COUNT(DISTINCT w.buyer_id) AS total_joins,
            COUNT(DISTINCT o.buyer_id) AS converted
     FROM waitlist_entries w
     JOIN products p ON w.product_id = p.id
     LEFT JOIN orders o ON o.product_id = w.product_id AND o.buyer_id = w.buyer_id AND o.status = 'paid'
     WHERE p.farmer_id = $1
     GROUP BY w.product_id`,
    [farmerId]
  );

  // Merge results by product_id
  const waitMap = new Map(waitRows.map((r) => [Number(r.product_id), r]));
  const convMap = new Map(convRows.map((r) => [Number(r.product_id), r]));

  const ALERT_THRESHOLD = 10;
  const analytics = queueRows.map((r) => {
    const pid = Number(r.product_id);
    const wait = waitMap.get(pid);
    const conv = convMap.get(pid);
    const totalJoins = conv ? Number(conv.total_joins) : 0;
    const converted = conv ? Number(conv.converted) : 0;
    return {
      product_id: pid,
      product_name: r.product_name,
      queue_length: Number(r.queue_length),
      avg_wait_hours: wait ? parseFloat(Number(wait.avg_wait_hours).toFixed(2)) : null,
      conversion_rate: totalJoins > 0 ? parseFloat(((converted / totalJoins) * 100).toFixed(1)) : null,
      alert: Number(r.queue_length) > ALERT_THRESHOLD,
    };
  });

  res.json({ success: true, data: analytics });
});

// GET /api/analytics/farmer/forecast
router.get('/farmer/forecast', async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');

  const farmerId = req.user.id;
  const query = db.isPostgres
    ? `SELECT p.id AS product_id,
              p.name AS product_name,
              DATE_TRUNC('week', o.created_at) AS week_start,
              SUM(o.quantity) AS units_sold
       FROM products p
       LEFT JOIN orders o ON o.product_id = p.id
         AND o.status = 'paid'
         AND o.created_at >= NOW() - INTERVAL '8 weeks'
       WHERE p.farmer_id = $1
       GROUP BY p.id, p.name, week_start
       ORDER BY p.id, week_start ASC`
    : `SELECT p.id AS product_id,
              p.name AS product_name,
              strftime('%Y-%W', o.created_at) AS week_key,
              SUM(o.quantity) AS units_sold
       FROM products p
       LEFT JOIN orders o ON o.product_id = p.id
         AND o.status = 'paid'
         AND o.created_at >= datetime('now', '-56 days')
       WHERE p.farmer_id = ?
       GROUP BY p.id, p.name, week_key
       ORDER BY p.id, week_key ASC`;

  const { rows } = await db.query(query, [farmerId]);

  const byProduct = new Map();
  for (const row of rows) {
    if (!byProduct.has(row.product_id)) {
      byProduct.set(row.product_id, {
        product_id: row.product_id,
        product_name: row.product_name,
        weeks: [],
      });
    }
    if (row.units_sold != null) {
      byProduct.get(row.product_id).weeks.push(Number(row.units_sold));
    }
  }

  const forecast = [];
  for (const [, p] of byProduct.entries()) {
    const weekCount = p.weeks.length;
    if (weekCount < 2) {
      forecast.push({
        product_id: p.product_id,
        product_name: p.product_name,
        avg_weekly_sales: null,
        trend: 'stable',
        note: 'Insufficient data',
      });
      continue;
    }

    const sum = p.weeks.reduce((acc, v) => acc + v, 0);
    const avg = sum / weekCount;

    const half = Math.floor(weekCount / 2);
    const firstHalfAvg = p.weeks.slice(0, half).reduce((a, v) => a + v, 0) / half;
    const secondHalfAvg = p.weeks.slice(half).reduce((a, v) => a + v, 0) / (weekCount - half);
    const delta = secondHalfAvg - firstHalfAvg;
    const threshold = Math.max(1, firstHalfAvg * 0.1);

    let trend = 'stable';
    if (delta > threshold) trend = 'up';
    if (delta < -threshold) trend = 'down';

    forecast.push({
      product_id: p.product_id,
      product_name: p.product_name,
      avg_weekly_sales: Number(avg.toFixed(2)),
      trend,
    });
  }

  res.json({ success: true, data: forecast });
});

// Minimum number of distinct farmers in a comparable group before its price
// range is disclosed. Groups below this threshold are suppressed so that no
// individual farmer's price can be inferred from the aggregate.
const MIN_COMPARABLE_SAMPLE = 3;

// Normalize a crop/category label so that "Tomatoes", "tomato" and " TOMATOES "
// collapse into the same comparable group.
function normalizeCrop(value) {
  if (value == null) return 'other';
  const base = String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!base) return 'other';
  return base.endsWith('s') && base.length > 3 ? base.slice(0, -1) : base;
}

// Normalize a unit label ("KG", "kg ", "kgs") into a single comparable token.
function normalizeUnit(value) {
  if (value == null) return 'unit';
  const base = String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!base) return 'unit';
  return base.endsWith('s') && base.length > 2 ? base.slice(0, -1) : base;
}

// Normalize a region label (farmer location) into a comparable token.
function normalizeRegion(value) {
  if (value == null) return 'unknown';
  const base = String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return base || 'unknown';
}

// GET /api/analytics/farmer/price-history
// Farmer-facing price history: the farmer's own listing price changes over
// time, plus aggregated comparable price ranges grouped by normalized crop,
// unit, region and date window. Small groups are suppressed.
router.get('/farmer/price-history', async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');

  const farmerId = req.user.id;
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 90, 1), 365);
  const windowDays = Math.min(Math.max(parseInt(req.query.window, 10) || 30, 1), 365);

  const cutoff = db.isPostgres
    ? `NOW() - INTERVAL '${days} days'`
    : `datetime('now', '-${days} days')`;

  // 1. The farmer's own listing price changes over time.
  const { rows: ownRows } = await db.query(
    `SELECT ph.product_id,
            p.name AS product_name,
            p.unit AS unit,
            ph.price,
            ph.recorded_at
     FROM price_history ph
     JOIN products p ON p.id = ph.product_id
     WHERE p.farmer_id = $1 AND ph.recorded_at >= ${cutoff}
     ORDER BY ph.recorded_at ASC`,
    [farmerId]
  );

  const ownByProduct = new Map();
  for (const row of ownRows) {
    if (!ownByProduct.has(row.product_id)) {
      ownByProduct.set(row.product_id, {
        product_id: row.product_id,
        product_name: row.product_name,
        unit: row.unit,
        changes: [],
      });
    }
    ownByProduct.get(row.product_id).changes.push({
      price: Number(row.price),
      recorded_at: row.recorded_at,
    });
  }

  // 2. Comparable listings across all farmers, grouped by normalized crop,
  //    unit, region and date window.
  const { rows: comparableRows } = await db.query(
    `SELECT p.id AS product_id,
            p.farmer_id AS farmer_id,
            p.name AS product_name,
            p.category AS category,
            p.price AS price,
            p.unit AS unit,
            u.location AS location,
            p.created_at AS created_at
     FROM products p
     JOIN users u ON u.id = p.farmer_id
     WHERE p.created_at >= ${cutoff}`,
    []
  );

  const groups = new Map();
  for (const row of comparableRows) {
    const crop = normalizeCrop(row.category || row.product_name);
    const unit = normalizeUnit(row.unit);
    const region = normalizeRegion(row.location);
    const created = new Date(row.created_at);
    if (Number.isNaN(created.getTime())) continue;
    const windowStart = new Date(
      Math.floor(created.getTime() / (windowDays * 86400000)) * windowDays * 86400000
    );
    const windowEnd = new Date(windowStart.getTime() + windowDays * 86400000);
    const key = `${crop}|${unit}|${region}|${windowStart.toISOString()}`;
    if (!groups.has(key)) {
      groups.set(key, {
        crop,
        unit,
        region,
        window_start: windowStart.toISOString(),
        window_end: windowEnd.toISOString(),
        prices: [],
        farmers: new Set(),
      });
    }
    const group = groups.get(key);
    group.prices.push(Number(row.price));
    group.farmers.add(row.farmer_id);
  }

  const comparable = [];
  for (const group of groups.values()) {
    const sampleSize = group.farmers.size;
    // Suppress small groups so no individual farmer's price is exposed.
    if (sampleSize < MIN_COMPARABLE_SAMPLE) continue;
    const sorted = group.prices.slice().sort((a, b) => a - b);
    comparable.push({
      crop: group.crop,
      unit: group.unit,
      region: group.region,
      window_start: group.window_start,
      window_end: group.window_end,
      sample_size: sampleSize,
      listing_count: sorted.length,
      min_price: sorted[0],
      max_price: sorted[sorted.length - 1],
      median_price: sorted[Math.floor(sorted.length / 2)],
    });
  }
  comparable.sort((a, b) => (a.crop < b.crop ? -1 : a.crop > b.crop ? 1 : 0));

  res.json({
    success: true,
    data: {
      own_price_history: Array.from(ownByProduct.values()),
      comparable_ranges: comparable,
      meta: {
        days,
        window_days: windowDays,
        min_sample_size: MIN_COMPARABLE_SAMPLE,
        suppressed_groups: groups.size - comparable.length,
      },
    },
  });
});

// GET /api/analytics/farmer/demand-heatmap - Geographic demand heatmap
router.get('/farmer/demand-heatmap', async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');

  const farmerId = req.user.id;
  const { from, to } = req.query;

  // Build date filter
  let dateFilter = '';
  const params = [farmerId];
  if (from) {
    dateFilter += ` AND o.created_at >= $${params.length + 1}`;
    params.push(from);
  }
  if (to) {
    dateFilter += ` AND o.created_at <= $${params.length + 1}`;
    params.push(to);
  }

  // Aggregate orders by buyer city/region
  const query = `
    SELECT 
      COALESCE(a.city, 'Unknown') as city,
      COALESCE(a.state, 'Unknown') as state,
      COALESCE(a.country, 'Unknown') as country,
      COALESCE(a.latitude, 0) as latitude,
      COALESCE(a.longitude, 0) as longitude,
      COUNT(*) as order_count,
      COALESCE(SUM(o.total_price), 0) as total_revenue
    FROM orders o
    JOIN products p ON o.product_id = p.id
    JOIN users buyer ON o.buyer_id = buyer.id
    LEFT JOIN addresses a ON buyer.id = a.user_id AND a.is_default = true
    WHERE p.farmer_id = $1 AND o.status = 'paid' ${dateFilter}
    GROUP BY a.city, a.state, a.country, a.latitude, a.longitude
    ORDER BY order_count DESC
  `;

  const { rows: regions } = await db.query(query, params);

  // Build GeoJSON FeatureCollection
  const features = regions
    .filter(r => r.latitude !== 0 && r.longitude !== 0) // Only include entries with valid coordinates
    .map(r => ({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [parseFloat(r.longitude), parseFloat(r.latitude)],
      },
      properties: {
        city: r.city,
        state: r.state,
        country: r.country,
        order_count: parseInt(r.order_count),
        total_revenue: parseFloat(r.total_revenue),
      },
    }));

  const geoJson = {
    type: 'FeatureCollection',
    features,
  };

  // Get top 5 regions
  const topRegions = regions.slice(0, 5).map(r => ({
    region: `${r.city}, ${r.state}, ${r.country}`,
    orders: parseInt(r.order_count),
    revenue: parseFloat(r.total_revenue),
  }));

  res.json({
    success: true,
    data: {
      geoJson,
      topRegions,
      totalRegions: regions.length,
    },
  });
});

// GET /api/analytics/farmer/carbon - per-listing carbon footprint estimates
router.get('/farmer/carbon', async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const farmerId = req.user.id;

  const { rows } = await db.query(
    `SELECT id, name, category, unit, quantity, carbon_kg_per_unit
     FROM products
     WHERE farmer_id = $1
     ORDER BY name ASC, id ASC`,
    [farmerId]
  );

  const { estimateCarbonFootprint } = require('../utils/carbon');
  const listings = rows.map((product) => {
    const supplied = Number(product.carbon_kg_per_unit);
    const hasFarmerValue =
      product.carbon_kg_per_unit != null && Number.isFinite(supplied) && supplied >= 0;
    // `null` means "use the category default". Passing `undefined` avoids the
    // carbon utility treating Number(null) === 0 as a farmer-provided value.
    const carbonInput = {
      ...product,
      carbon_kg_per_unit: product.carbon_kg_per_unit == null ? undefined : product.carbon_kg_per_unit,
    };
    const perUnit = estimateCarbonFootprint(carbonInput, 1);
    const quantity = Math.max(0, Number(product.quantity) || 0);
    const stock = estimateCarbonFootprint(carbonInput, quantity);

    return {
      product_id: product.id,
      name: product.name,
      category: product.category || 'other',
      unit: product.unit,
      quantity,
      source: hasFarmerValue ? 'farmer' : 'category',
      carbon_kg_per_unit: perUnit.carbonKg,
      supermarket_carbon_kg_per_unit: perUnit.supermarketCarbonKg,
      stock_carbon_kg: stock.carbonKg,
      stock_supermarket_carbon_kg: stock.supermarketCarbonKg,
      savings_percent: perUnit.savingsPercent,
    };
  });

  const totals = listings.reduce(
    (acc, item) => ({
      listings: acc.listings + 1,
      carbon_kg_per_unit: parseFloat((acc.carbon_kg_per_unit + item.carbon_kg_per_unit).toFixed(2)),
      supermarket_carbon_kg_per_unit: parseFloat(
        (acc.supermarket_carbon_kg_per_unit + item.supermarket_carbon_kg_per_unit).toFixed(2)
      ),
      stock_carbon_kg: parseFloat((acc.stock_carbon_kg + item.stock_carbon_kg).toFixed(2)),
      stock_supermarket_carbon_kg: parseFloat(
        (acc.stock_supermarket_carbon_kg + item.stock_supermarket_carbon_kg).toFixed(2)
      ),
    }),
    {
      listings: 0,
      carbon_kg_per_unit: 0,
      supermarket_carbon_kg_per_unit: 0,
      stock_carbon_kg: 0,
      stock_supermarket_carbon_kg: 0,
    }
  );

  res.json({ success: true, data: { listings, totals } });
});

module.exports = router;
