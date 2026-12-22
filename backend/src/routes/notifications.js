const router = require('express').Router();
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');
const { err } = require('../middleware/error');
const db = require('../db/schema');
const push = require('../utils/pushNotifications');

function parseBool(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  return ['1', 'true', 't', 'yes', 'y', 'on'].includes(String(value).trim().toLowerCase());
}

function hasPreference(body) {
  return ['farmer_listing_notifications', 'farmerListingNotifications', 'listing_notifications']
    .some((key) => Object.prototype.hasOwnProperty.call(body || {}, key));
}

function requestedPreference(body) {
  const keys = ['farmer_listing_notifications', 'farmerListingNotifications', 'listing_notifications'];
  const source = body || {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) return parseBool(source[key], true);
  }
  return true;
}

function dbBool(value) {
  return db.isPostgres ? value : Number(value);
}

function parsePayload(payload) {
  if (!payload) return null;
  try {
    return JSON.parse(payload);
  } catch (_e) {
    return null;
  }
}

router.get('/vapid-public-key', (_req, res) => {
  if (!push.isConfigured()) {
    return err(res, 503, 'Web Push is not configured', 'push_not_configured');
  }
  res.json({ success: true, data: { publicKey: push.VAPID_PUBLIC_KEY } });
});

// GET /api/notifications — in-app notifications (including followed-farmer listings)
router.get('/', auth, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const { rows: countRows } = await db.query(
    'SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1',
    [req.user.id]
  );
  const total = parseInt(countRows[0]?.count || 0, 10);

  const { rows } = await db.query(
    `SELECT id, type, title, body, payload, read_at, created_at
     FROM notifications WHERE user_id = $1
     ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [req.user.id, limit, offset]
  );

  res.json({
    success: true,
    data: rows.map((row) => ({ ...row, payload: parsePayload(row.payload) })),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  });
});

// GET /api/notifications/preferences
router.get('/preferences', auth, async (req, res) => {
  const { rows } = await db.query(
    'SELECT farmer_listing_notifications FROM notification_preferences WHERE user_id = $1',
    [req.user.id]
  );
  const farmerListingNotifications = rows[0]
    ? parseBool(rows[0].farmer_listing_notifications, true)
    : true;

  res.json({
    success: true,
    data: {
      farmer_listing_notifications: farmerListingNotifications,
      farmerListingNotifications,
    },
  });
});

// PATCH /api/notifications/preferences
router.patch('/preferences', auth, async (req, res) => {
  if (!hasPreference(req.body))
    return err(res, 400, 'farmer_listing_notifications is required', 'validation_error');
  const value = requestedPreference(req.body);

  await db.query(
    `INSERT INTO notification_preferences (user_id, farmer_listing_notifications)
     VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET
       farmer_listing_notifications = EXCLUDED.farmer_listing_notifications,
       updated_at = CURRENT_TIMESTAMP`,
    [req.user.id, dbBool(value)]
  );

  res.json({
    success: true,
    data: {
      farmer_listing_notifications: value,
      farmerListingNotifications: value,
    },
  });
});

router.get('/unread-count', auth, async (req, res) => {
  const { rows } = await db.query(
    'SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL',
    [req.user.id]
  );
  res.json({ success: true, count: parseInt(rows[0]?.count || 0, 10) });
});

router.patch('/read-all', auth, async (req, res) => {
  const { rowCount } = await db.query(
    'UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND read_at IS NULL',
    [req.user.id]
  );
  res.json({ success: true, updated: rowCount || 0 });
});

router.patch('/:id/read', auth, async (req, res) => {
  const { rowCount } = await db.query(
    'UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2',
    [req.params.id, req.user.id]
  );
  if (!rowCount) return err(res, 404, 'Notification not found', 'not_found');
  res.json({ success: true, message: 'Notification marked as read' });
});

router.get('/history', auth, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;

  try {
    const { rows: countRows } = await db.query(
      'SELECT COUNT(*) as count FROM push_notification_history WHERE user_id = $1',
      [req.user.id]
    );
    const total = parseInt(countRows[0]?.count || 0, 10);
    const { rows: data } = await db.query(
      `SELECT id, title, body, status, error, created_at
       FROM push_notification_history
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, limit, offset]
    );

    res.json({
      success: true,
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message, code: 'notification_history_error' });
  }
});

router.post('/subscribe', auth, async (req, res) => {
  const { subscription } = req.body || {};
  if (
    !subscription ||
    !subscription.endpoint ||
    !subscription.keys?.p256dh ||
    !subscription.keys?.auth
  ) {
    return err(res, 400, 'Invalid push subscription payload', 'validation_error');
  }

  try {
    await push.savePushSubscription(req.user.id, subscription);
    res.status(201).json({ success: true, message: 'Push subscription saved' });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message, code: 'push_subscribe_failed' });
  }
});

router.delete('/subscribe', auth, async (req, res) => {
  try {
    await push.deletePushSubscription(req.user.id);
    res.json({ success: true, message: 'Push subscription removed' });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message, code: 'push_unsubscribe_failed' });
  }
});

// POST /api/admin/rotate-vapid-keys — admin: regenerate VAPID keys
// All existing push subscriptions become stale after rotation; subscribers must re-subscribe.
router.post('/admin/rotate-vapid-keys', auth, requireAdmin, async (req, res) => {
  try {
    const { publicKey } = await push.rotateVapidKeys();
    res.json({ success: true, message: 'VAPID keys rotated. All existing push subscriptions are now invalid.', publicKey });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message, code: 'vapid_rotation_failed' });
  }
});

module.exports = router;
