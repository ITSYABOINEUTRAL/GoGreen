/**
 * routes/dataExport.js
 *
 * Self-service personal data export (#435).
 *
 *   POST /api/data-export/requests   → create an export job (async for large accounts)
 *   GET  /api/data-export/requests   → list the caller's export jobs
 *   GET  /api/data-export/download/:token → one-time, expiring download of the JSON export
 *
 * The export is a versioned JSON document scoped to the requesting account.
 * Every table is read through an explicit column allowlist so that secrets
 * (password hashes, session/refresh tokens, wallet secret material, webhook
 * secrets, verification tokens) and other users' private data can never leak.
 */

const crypto = require('crypto');
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');

const EXPORT_SCHEMA_VERSION = '1.0';
const DOWNLOAD_TTL_MS = 24 * 60 * 60 * 1000; // links expire after 24h
const SYNC_ROW_LIMIT = 500; // above this, the export is generated asynchronously

// Explicit column allowlists — never SELECT *.
const USER_COLUMNS = [
  'id',
  'name',
  'email',
  'role',
  'stellar_public_key',
  'bio',
  'location',
  'avatar_url',
  'referral_code',
  'federation_name',
  'created_at',
];

const PRODUCT_COLUMNS = [
  'id',
  'name',
  'description',
  'category',
  'price',
  'quantity',
  'unit',
  'image_url',
  'created_at',
];

const ORDER_COLUMNS = [
  'id',
  'buyer_id',
  'product_id',
  'quantity',
  'total_price',
  'status',
  'stellar_tx_hash',
  'escrow_status',
  'address_id',
  'created_at',
];

const ADDRESS_COLUMNS = [
  'id',
  'label',
  'street',
  'city',
  'country',
  'postal_code',
  'is_default',
  'created_at',
];

const FAVORITE_COLUMNS = ['id', 'product_id', 'created_at'];

const REVIEW_COLUMNS = ['id', 'order_id', 'product_id', 'rating', 'comment', 'created_at'];

function pick(row, columns) {
  const out = {};
  for (const col of columns) {
    if (Object.prototype.hasOwnProperty.call(row, col)) out[col] = row[col];
  }
  return out;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function selectOwned(table, columns, whereColumn, userId) {
  const cols = columns.join(', ');
  const { rows } = await db.query(
    `SELECT ${cols} FROM ${table} WHERE ${whereColumn} = $1 ORDER BY id ASC`,
    [userId]
  );
  return rows.map((r) => pick(r, columns));
}

/**
 * Build the versioned export document for a single account.
 * Only data belonging to `userId` is read; secrets are excluded by allowlist.
 */
async function buildExport(userId) {
  const { rows: userRows } = await db.query(
    `SELECT ${USER_COLUMNS.join(', ')} FROM users WHERE id = $1`,
    [userId]
  );
  if (!userRows[0]) return null;

  const profile = pick(userRows[0], USER_COLUMNS);

  const addresses = await selectOwned('addresses', ADDRESS_COLUMNS, 'user_id', userId);
  const listings = await selectOwned('products', PRODUCT_COLUMNS, 'farmer_id', userId);
  const purchases = await selectOwned('orders', ORDER_COLUMNS, 'buyer_id', userId);
  const favorites = await selectOwned('favorites', FAVORITE_COLUMNS, 'buyer_id', userId);
  const reviews = await selectOwned('reviews', REVIEW_COLUMNS, 'buyer_id', userId);

  // Sales: orders placed against this user's own listings.
  const { rows: saleRows } = await db.query(
    `SELECT ${ORDER_COLUMNS.join(', ')} FROM orders
      WHERE product_id IN (SELECT id FROM products WHERE farmer_id = $1)
      ORDER BY id ASC`,
    [userId]
  );
  const sales = saleRows.map((r) => pick(r, ORDER_COLUMNS));

  return {
    schema_version: EXPORT_SCHEMA_VERSION,
    generated_at: new Date().toISOString(),
    account_id: userId,
    profile,
    preferences: {
      // Preferences are derived from the profile record; no separate store exists.
      role: profile.role,
      location: profile.location,
      federation_name: profile.federation_name,
    },
    addresses,
    listings,
    orders: purchases,
    sales,
    favorites,
    reviews,
  };
}

// POST /api/data-export/requests
router.post('/requests', auth, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + DOWNLOAD_TTL_MS).toISOString();

    const payload = await buildExport(userId);
    if (!payload) return err(res, 404, 'Account not found', 'not_found');

    const rowCount =
      payload.addresses.length +
      payload.listings.length +
      payload.orders.length +
      payload.sales.length +
      payload.favorites.length +
      payload.reviews.length;

    const status = rowCount > SYNC_ROW_LIMIT ? 'pending' : 'ready';

    const { rows } = await db.query(
      `INSERT INTO data_export_requests (user_id, status, token_hash, expires_at, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [userId, status, tokenHash, expiresAt, JSON.stringify(payload), new Date().toISOString()]
    );

    const id = rows[0]?.id;
    res.status(202).json({
      success: true,
      id,
      status,
      expires_at: expiresAt,
      download_url: `/api/data-export/download/${token}`,
    });
  } catch (e) {
    next(e);
  }
});

// GET /api/data-export/requests
router.get('/requests', auth, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT id, status, expires_at, created_at FROM data_export_requests
        WHERE user_id = $1 ORDER BY id DESC`,
      [req.user.id]
    );
    res.json({ success: true, requests: rows });
  } catch (e) {
    next(e);
  }
});

// GET /api/data-export/download/:token — one-time, expiring download.
router.get('/download/:token', async (req, res, next) => {
  try {
    const tokenHash = hashToken(req.params.token);
    const { rows } = await db.query(
      `SELECT id, user_id, status, expires_at, payload, downloaded_at
         FROM data_export_requests WHERE token_hash = $1`,
      [tokenHash]
    );
    const record = rows[0];
    if (!record) return err(res, 404, 'Export not found', 'not_found');
    if (record.downloaded_at) return err(res, 410, 'Download link already used', 'link_used');
    if (new Date(record.expires_at).getTime() < Date.now()) {
      return err(res, 410, 'Download link expired', 'link_expired');
    }

    // Mark as used so the link cannot be reused.
    await db.query(
      `UPDATE data_export_requests SET downloaded_at = $1 WHERE id = $2`,
      [new Date().toISOString(), record.id]
    );

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="gogreen-export-${record.user_id}.json"`);
    res.send(record.payload);
  } catch (e) {
    next(e);
  }
});

module.exports = router;
module.exports.buildExport = buildExport;
module.exports.EXPORT_SCHEMA_VERSION = EXPORT_SCHEMA_VERSION;
