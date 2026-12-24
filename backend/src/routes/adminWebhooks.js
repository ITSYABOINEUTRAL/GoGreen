const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');
const { deliverWebhook, MAX_RETRIES } = require('../services/webhookService');

// All /admin/webhook-deliveries routes require an authenticated admin.
router.use(auth, requireAdmin);

const SECRET_FIELD_RE = /(secret|token|password|mnemonic|private[_-]?key|authorization|api[_-]?key|signature)/i;

// Recursively strip secret-looking fields from any parsed payload.
function redactSecrets(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_FIELD_RE.test(k) ? '[REDACTED]' : redactSecrets(v, depth + 1);
  }
  return out;
}

// Remove credentials from a URL (userinfo, query values) before exposing it.
function sanitizeUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    u.username = '';
    u.password = '';
    for (const key of [...u.searchParams.keys()]) {
      u.searchParams.set(key, '[REDACTED]');
    }
    return u.toString();
  } catch {
    return String(rawUrl).replace(/\/\/[^/@]*@/, '//');
  }
}

// Produce a sanitized, human-readable outcome for a delivery attempt.
function sanitizeOutcome(row) {
  const body = row.response_body;
  if (body === null || body === undefined || body === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return String(body).slice(0, 200);
  }
  return redactSecrets(parsed);
}

function serializeDelivery(row) {
  return {
    id: row.id,
    order_id: row.order_id,
    event: row.event,
    endpoint: sanitizeUrl(row.url),
    status_code: row.status_code,
    success: Boolean(row.success),
    attempt: row.attempt,
    attempt_count: row.attempt_count !== undefined ? Number(row.attempt_count) : row.attempt,
    idempotency_key: row.idempotency_key || null,
    outcome: sanitizeOutcome(row),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// GET /api/admin/webhook-deliveries
// Filters: event, endpoint, status (success|failed), from, to, limit, offset
router.get('/', async (req, res) => {
  const { event, endpoint, status, from, to } = req.query;
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

  const where = [];
  const params = [];
  const add = (clause, value) => {
    params.push(value);
    where.push(clause.replace('?', `$${params.length}`));
  };

  if (event) add('event = ?', String(event));
  if (endpoint) add('url ILIKE ?', `%${String(endpoint)}%`);
  if (status === 'success') where.push('success = true');
  else if (status === 'failed') where.push('success = false');
  else if (status) return res.status(400).json({ error: 'status must be success or failed' });
  if (from) add('created_at >= ?', from);
  if (to) add('created_at <= ?', to);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);

  try {
    const { rows } = await db.query(
      `SELECT d.*,
              (SELECT COUNT(*) FROM webhook_deliveries x
                WHERE x.order_id = d.order_id AND x.event = d.event AND x.url = d.url) AS attempt_count
         FROM webhook_deliveries d
         ${whereSql}
         ORDER BY d.created_at DESC, d.id DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ deliveries: rows.map(serializeDelivery), limit, offset });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load webhook deliveries' });
  }
});

// POST /api/admin/webhook-deliveries/:id/retry
// Re-sends the original payload, preserving the original idempotency key.
router.post('/:id/retry', async (req, res) => {
  const { rows } = await db.query('SELECT * FROM webhook_deliveries WHERE id = $1', [req.params.id]);
  const delivery = rows[0];
  if (!delivery) return res.status(404).json({ error: 'Webhook delivery not found' });

  const farmer = (await db.query('SELECT webhook_url, webhook_secret FROM farmers WHERE id = $1', [
    delivery.farmer_id,
  ])).rows[0];

  const url = farmer?.webhook_url || delivery.url;
  const secret = farmer?.webhook_secret;
  if (!url || !secret) {
    return res.status(400).json({ error: 'Endpoint credentials are not configured for this delivery' });
  }

  const payload = delivery.payload || JSON.stringify({ event: delivery.event, order_id: delivery.order_id });
  const idempotencyKey = delivery.idempotency_key || `webhook-${delivery.order_id}-${delivery.event}`;

  const result = await deliverWebhook(url, secret, payload, (delivery.attempt || 1) + 1);

  try {
    await db.query(
      `INSERT INTO webhook_deliveries
         (order_id, event, url, status_code, success, response_body, attempt, idempotency_key, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        delivery.order_id,
        delivery.event,
        url,
        result.status,
        result.ok,
        result.body?.slice(0, 1000),
        Math.min((delivery.attempt || 1) + 1, MAX_RETRIES + 1),
        idempotencyKey,
        payload,
      ]
    );
  } catch (err) {
    return res.status(500).json({ error: 'Retry sent but could not be recorded' });
  }

  res.json({
    id: delivery.id,
    retried: true,
    success: result.ok,
    status_code: result.status,
    idempotency_key: idempotencyKey,
    outcome: sanitizeOutcome({ response_body: result.body }),
  });
});

module.exports = router;
module.exports.sanitizeUrl = sanitizeUrl;
module.exports.redactSecrets = redactSecrets;
module.exports.sanitizeOutcome = sanitizeOutcome;
