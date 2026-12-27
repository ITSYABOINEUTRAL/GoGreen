'use strict';

/**
 * User account deletion request + review workflow (#437).
 *
 * Flow:
 *   1. POST   /api/account/deletion-requests        — start a request; returns the
 *      retention report (what is removed, what is retained, what blocks it).
 *   2. POST   /api/account/deletion-requests/:id/confirm — re-authenticate (password)
 *      and confirm; the request is queued for the asynchronous processor.
 *   3. GET    /api/account/deletion-requests/:id    — status for the user.
 *   4. DELETE /api/account/deletion-requests/:id    — cancel a pending request.
 *
 * Retention policy (documented in docs/account-deletion-retention.md):
 *   - Removed/anonymized: profile PII (name, email, bio, location, avatar),
 *     wallet metadata (stellar_public_key, stellar_secret_key, stellar_mnemonic),
 *     refresh tokens, push subscriptions, saved searches, favorites.
 *   - Retained: orders, payments, invoices, disputes and audit records, keyed to
 *     the anonymized user id for financial/legal record keeping.
 *   - Blocked while: the user has active (non-terminal) orders or unresolved
 *     disputes. The user is told exactly which records block deletion.
 */

const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const logger = require('../logger');

const ACTIVE_ORDER_STATUSES = ['pending', 'paid', 'processing', 'shipped', 'in_transit'];
const OPEN_DISPUTE_STATUSES = ['open', 'under_review', 'escalated'];

const REMOVED_RECORDS = [
  'profile (name, email, bio, location, avatar)',
  'wallet metadata (public key, encrypted secret, mnemonic)',
  'sessions and refresh tokens',
  'push subscriptions, favorites, saved searches',
];

const RETAINED_RECORDS = [
  'orders and payment records (anonymized, retained for financial/legal compliance)',
  'invoices and escrow/stream records',
  'disputes and audit log entries',
];

function placeholders(count) {
  return Array.from({ length: count }, (_, i) => `$${i + 1}`).join(', ');
}

/**
 * Build the retention report for a user: what is removed, what is retained and
 * which records currently block deletion.
 */
async function buildRetentionReport(userId) {
  const blockers = [];

  const orders = await db.query(
    `SELECT id, status FROM orders
      WHERE (buyer_id = $1 OR farmer_id = $1)
        AND status IN (${placeholders(ACTIVE_ORDER_STATUSES.length)})
      ORDER BY id`,
    [userId, ...ACTIVE_ORDER_STATUSES]
  );
  if (orders.rows.length > 0) {
    blockers.push({
      type: 'active_orders',
      message: 'You have active orders. They must complete or be cancelled before deletion.',
      records: orders.rows.map((r) => ({ id: r.id, status: r.status })),
    });
  }

  const disputes = await db.query(
    `SELECT id, status FROM disputes
      WHERE (opened_by = $1 OR against_user_id = $1)
        AND status IN (${placeholders(OPEN_DISPUTE_STATUSES.length)})
      ORDER BY id`,
    [userId, ...OPEN_DISPUTE_STATUSES]
  );
  if (disputes.rows.length > 0) {
    blockers.push({
      type: 'unresolved_disputes',
      message: 'You have unresolved disputes. They must be resolved before deletion.',
      records: disputes.rows.map((r) => ({ id: r.id, status: r.status })),
    });
  }

  return {
    removed: REMOVED_RECORDS,
    retained: RETAINED_RECORDS,
    blockers,
    canProceed: blockers.length === 0,
  };
}

async function recordEvent(requestId, userId, event, detail) {
  try {
    await db.query(
      `INSERT INTO account_deletion_events (request_id, user_id, event, detail)
       VALUES ($1, $2, $3, $4)`,
      [requestId, userId, event, detail ? JSON.stringify(detail) : null]
    );
  } catch (e) {
    logger.error('[account-deletion] Failed to record audit event', {
      requestId,
      event,
      error: e.message,
    });
  }
}

