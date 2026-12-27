/**
 * Cooperative settlement allocation routes (issue #419).
 *
 * Mounted under /api/cooperatives:
 *   GET  /:id/fee-rules
 *   POST /:id/fee-rules                         — propose a shared fee rule (admin)
 *   POST /:id/fee-rules/:ruleId/approve         — approve a fee rule (members)
 *   GET  /:id/settlements
 *   POST /:id/settlements                       — settle completed order lines (admin)
 *   GET  /:id/settlements/:settlementId         — per-farm summary + reconciliation
 *
 * Settlements snapshot the approved fee rule and immutable order-line seller and
 * price data, so later fee-rule changes apply only to future orders.
 */

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { allocateSettlement } = require('../utils/cooperativeSettlement');

function parseId(value) {
  const id = parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function getMembership(coopId, userId) {
  const { rows } = await db.query(
    `SELECT cm.is_admin FROM cooperative_members cm
     WHERE cm.cooperative_id = $1 AND cm.user_id = $2`,
    [coopId, userId]
  );
  return rows[0] || null;
}

async function loadCoop(coopId) {
  const { rows } = await db.query(
    `SELECT id, multisig_threshold FROM cooperatives WHERE id = $1`,
    [coopId]
  );
  return rows[0] || null;
}

async function loadLatestFeeRule(coopId) {
  const { rows } = await db.query(
    `SELECT id, fee_bps FROM cooperative_fee_rules
     WHERE cooperative_id = $1 AND status = 'approved'
       AND (effective_from IS NULL OR effective_from <= CURRENT_TIMESTAMP)
     ORDER BY effective_from DESC, id DESC
     LIMIT 1`,
    [coopId]
  );
  return rows[0] || null;
}

async function loadMemberIds(coopId) {
  const { rows } = await db.query(
    `SELECT user_id FROM cooperative_members WHERE cooperative_id = $1`,
    [coopId]
  );
  return rows.map((r) => Number(r.user_id));
}

function summarizeSettlement(settlement, allocationRows) {
  const result = allocateSettlement({
    orderLines: allocationRows.map((row) => ({
      orderId: row.order_id,
      farmId: row.farm_id,
      grossAmount: row.gross_amount,
    })),
    feeBps: Number(settlement.fee_bps) || 0,
    settledPaymentAmount: settlement.settled_payment_amount,
  });
  return {
    settlement: {
      id: settlement.id,
      cooperativeId: settlement.cooperative_id,
      checkoutGroupId: settlement.checkout_group_id ?? null,
      settledPaymentAmount: Number(settlement.settled_payment_amount),
      feeRuleId: settlement.fee_rule_id ?? null,
      feeBps: Number(settlement.fee_bps) || 0,
      status: settlement.status,
      createdAt: settlement.created_at,
    },
    allocations: result.allocations,
    farmSummary: result.farmSummary,
    totals: result.totals,
    reconciles: result.reconciles,
  };
}

// GET /api/cooperatives/:id/fee-rules
router.get('/:id/fee-rules', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');
  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows } = await db.query(
    `SELECT id, cooperative_id, fee_bps, status, proposed_by, threshold_required,
            effective_from, approved_at, created_at
     FROM cooperative_fee_rules
     WHERE cooperative_id = $1
     ORDER BY created_at DESC, id DESC`,
    [coopId]
  );
  res.json({
    success: true,
    data: rows.map((r) => ({
      id: r.id,
      cooperativeId: r.cooperative_id,
      feeBps: r.fee_bps,
      status: r.status,
      proposedBy: r.proposed_by,
      thresholdRequired: r.threshold_required,
      effectiveFrom: r.effective_from,
      approvedAt: r.approved_at,
      createdAt: r.created_at,
    })),
  });
});

