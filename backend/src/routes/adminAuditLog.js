'use strict';

/**
 * GET /api/admin/audit-log
 *
 * Returns a paginated, filterable view of the admin_audit_log table.
 * Admin-only endpoint.
 *
 * Query parameters:
 *   admin_id    — filter by acting admin user ID
 *   target_type — filter by entity type (e.g. 'user', 'dispute', 'contract')
 *   target_id   — filter by target entity ID
 *   from        — ISO 8601 start date (inclusive)
 *   to          — ISO 8601 end date (inclusive)
 *   page        — page number (default 1)
 *   limit       — results per page (default 50, max 200)
 *
 * #1028
 */

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');

// Keys whose values are never exposed in audit-log views or exports (#431).
const SENSITIVE_KEY_RE = /(password|passwd|secret|token|mnemonic|private[_-]?key|api[_-]?key|authorization|cookie|session|credential|signature)/i;

function redactValue(value) {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactValue(v);
    }
    return out;
  }
  return value;
}

function parseJsonSafe(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'string') return redactValue(raw);
  try {
    return redactValue(JSON.parse(raw));
  } catch {
    return null;
  }
}

function buildFilters(query) {
  const conditions = [];
  const params = [];

  if (query.admin_id) {
    params.push(parseInt(query.admin_id, 10));
    conditions.push(`a.admin_id = $${params.length}`);
  }

  if (query.action) {
    params.push(String(query.action));
    conditions.push(`a.action = $${params.length}`);
  }

  if (query.target_type) {
    params.push(query.target_type);
    conditions.push(`a.target_type = $${params.length}`);
  }

  if (query.target_id) {
    params.push(String(query.target_id));
    conditions.push(`a.target_id = $${params.length}`);
  }

  if (query.from) {
    params.push(query.from);
    conditions.push(`a.created_at >= $${params.length}`);
  }

  if (query.to) {
    params.push(query.to);
    conditions.push(`a.created_at <= $${params.length}`);
  }

  return { conditions, params, where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '' };
}

function mapEntry(row) {
  return {
    id: row.id,
    admin_id: row.admin_id,
    admin_name: row.admin_name,
    admin_email: row.admin_email,
    action: row.action,
    target_type: row.target_type,
    target_id: row.target_id,
    before: parseJsonSafe(row.before_val),
    after: parseJsonSafe(row.after_val),
    created_at: row.created_at,
  };
}

function csvCell(value) {
  const str = value == null ? '' : String(value);
  return `"${str.replace(/"/g, '""')}"`;
}

router.get('/', auth, requireAdmin, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;

  const { params, where } = buildFilters(req.query);

  try {
    const [dataResult, countResult] = await Promise.all([
      db.query(
        `SELECT a.id, a.admin_id, a.action, a.target_type, a.target_id,
                a.before_val, a.after_val, a.created_at,
                u.name AS admin_name, u.email AS admin_email
         FROM admin_audit_log a
         JOIN users u ON a.admin_id = u.id
         ${where}
         ORDER BY a.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      ),
      db.query(
        `SELECT COUNT(*) AS total FROM admin_audit_log a ${where}`,
        params,
      ),
    ]);

    const total = parseInt(countResult.rows[0]?.total ?? 0, 10);
    const pages = Math.max(1, Math.ceil(total / limit));

    const entries = dataResult.rows.map(mapEntry);

    return res.json({
      success: true,
      entries,
      pagination: { page, pages, total, limit },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message, code: 'db_error' });
  }
});

/**
 * GET /api/admin/audit-log/export
 *
 * Exports the filtered audit log as CSV. Sensitive payload fields are redacted.
 * Admin-only endpoint. Accepts the same filters as GET /api/admin/audit-log.
 *
 * #431
 */
router.get('/export', auth, requireAdmin, async (req, res) => {
  const { params, where } = buildFilters(req.query);

  try {
    const result = await db.query(
      `SELECT a.id, a.admin_id, a.action, a.target_type, a.target_id,
              a.before_val, a.after_val, a.created_at,
              u.name AS admin_name, u.email AS admin_email
       FROM admin_audit_log a
       JOIN users u ON a.admin_id = u.id
       ${where}
       ORDER BY a.created_at DESC`,
      params,
    );

    const header = ['id', 'admin_id', 'admin_name', 'admin_email', 'action', 'target_type', 'target_id', 'before', 'after', 'created_at'];
    const lines = [header.map(csvCell).join(',')];

    for (const row of result.rows) {
      const entry = mapEntry(row);
      lines.push([
        entry.id,
        entry.admin_id,
        entry.admin_name,
        entry.admin_email,
        entry.action,
        entry.target_type,
        entry.target_id,
        entry.before != null ? JSON.stringify(entry.before) : '',
        entry.after != null ? JSON.stringify(entry.after) : '',
        entry.created_at,
      ].map(csvCell).join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="admin-audit-log.csv"');
    return res.send(lines.join('\n'));
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message, code: 'db_error' });
  }
});

module.exports = router;
