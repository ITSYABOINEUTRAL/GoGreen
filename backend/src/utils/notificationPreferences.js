const db = require('../db/schema');

/**
 * Notification preference center (#430).
 *
 * Categories are grouped into:
 *   - critical: order-critical and security notices. These are always delivered
 *     and cannot be disabled by the user.
 *   - optional: marketing / informational notices. Users may opt out per channel.
 *
 * Channels: 'email' and 'in_app'.
 */

const CHANNELS = ['email', 'in_app'];

const CATEGORIES = {
  // Order-critical / security — always on, not user-configurable.
  order_updates: { critical: true, label: 'Order updates' },
  payment_updates: { critical: true, label: 'Payment and escrow updates' },
  security_alerts: { critical: true, label: 'Security alerts' },
  dispute_updates: { critical: true, label: 'Dispute updates' },

  // Optional notices — user-configurable per channel.
  price_alerts: { critical: false, label: 'Price alerts' },
  freshness_alerts: { critical: false, label: 'Freshness alerts' },
  product_updates: { critical: false, label: 'Product and listing updates' },
  marketing: { critical: false, label: 'Marketing and promotions' },
  announcements: { critical: false, label: 'Platform announcements' },
};

const CATEGORY_KEYS = Object.keys(CATEGORIES);
const OPTIONAL_CATEGORIES = CATEGORY_KEYS.filter((k) => !CATEGORIES[k].critical);

function isKnownCategory(category) {
  return Object.prototype.hasOwnProperty.call(CATEGORIES, category);
}

function isCriticalCategory(category) {
  return isKnownCategory(category) && CATEGORIES[category].critical === true;
}

function isValidChannel(channel) {
  return CHANNELS.includes(channel);
}

async function ensureNotificationPreferencesTable() {
  await db.query(
    `CREATE TABLE IF NOT EXISTS notification_preferences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      channel TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, category, channel)
    )`
  );
}

/**
 * Build the full preference matrix for a user: every supported category x channel,
 * with defaults applied (critical always enabled, optional enabled by default).
 */
async function getPreferences(userId) {
  await ensureNotificationPreferencesTable();
  const query = db.isPostgres
    ? 'SELECT category, channel, enabled FROM notification_preferences WHERE user_id = $1'
    : 'SELECT category, channel, enabled FROM notification_preferences WHERE user_id = ?';
  const { rows } = await db.query(query, [userId]);

  const stored = new Map();
  for (const row of rows) {
    stored.set(`${row.category}:${row.channel}`, Boolean(Number(row.enabled)));
  }

  const preferences = {};
  for (const category of CATEGORY_KEYS) {
    preferences[category] = {};
    for (const channel of CHANNELS) {
      if (CATEGORIES[category].critical) {
        preferences[category][channel] = true;
      } else {
        const key = `${category}:${channel}`;
        preferences[category][channel] = stored.has(key) ? stored.get(key) : true;
      }
    }
  }

  return {
    preferences,
    categories: CATEGORY_KEYS.map((key) => ({
      key,
      label: CATEGORIES[key].label,
      critical: CATEGORIES[key].critical,
      channels: CHANNELS,
    })),
    channels: CHANNELS,
  };
}

/**
 * Persist a partial preference update. Critical categories are ignored (always on).
 * Returns the resulting full preference matrix.
 */
async function updatePreferences(userId, updates) {
  await ensureNotificationPreferencesTable();

  const entries = [];
  for (const [category, channels] of Object.entries(updates || {})) {
    if (!isKnownCategory(category) || isCriticalCategory(category)) continue;
    if (!channels || typeof channels !== 'object') continue;
    for (const [channel, enabled] of Object.entries(channels)) {
      if (!isValidChannel(channel)) continue;
      entries.push({ category, channel, enabled: Boolean(enabled) });
    }
  }

  for (const { category, channel, enabled } of entries) {
    if (db.isPostgres) {
      await db.query(
        `INSERT INTO notification_preferences (user_id, category, channel, enabled, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (user_id, category, channel)
         DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
        [userId, category, channel, enabled ? 1 : 0]
      );
    } else {
      await db.query(
        `INSERT INTO notification_preferences (user_id, category, channel, enabled, updated_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id, category, channel)
         DO UPDATE SET enabled = excluded.enabled, updated_at = CURRENT_TIMESTAMP`,
        [userId, category, channel, enabled ? 1 : 0]
      );
    }
  }

  return getPreferences(userId);
}

/**
 * Whether a notification of `category` may be delivered to `userId` on `channel`.
 * Unknown categories and critical categories are always allowed.
 */
async function isEnabled(userId, category, channel) {
  if (!isKnownCategory(category) || isCriticalCategory(category)) return true;
  if (!isValidChannel(channel)) return true;

  await ensureNotificationPreferencesTable();
  const query = db.isPostgres
    ? 'SELECT enabled FROM notification_preferences WHERE user_id = $1 AND category = $2 AND channel = $3'
    : 'SELECT enabled FROM notification_preferences WHERE user_id = ? AND category = ? AND channel = ?';
  const { rows } = await db.query(query, [userId, category, channel]);
  if (!rows[0]) return true;
  return Boolean(Number(rows[0].enabled));
}

module.exports = {
  CHANNELS,
  CATEGORIES,
  CATEGORY_KEYS,
  OPTIONAL_CATEGORIES,
  isKnownCategory,
  isCriticalCategory,
  isValidChannel,
  ensureNotificationPreferencesTable,
  getPreferences,
  updatePreferences,
  isEnabled,
};
