const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const { sendDisputeOpenedEmail, sendDisputeResolvedEmail } = require('../utils/mailer');
const { burnRewardTokens, invokeEscrowContract } = require('../utils/stellar');
const { sendPushToUser } = require('../utils/pushNotifications');
const logger = require('../logger');
const { writeAuditLog } = require('../utils/auditLog');
const { decryptUserSecretKey } = require('../utils/crypto');

const DISPUTE_WINDOW_HOURS = parseInt(process.env.DISPUTE_WINDOW_HOURS || '72', 10);
const DISPUTE_RESPONSE_WINDOW_MS = 48 * 60 * 60 * 1000;
const DISPUTE_DEADLINE_TIMEZONE = 'UTC';

// POST /api/disputes — buyer files a dispute on a paid order
router.post('/', auth, validate.dispute, async (req, res, next) => {
  try {
    if (req.user.role !== 'buyer')
      return res.status(403).json({ error: 'Only buyers can file disputes' });

    const order_id = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(order_id) || order_id <= 0)
      return res.status(400).json({ error: 'order_id must be a positive integer' });

    const { reason } = req.body;
    if (typeof reason !== 'string' || !reason.trim())
      return res.status(400).json({ error: 'reason is required' });

    const { rows: orderRows } = await db.query(
      `SELECT o.*, p.farmer_id, u.stellar_public_key as farmer_wallet, u.email as farmer_email, u.name as farmer_name
       FROM orders o
       JOIN products p ON o.product_id = p.id
       JOIN users u ON p.farmer_id = u.id
       WHERE o.id = $1 AND o.buyer_id = $2`,
      [order_id, req.user.id]
    );
    const order = orderRows[0];

    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status !== 'paid')
      return res.status(400).json({ error: 'Disputes can only be filed on paid orders' });

    // Time window check — use created_at as the payment/order timestamp
    const paidAt = new Date(order.paid_at || order.created_at);
    const windowMs = DISPUTE_WINDOW_HOURS * 60 * 60 * 1000;
    if (Date.now() - paidAt.getTime() > windowMs)
      return res.status(400).json({ error: `Disputes must be filed within ${DISPUTE_WINDOW_HOURS} hours of delivery` });

    const { rows: existingRows } = await db.query(
      'SELECT id FROM disputes WHERE order_id = $1',
      [order_id]
    );
    if (existingRows[0])
      return res.status(409).json({ error: 'A dispute already exists for this order' });

    const responseDeadline = new Date(Date.now() + DISPUTE_RESPONSE_WINDOW_MS);
    const { rows: inserted } = await db.query(
      `INSERT INTO disputes
         (order_id, buyer_id, reason, status, response_deadline_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, response_deadline_at`,
      [order_id, req.user.id, reason.trim(), 'open', responseDeadline.toISOString()]
    );
    const disputeId = inserted[0].id;
    const deadlineAt = inserted[0].response_deadline_at
      ? new Date(inserted[0].response_deadline_at).toISOString()
      : responseDeadline.toISOString();

    // Call escrow contract to mark dispute on-chain (non-fatal)
    const { rows: buyerRows } = await db.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const buyer = buyerRows[0];
    if (buyer?.stellar_secret_key) {
      invokeEscrowContract({
        action: 'dispute',
        senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
        orderId: order_id,
        buyerPublicKey: buyer.stellar_public_key,
        farmerPublicKey: order.farmer_wallet,
        userId: req.user.id,
      }).catch((e) => logger.warn('[disputes] escrow open_dispute failed (non-fatal):', e.message));
    }

    // Notify buyer
    sendPushToUser(req.user.id, { title: 'Dispute Filed', body: `Your dispute for order #${order_id} has been submitted.` })
      .catch(() => {});
    sendDisputeOpenedEmail({ buyer, order, farmerName: order.farmer_name, farmerEmail: order.farmer_email })
      .catch(() => {});
    // Notify farmer
    sendPushToUser(order.farmer_id, { title: 'Dispute Opened', body: `A dispute has been filed against order #${order_id}.` })
      .catch(() => {});

    res.status(201).json({
      id: disputeId,
      disputeId,
      order_id,
      status: 'open',
      response_deadline_at: deadlineAt,
      deadline_timezone: DISPUTE_DEADLINE_TIMEZONE,
      time_remaining_seconds: Math.max(0, Math.floor((new Date(deadlineAt).getTime() - Date.now()) / 1000)),
      message: 'Dispute filed',
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/disputes/mine — buyer/farmer dispute view
router.get('/mine', auth, async (req, res, next) => {
  try {
    const where = req.user.role === 'admin'
      ? 'WHERE 1 = 1'
      : req.user.role === 'farmer'
        ? 'WHERE p.farmer_id = $1'
        : 'WHERE d.buyer_id = $1';
    const params = req.user.role === 'admin' ? [] : [req.user.id];
    const { rows } = await db.query(`
      SELECT d.*, u.name as buyer_name, u.email as buyer_email,
             o.total_price, o.quantity, p.name as product_name, p.farmer_id
      FROM disputes d
      JOIN users u ON d.buyer_id = u.id
      JOIN orders o ON d.order_id = o.id
      JOIN products p ON o.product_id = p.id
      ${where}
      ORDER BY d.created_at DESC
    `, params);

    res.json(rows.map((dispute) => {
      const deadline = dispute.response_deadline_at
        ? new Date(dispute.response_deadline_at).toISOString()
        : null;
      return {
        ...dispute,
        response_deadline_at: deadline,
        deadline_timezone: DISPUTE_DEADLINE_TIMEZONE,
        time_remaining_seconds: deadline
          ? Math.max(0, Math.floor((new Date(deadline).getTime() - Date.now()) / 1000))
          : null,
      };
    }));
  } catch (err) {
    next(err);
  }
});

// GET /api/disputes — admin lists all disputes
router.get('/', auth, async (req, res, next) => {
  try {
    if (req.user.role !== 'admin')
      return res.status(403).json({ error: 'Admins only' });

    const { rows } = await db.query(`
      SELECT d.*, u.name as buyer_name, u.email as buyer_email,
             o.total_price, o.quantity, p.name as product_name
      FROM disputes d
      JOIN users u ON d.buyer_id = u.id
      JOIN orders o ON d.order_id = o.id
      JOIN products p ON o.product_id = p.id
      ORDER BY d.created_at DESC
    `);

    res.json(rows.map((dispute) => {
      const deadline = dispute.response_deadline_at
        ? new Date(dispute.response_deadline_at).toISOString()
        : null;
      return {
        ...dispute,
        response_deadline_at: deadline,
        deadline_timezone: DISPUTE_DEADLINE_TIMEZONE,
        time_remaining_seconds: deadline
          ? Math.max(0, Math.floor((new Date(deadline).getTime() - Date.now()) / 1000))
          : null,
      };
    }));
  } catch (err) {
    next(err);
  }
});

// PATCH /api/disputes/:id/cancel — buyer or admin cancels an open dispute
router.patch('/:id/cancel', auth, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT d.*, p.farmer_id
       FROM disputes d
       JOIN orders o ON o.id = d.order_id
       JOIN products p ON p.id = o.product_id
       WHERE d.id = $1`,
      [req.params.id]
    );
    const dispute = rows[0];
    if (!dispute) return res.status(404).json({ error: 'Dispute not found' });

    const authorized = req.user.role === 'admin'
      || (req.user.role === 'buyer' && dispute.buyer_id === req.user.id);
    if (!authorized) return res.status(403).json({ error: 'Only the buyer or an admin can cancel this dispute' });
    if (dispute.status !== 'open') return res.status(400).json({ error: 'Only open disputes can be cancelled' });

    await db.query(
      `UPDATE disputes
       SET status = 'cancelled', closed_at = $1
       WHERE id = $2`,
      [new Date().toISOString(), dispute.id]
    );
    res.json({ id: dispute.id, status: 'cancelled', message: 'Dispute cancelled' });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/disputes/:id/resolve — admin/arbitrator resolves a dispute
router.patch('/:id/resolve', auth, async (req, res, next) => {
  try {
    if (req.user.role !== 'admin')
      return res.status(403).json({ error: 'Admins only' });

    const { rows: disputeRows } = await db.query(
      `SELECT d.*, p.farmer_id, o.total_price, o.product_id
       FROM disputes d
       JOIN orders o ON d.order_id = o.id
       JOIN products p ON o.product_id = p.id
       WHERE d.id = $1`,
      [req.params.id]
    );
    const dispute = disputeRows[0];
    if (!dispute) return res.status(404).json({ error: 'Dispute not found' });
    if (dispute.status === 'resolved')
      return res.status(400).json({ error: 'Dispute already resolved' });

    const { resolution, split_percent_buyer } = req.body;
    if (!['buyer', 'farmer', 'split'].includes(resolution))
      return res.status(400).json({ error: "resolution must be 'buyer', 'farmer', or 'split'" });
    if (resolution === 'split') {
      // Must be a real number: `"abc" < 0` and `NaN > 100` are both false, so the range
      // check alone would let garbage through to the contract call.
      if (
        typeof split_percent_buyer !== 'number' ||
        !Number.isFinite(split_percent_buyer) ||
        split_percent_buyer < 0 ||
        split_percent_buyer > 100
      )
        return res.status(400).json({ error: 'split_percent_buyer must be 0-100' });
    }
    // Buyer's share of the escrow in basis points (contract `resolve_dispute` arg):
    // 'buyer' = full refund, 'farmer' = full release, 'split' = the given percentage.
    const buyerBps =
      resolution === 'buyer' ? 10000 : resolution === 'farmer' ? 0 : Math.round(split_percent_buyer * 100);

    // Fetch parties
    const [{ rows: buyerRows }, { rows: farmerRows }] = await Promise.all([
      db.query('SELECT * FROM users WHERE id = $1', [dispute.buyer_id]),
      db.query('SELECT * FROM users WHERE id = $1', [dispute.farmer_id]),
    ]);
    const buyer = buyerRows[0];
    const farmer = farmerRows[0];

    // Invoke escrow resolve_dispute (non-fatal). One contract call covers all three
    // outcomes: the contract refunds the buyer's share and pays the farmer's share
    // through the platform-fee / cooperative-royalty deduction (#1299).
    const adminRows = await db.query('SELECT stellar_secret_key FROM users WHERE id = $1', [req.user.id]);
    const adminSecret = adminRows.rows[0]?.stellar_secret_key;
    if (adminSecret) {
      invokeEscrowContract({
        action: 'resolve_dispute',
        senderSecret: await decryptUserSecretKey(adminSecret),
        orderId: dispute.order_id,
        buyerPublicKey: buyer?.stellar_public_key,
        farmerPublicKey: farmer?.stellar_public_key,
        buyerBps,
        userId: req.user.id,
      }).catch((e) => logger.warn('[disputes] escrow resolve_dispute failed (non-fatal):', e.message));
    }

    await db.query(
      `UPDATE disputes
       SET status = 'resolved',
           resolution = $1,
           split_percent_buyer = $2,
           closed_at = $3
       WHERE id = $4`,
      [
        resolution,
        resolution === 'split' ? split_percent_buyer : null,
        new Date().toISOString(),
        dispute.id,
      ]
    );

    // Audit log — non-fatal
    await writeAuditLog({
      adminId: req.user.id,
      action: 'resolve_dispute',
      targetType: 'dispute',
      targetId: dispute.id,
      before: { status: 'open' },
      after: {
        status: 'resolved',
        resolution,
        split_percent_buyer: resolution === 'split' ? split_percent_buyer : null,
      },
    });

    const { rows: productRows } = await db.query('SELECT * FROM products WHERE id = $1', [dispute.product_id]);
    const product = productRows[0];
    const order = { id: dispute.order_id, total_price: dispute.total_price };

    // Notify both parties
    sendDisputeResolvedEmail({ dispute: { ...dispute, resolution }, order, product, buyer })
      .catch(() => {});
    sendPushToUser(dispute.buyer_id, { title: 'Dispute Resolved', body: `Your dispute for order #${dispute.order_id} was resolved: ${resolution}.` })
      .catch(() => {});
    sendPushToUser(dispute.farmer_id, { title: 'Dispute Resolved', body: `Dispute for order #${dispute.order_id} was resolved: ${resolution}.` })
      .catch(() => {});

    // Burn reward tokens (non-fatal)
    if (buyer?.stellar_public_key) {
      const burnAmount = Math.floor(Number(dispute.total_price));
      if (burnAmount > 0) {
        burnRewardTokens(buyer.stellar_public_key, burnAmount)
          .catch((e) => logger.warn('[Rewards] Burn failed on dispute resolve (non-fatal):', { error: e.message }));
      }
    }

    res.json({ id: dispute.id, status: 'resolved', resolution, message: 'Dispute resolved' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
