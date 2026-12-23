'use strict';

const db = require('../db/schema');
const logger = require('../logger');
const { sendPushToUser } = require('../utils/pushNotifications');
const { sendDisputeReminderEmail } = require('../utils/mailer');

// Reminder intervals are documented in docs/escrow-dispute-reminders.md.
const DISPUTE_REMINDER_INTERVALS = [
  { key: '24h', remainingMs: 24 * 60 * 60 * 1000, nextRemainingMs: 6 * 60 * 60 * 1000 },
  { key: '6h', remainingMs: 6 * 60 * 60 * 1000, nextRemainingMs: 60 * 60 * 1000 },
  { key: '1h', remainingMs: 60 * 60 * 1000, nextRemainingMs: 0 },
];

async function claimDelivery(disputeId, userId, intervalKey, channel) {
  if (db.isPostgres) {
    const existing = await db.query(
      `SELECT id, status FROM dispute_reminder_deliveries
       WHERE dispute_id = $1 AND user_id = $2 AND interval_key = $3 AND channel = $4`,
      [disputeId, userId, intervalKey, channel]
    );
    if (existing.rows[0]?.status === 'sent') return null;
    if (existing.rows[0]) return existing.rows[0].id;

    const { rows } = await db.query(
      `INSERT INTO dispute_reminder_deliveries
         (dispute_id, user_id, interval_key, channel)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (dispute_id, user_id, interval_key, channel) DO NOTHING
       RETURNING id`,
      [disputeId, userId, intervalKey, channel]
    );
    return rows[0]?.id || null;
  }

  const existing = await db.query(
    `SELECT id, status FROM dispute_reminder_deliveries
     WHERE dispute_id = ? AND user_id = ? AND interval_key = ? AND channel = ?`,
    [disputeId, userId, intervalKey, channel]
  );
  if (existing.rows[0]?.status === 'sent') return null;
  if (existing.rows[0]) return existing.rows[0].id;

  const { rows } = await db.query(
    `INSERT OR IGNORE INTO dispute_reminder_deliveries
       (dispute_id, user_id, interval_key, channel)
     VALUES (?, ?, ?, ?)
     RETURNING id`,
    [disputeId, userId, intervalKey, channel]
  );
  return rows[0]?.id || null;
}

async function markDelivery(deliveryId, status) {
  if (!deliveryId) return;
  if (db.isPostgres) {
    await db.query(
      `UPDATE dispute_reminder_deliveries
       SET status = $1,
           delivered_at = CASE WHEN $1 = 'sent' THEN NOW() ELSE delivered_at END,
           updated_at = NOW()
       WHERE id = $2`,
      [status, deliveryId]
    );
  } else {
    await db.query(
      `UPDATE dispute_reminder_deliveries
       SET status = ?,
           delivered_at = CASE WHEN ? = 'sent' THEN CURRENT_TIMESTAMP ELSE delivered_at END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [status, status, deliveryId]
    );
  }
}

async function processDisputeReminders() {
  const query = db.isPostgres
    ? `SELECT d.id, d.order_id, d.buyer_id, d.response_deadline_at,
              p.farmer_id, bu.email AS buyer_email, bu.name AS buyer_name,
              fu.email AS farmer_email, fu.name AS farmer_name
       FROM disputes d
       JOIN orders o ON o.id = d.order_id
       JOIN products p ON p.id = o.product_id
       JOIN users bu ON bu.id = d.buyer_id
       JOIN users fu ON fu.id = p.farmer_id
       WHERE d.status = 'open'
         AND d.response_deadline_at IS NOT NULL
         AND d.response_deadline_at > NOW()`
    : `SELECT d.id, d.order_id, d.buyer_id, d.response_deadline_at,
              p.farmer_id, bu.email AS buyer_email, bu.name AS buyer_name,
              fu.email AS farmer_email, fu.name AS farmer_name
       FROM disputes d
       JOIN orders o ON o.id = d.order_id
       JOIN products p ON p.id = o.product_id
       JOIN users bu ON bu.id = d.buyer_id
       JOIN users fu ON fu.id = p.farmer_id
       WHERE d.status = 'open'
         AND d.response_deadline_at IS NOT NULL
         AND d.response_deadline_at > datetime('now')`;

  const { rows } = await db.query(query);
  let sent = 0;

  for (const dispute of rows) {
    const deadline = new Date(dispute.response_deadline_at);
    if (Number.isNaN(deadline.getTime())) continue;

    const remainingMs = deadline.getTime() - Date.now();
    const interval = DISPUTE_REMINDER_INTERVALS.find(
      (item) => remainingMs <= item.remainingMs && remainingMs > item.nextRemainingMs
    );
    if (!interval) continue;

    const parties = [
      { userId: dispute.buyer_id, name: dispute.buyer_name, email: dispute.buyer_email },
      { userId: dispute.farmer_id, name: dispute.farmer_name, email: dispute.farmer_email },
    ];

    for (const party of parties) {
      const pushClaim = await claimDelivery(dispute.id, party.userId, interval.key, 'push');
      if (pushClaim) {
        try {
          await sendPushToUser(party.userId, {
            title: 'Dispute response deadline',
            body: `Order #${dispute.order_id}: respond within ${interval.key} (${deadline.toISOString()} UTC).`,
            url: `/admin?dispute=${dispute.id}`,
          });
          await markDelivery(pushClaim, 'sent');
          sent += 1;
        } catch (error) {
          await markDelivery(pushClaim, 'failed');
          logger.warn('[dispute-reminders] Push delivery failed', {
            disputeId: dispute.id,
            userId: party.userId,
            interval: interval.key,
            error: error.message,
          });
        }
      }

      if (party.email) {
        const emailClaim = await claimDelivery(dispute.id, party.userId, interval.key, 'email');
        if (emailClaim) {
          try {
            await sendDisputeReminderEmail({
              recipientEmail: party.email,
              recipientName: party.name,
              dispute,
              interval: interval.key,
              deadline,
            });
            await markDelivery(emailClaim, 'sent');
            sent += 1;
          } catch (error) {
            await markDelivery(emailClaim, 'failed');
            logger.warn('[dispute-reminders] Email delivery failed', {
              disputeId: dispute.id,
              userId: party.userId,
              interval: interval.key,
              error: error.message,
            });
          }
        }
      }
    }
  }

  return { processed: rows.length, sent };
}

module.exports = { DISPUTE_REMINDER_INTERVALS, processDisputeReminders, claimDelivery, markDelivery };