// POST /api/account/deletion-requests — start a deletion request
router.post('/deletion-requests', auth, async (req, res) => {
  const report = await buildRetentionReport(req.user.id);

  const { rows } = await db.query(
    `INSERT INTO account_deletion_requests (user_id, status, blockers)
     VALUES ($1, $2, $3)
     RETURNING id, status, created_at`,
    [req.user.id, report.canProceed ? 'pending_confirmation' : 'blocked', JSON.stringify(report.blockers)]
  );
  const request = rows[0];

  await recordEvent(request.id, req.user.id, report.canProceed ? 'requested' : 'blocked', {
    blockers: report.blockers,
  });

  res.status(201).json({
    success: true,
    request: {
      id: request.id,
      status: request.status,
      created_at: request.created_at,
    },
    retention: report,
  });
});

// GET /api/account/deletion-requests/:id — status of a request
router.get('/deletion-requests/:id', auth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, status, blockers, created_at, confirmed_at, processed_at, completed_at
       FROM account_deletion_requests
      WHERE id = $1 AND user_id = $2`,
    [req.params.id, req.user.id]
  );
  if (!rows[0]) return err(res, 404, 'Deletion request not found', 'not_found');

  const events = await db.query(
    `SELECT event, detail, created_at FROM account_deletion_events
      WHERE request_id = $1 ORDER BY id`,
    [req.params.id]
  );

  res.json({
    success: true,
    request: rows[0],
    events: events.rows,
  });
});

// POST /api/account/deletion-requests/:id/confirm — re-authenticate and confirm
router.post('/deletion-requests/:id/confirm', auth, async (req, res) => {
  const { password } = req.body || {};
  if (!password) {
    return err(res, 400, 'Password is required to confirm deletion', 'password_required');
  }

  const { rows } = await db.query(
    `SELECT id, status FROM account_deletion_requests WHERE id = $1 AND user_id = $2`,
    [req.params.id, req.user.id]
  );
  const request = rows[0];
  if (!request) return err(res, 404, 'Deletion request not found', 'not_found');
  if (request.status !== 'pending_confirmation') {
    return err(
      res,
      409,
      `Deletion request cannot be confirmed from status "${request.status}"`,
      'invalid_status'
    );
  }

  const userRows = await db.query('SELECT password FROM users WHERE id = $1', [req.user.id]);
  const user = userRows.rows[0];
  if (!user) return err(res, 404, 'User not found', 'not_found');

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) {
    await recordEvent(request.id, req.user.id, 'reauthentication_failed', null);
    return err(res, 401, 'Incorrect password', 'invalid_credentials');
  }

  // Re-check blockers at confirmation time — state may have changed.
  const report = await buildRetentionReport(req.user.id);
  if (!report.canProceed) {
    await db.query(
      `UPDATE account_deletion_requests SET status = $1, blockers = $2 WHERE id = $3`,
      ['blocked', JSON.stringify(report.blockers), request.id]
    );
    await recordEvent(request.id, req.user.id, 'blocked', { blockers: report.blockers });
    return res.status(409).json({
      success: false,
      code: 'deletion_blocked',
      message: 'Deletion is blocked by active records.',
      retention: report,
    });
  }

  await db.query(
    `UPDATE account_deletion_requests
        SET status = 'queued', confirmed_at = CURRENT_TIMESTAMP
      WHERE id = $1`,
    [request.id]
  );
  await recordEvent(request.id, req.user.id, 'confirmed', null);

  res.json({
    success: true,
    request: { id: request.id, status: 'queued' },
    retention: report,
  });
});

// DELETE /api/account/deletion-requests/:id — cancel a pending request
router.delete('/deletion-requests/:id', auth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT id, status FROM account_deletion_requests WHERE id = $1 AND user_id = $2`,
    [req.params.id, req.user.id]
  );
  const request = rows[0];
  if (!request) return err(res, 404, 'Deletion request not found', 'not_found');
  if (!['pending_confirmation', 'blocked'].includes(request.status)) {
    return err(res, 409, 'Deletion request can no longer be cancelled', 'invalid_status');
  }

  await db.query(`UPDATE account_deletion_requests SET status = 'cancelled' WHERE id = $1`, [
    request.id,
  ]);
  await recordEvent(request.id, req.user.id, 'cancelled', null);

  res.json({ success: true, request: { id: request.id, status: 'cancelled' } });
});

module.exports = router;
module.exports.buildRetentionReport = buildRetentionReport;
module.exports.REMOVED_RECORDS = REMOVED_RECORDS;
module.exports.RETAINED_RECORDS = RETAINED_RECORDS;
