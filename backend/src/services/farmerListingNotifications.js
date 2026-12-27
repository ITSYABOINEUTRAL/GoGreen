const db = require('../db/schema');
const logger = require('../logger');
const { sendPushToUser } = require('../utils/pushNotifications');

function isEnabled(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  return ['1', 'true', 't', 'yes', 'y', 'on'].includes(String(value).toLowerCase());
}

async function notifyFollowersAboutListing(product) {
  if (!product || !product.id || !product.farmer_id) return { notified: 0 };

  let recipients = [];

  try {
    const { rows: follows } = await db.query(
      `SELECT ff.follower_id, ff.notify_listings, np.farmer_listing_notifications
       FROM farmer_follows ff
       LEFT JOIN notification_preferences np ON np.user_id = ff.follower_id
       WHERE ff.farmer_id = $1`,
      [product.farmer_id]
    );

    for (const follow of follows) {
      if (!isEnabled(follow.notify_listings)) continue;
      if (!isEnabled(follow.farmer_listing_notifications, true)) continue;

      const title = 'New from a farm you follow';
      const body = `${product.name || 'A new listing'} is now available.`;
      const payload = {
        type: 'farmer_listing',
        productId: Number(product.id),
        farmerId: Number(product.farmer_id),
        url: `/product/${product.id}`,
      };
      const dedupeKey = `farmer_listing:${product.id}:${follow.follower_id}`;

      const { rows: inserted } = await db.query(
        `INSERT INTO notifications (user_id, type, title, body, payload, dedupe_key)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [
          follow.follower_id,
          payload.type,
          title,
          body,
          JSON.stringify(payload),
          dedupeKey,
        ]
      );

      if (inserted && inserted[0]) recipients.push(Number(follow.follower_id));
    }
  } catch (e) {
    logger.error('[farmer-follows] Could not record new-listing notifications', {
      error: e.message,
      productId: product.id,
    });
    return { notified: 0 };
  }

  if (recipients.length > 0) {
    Promise.allSettled(
      recipients.map((userId) =>
        sendPushToUser(userId, {
          title: 'New from a farm you follow',
          body: `${product.name || 'A new listing'} is now available.`,
          url: `/product/${product.id}`,
        })
      )
    ).then((results) => {
      const failures = results.filter((result) => result.status === 'rejected');
      if (failures.length > 0) {
        logger.error('[farmer-follows] Some new-listing push notifications failed', {
          failed: failures.length,
          productId: product.id,
        });
      }
    });
  }

  return { notified: recipients.length };
}

module.exports = { notifyFollowersAboutListing, isEnabled };