// POST /api/cooperatives/:id/fee-rules
router.post('/:id/fee-rules', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');
  if (!membership.is_admin) {
    return err(res, 403, 'Only cooperative admins can propose fee rules', 'forbidden');
  }

  const feeBps = Number(req.body?.fee_bps);
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 2000) {
    return err(res, 400, 'fee_bps must be an integer between 0 and 2000', 'validation_error');
  }

  const coop = await loadCoop(coopId);
  if (!coop) return err(res, 404, 'Cooperative not found', 'not_found');
  const threshold = Math.max(1, Number(coop.multisig_threshold) || 1);

  const { rows } = await db.query(
    `INSERT INTO cooperative_fee_rules
       (cooperative_id, fee_bps, proposed_by, threshold_required)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [coopId, feeBps, req.user.id, threshold]
  );
  const rule = rows[0];
  res.status(201).json({
    success: true,
    data: {
      id: rule.id,
      cooperativeId: rule.cooperative_id,
      feeBps: rule.fee_bps,
      status: rule.status,
      thresholdRequired: rule.threshold_required,
      message: 'Fee rule requires cooperative approval and applies only to future orders',
    },
  });
});

// POST /api/cooperatives/:id/fee-rules/:ruleId/approve
router.post('/:id/fee-rules/:ruleId/approve', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const ruleId = parseId(req.params.ruleId);
  if (!coopId || !ruleId) {
    return err(res, 400, 'Invalid fee rule id', 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows } = await db.query(
    `SELECT * FROM cooperative_fee_rules WHERE id = $1 AND cooperative_id = $2`,
    [ruleId, coopId]
  );
  const rule = rows[0];
  if (!rule) return err(res, 404, 'Fee rule not found', 'not_found');
  if (rule.status !== 'pending') {
    return err(res, 409, `Fee rule is ${rule.status}`, 'invalid_state');
  }

  const insertResult = await db.query(
    `INSERT INTO cooperative_fee_rule_approvals (rule_id, approver_id)
     VALUES ($1, $2)
     ON CONFLICT (rule_id, approver_id) DO NOTHING
     RETURNING id`,
    [ruleId, req.user.id]
  );
  if ((insertResult.rowCount ?? insertResult.rows?.length ?? 0) === 0) {
    return err(res, 409, 'Already approved this fee rule', 'already_approved');
  }

  const { rows: countRows } = await db.query(
    `SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM cooperative_fee_rule_approvals WHERE rule_id = $1`,
    [ruleId]
  );
  const approvals = Number(countRows[0]?.cnt ?? 0);
  const required = Number(rule.threshold_required) || 1;
  let updated = rule;
  if (approvals >= required) {
    const { rows: updatedRows } = await db.query(
      `UPDATE cooperative_fee_rules
       SET status = 'approved', approved_at = CURRENT_TIMESTAMP,
           effective_from = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending'
       RETURNING *`,
      [ruleId]
    );
    if (updatedRows[0]) updated = updatedRows[0];
    else updated = { ...rule, status: 'approved' };
  }

  res.json({
    success: true,
    data: {
      id: updated.id,
      cooperativeId: updated.cooperative_id,
      feeBps: updated.fee_bps,
      status: updated.status,
      approvals,
      thresholdRequired: required,
      effectiveFrom: updated.effective_from ?? null,
      approvedAt: updated.approved_at ?? null,
    },
  });
});

// GET /api/cooperatives/:id/settlements
router.get('/:id/settlements', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');
  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows: settlements } = await db.query(
    `SELECT * FROM cooperative_settlements
     WHERE cooperative_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 50`,
    [coopId]
  );
  const { rows: allocations } = await db.query(
    `SELECT a.* FROM cooperative_settlement_allocations a
     JOIN cooperative_settlements s ON s.id = a.settlement_id
     WHERE s.cooperative_id = $1
     ORDER BY a.id ASC`,
    [coopId]
  );

  const bySettlement = new Map();
  for (const row of allocations) {
    const key = Number(row.settlement_id);
    if (!bySettlement.has(key)) bySettlement.set(key, []);
    bySettlement.get(key).push(row);
  }

  const data = settlements.map((settlement) => {
    const rows = bySettlement.get(Number(settlement.id)) || [];
    if (!rows.length) {
      return {
        settlement: {
          id: settlement.id,
          cooperativeId: settlement.cooperative_id,
          checkoutGroupId: settlement.checkout_group_id ?? null,
          settledPaymentAmount: Number(settlement.settled_payment_amount),
          feeRuleId: settlement.fee_rule_id ?? null,
          feeBps: Number(settlement.fee_bps) || 0,
          status: settlement.status,
          createdAt: settlement.created_at,
        },
        allocations: [],
        farmSummary: [],
        totals: {
          grossAmount: 0,
          fees: 0,
          netAmount: 0,
          settledPaymentAmount: Number(settlement.settled_payment_amount),
        },
        reconciles: Number(settlement.settled_payment_amount) === 0,
      };
    }
    return summarizeSettlement(settlement, rows);
  });

  res.json({ success: true, data });
});

// POST /api/cooperatives/:id/settlements
router.post('/:id/settlements', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');
  if (!membership.is_admin) {
    return err(res, 403, 'Only cooperative admins can record settlements', 'forbidden');
  }

  const orderIds = req.body?.order_ids;
  if (!Array.isArray(orderIds) || orderIds.length === 0) {
    return err(res, 400, 'order_ids array is required', 'validation_error');
  }
  const normalizedOrderIds = orderIds.map(Number);
  if (normalizedOrderIds.some((id) => !Number.isInteger(id) || id <= 0)) {
    return err(res, 400, 'order_ids must contain positive integers', 'validation_error');
  }

  const coop = await loadCoop(coopId);
  if (!coop) return err(res, 404, 'Cooperative not found', 'not_found');

  const placeholders = normalizedOrderIds.map((_, i) => `$${i + 2}`).join(',');
  const { rows: orderLines } = await db.query(
    `SELECT o.id, o.total_price, o.checkout_group_id, o.status, p.farmer_id
     FROM orders o
     JOIN products p ON p.id = o.product_id
     WHERE o.id IN (${placeholders})`,
    [coopId, ...normalizedOrderIds]
  );

  if (orderLines.length !== normalizedOrderIds.length) {
    return err(res, 404, 'One or more orders were not found', 'not_found');
  }
  if (orderLines.some((line) => !['delivered', 'completed', 'paid'].includes(line.status))) {
    return err(res, 409, 'All order lines must be completed before settlement', 'order_not_completed');
  }

  const memberIds = await loadMemberIds(coopId);
  const memberSet = new Set(memberIds.map(Number));
  if (orderLines.some((line) => !memberSet.has(Number(line.farmer_id)))) {
    return err(
      res,
      400,
      'Every order line must be supplied by a cooperative member farm',
      'farm_not_in_cooperative'
    );
  }

  const { rows: existing } = await db.query(
    `SELECT order_id FROM cooperative_settlement_allocations
     WHERE order_id IN (${placeholders})`,
    [coopId, ...normalizedOrderIds]
  );
  if (existing.length > 0) {
    return err(res, 409, 'One or more order lines are already settled', 'already_settled');
  }

  const feeRule = await loadLatestFeeRule(coopId);
  const feeBps = feeRule ? Number(feeRule.fee_bps) : 0;
  const lines = orderLines.map((line) => ({
    orderId: Number(line.id),
    farmId: Number(line.farmer_id),
    grossAmount: Number(line.total_price),
  }));

  let computed;
  try {
    computed = allocateSettlement({
      orderLines: lines,
      feeBps,
      settledPaymentAmount: req.body?.settled_payment_amount ?? undefined,
    });
  } catch (e) {
    return err(res, 400, e.message, 'validation_error');
  }
  if (!computed.reconciles) {
    return err(
      res,
      400,
      'Allocation totals do not reconcile with the settled payment amount',
      'reconciliation_failed'
    );
  }

  const checkoutGroupId =
    req.body?.checkout_group_id ?? orderLines.find((l) => l.checkout_group_id)?.checkout_group_id ?? null;
  const { rows: settlementRows } = await db.query(
    `INSERT INTO cooperative_settlements
       (cooperative_id, checkout_group_id, settled_payment_amount, fee_rule_id, fee_bps)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [coopId, checkoutGroupId, computed.totals.settledPaymentAmount, feeRule?.id ?? null, feeBps]
  );
  const settlement = settlementRows[0];

  for (const allocation of computed.allocations) {
    await db.query(
      `INSERT INTO cooperative_settlement_allocations
         (settlement_id, order_id, farm_id, gross_amount, fee_amount, net_amount)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        settlement.id,
        allocation.orderId,
        allocation.farmId,
        allocation.grossAmount,
        allocation.feeAmount,
        allocation.netAmount,
      ]
    );
  }

  res.status(201).json({
    success: true,
    data: {
      settlement: {
        id: settlement.id,
        cooperativeId: settlement.cooperative_id,
        checkoutGroupId: settlement.checkout_group_id,
        settledPaymentAmount: Number(settlement.settled_payment_amount),
        feeRuleId: settlement.fee_rule_id,
        feeBps: settlement.fee_bps,
        status: settlement.status,
        createdAt: settlement.created_at,
      },
      allocations: computed.allocations,
      farmSummary: computed.farmSummary,
      totals: computed.totals,
      reconciles: computed.reconciles,
    },
  });
});

// GET /api/cooperatives/:id/settlements/:settlementId
router.get('/:id/settlements/:settlementId', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const settlementId = parseId(req.params.settlementId);
  if (!coopId || !settlementId) {
    return err(res, 400, 'Invalid settlement id', 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows } = await db.query(
    `SELECT * FROM cooperative_settlements WHERE id = $1 AND cooperative_id = $2`,
    [settlementId, coopId]
  );
  const settlement = rows[0];
  if (!settlement) return err(res, 404, 'Settlement not found', 'not_found');

  const { rows: allocations } = await db.query(
    `SELECT * FROM cooperative_settlement_allocations
     WHERE settlement_id = $1
     ORDER BY id ASC`,
    [settlementId]
  );

  if (!allocations.length) {
    return res.json({
      success: true,
      data: summarizeSettlement(settlement, []),
    });
  }
  res.json({ success: true, data: summarizeSettlement(settlement, allocations) });
});

module.exports = router;
