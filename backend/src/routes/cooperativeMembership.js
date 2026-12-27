/**
 * Governed cooperative membership change routes (issue #418).
 *
 * Mounted under /api/cooperatives:
 *   POST /:id/membership-changes
 *   GET  /:id/membership-changes
 *   GET  /:id/membership-changes/:changeId
 *   POST /:id/membership-changes/:changeId/approve
 *   POST /:id/membership-changes/:changeId/execute
 *
 * A change is proposed with a before/after signer and quorum preview, requires
 * the configured governance threshold of distinct approvals, and applies the
 * membership update and final signer state with an effective ledger reference.
 */

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const {
  CHANGE_ACTIONS,
  buildMembershipChangePreview,
} = require('../utils/cooperativeMembership');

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

async function loadMembers(coopId) {
  const { rows } = await db.query(
    `SELECT cm.user_id, cm.is_admin, u.stellar_public_key
     FROM cooperative_members cm
     JOIN users u ON u.id = cm.user_id
     WHERE cm.cooperative_id = $1
     ORDER BY cm.user_id ASC`,
    [coopId]
  );
  return rows;
}

async function getThreshold(coopId) {
  const { rows } = await db.query(
    `SELECT id, multisig_threshold FROM cooperatives WHERE id = $1`,
    [coopId]
  );
  if (!rows[0]) return null;
  return Math.max(1, Number(rows[0].multisig_threshold) || 1);
}

async function loadApprovalCount(changeId) {
  const { rows } = await db.query(
    `SELECT CAST(COUNT(*) AS INTEGER) AS cnt
     FROM cooperative_membership_change_approvals
     WHERE change_id = $1`,
    [changeId]
  );
  return Number(rows[0]?.cnt ?? 0);
}

function serializeChange(change, preview, approvalCount = 0) {
  return {
    id: change.id,
    cooperativeId: change.cooperative_id ?? change.cooperativeId,
    targetUserId: change.target_user_id ?? change.targetUserId,
    action: change.action,
    proposedBy: change.proposed_by ?? change.proposedBy,
    status: change.status,
    thresholdRequired: change.threshold_required ?? change.thresholdRequired,
    approvals: approvalCount,
    effectiveLedger: change.effective_ledger ?? change.effectiveLedger ?? null,
    effectiveLedgerReference: change.effective_ledger ?? change.effectiveLedger ?? null,
    decidedAt: change.decided_at ?? change.decidedAt ?? null,
    executedAt: change.executed_at ?? change.executedAt ?? null,
    createdAt: change.created_at ?? change.createdAt ?? null,
    preview,
  };
}

// POST /api/cooperatives/:id/membership-changes
router.post('/:id/membership-changes', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');
  if (!membership.is_admin) {
    return err(res, 403, 'Only cooperative admins can propose membership changes', 'forbidden');
  }

  const { target_user_id, action } = req.body || {};
  const targetUserId = Number(target_user_id);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    return err(res, 400, 'target_user_id is required', 'validation_error');
  }
  if (!CHANGE_ACTIONS.includes(action)) {
    return err(res, 400, "action must be 'add' or 'remove'", 'validation_error');
  }

  const threshold = await getThreshold(coopId);
  if (threshold == null) return err(res, 404, 'Cooperative not found', 'not_found');

  const members = await loadMembers(coopId);
  const preview = buildMembershipChangePreview({
    change: { action, target_user_id: targetUserId },
    members,
    threshold,
  });

  if (!preview.allowed) {
    const status = preview.blockReason === 'quorum_unreachable' ? 409 : 400;
    return err(
      res,
      status,
      preview.blockReason === 'quorum_unreachable'
        ? 'This change would leave the cooperative unable to reach its threshold'
        : `Membership change is not allowed: ${preview.blockReason}`,
      preview.blockReason
    );
  }

  const { rows } = await db.query(
    `INSERT INTO cooperative_membership_changes
       (cooperative_id, target_user_id, action, proposed_by, threshold_required)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [coopId, targetUserId, action, req.user.id, threshold]
  );

  res.status(201).json({
    success: true,
    data: serializeChange(rows[0], preview, 0),
  });
});

// GET /api/cooperatives/:id/membership-changes
router.get('/:id/membership-changes', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const threshold = await getThreshold(coopId);
  if (threshold == null) return err(res, 404, 'Cooperative not found', 'not_found');

  const members = await loadMembers(coopId);
  const { rows: changes } = await db.query(
    `SELECT * FROM cooperative_membership_changes
     WHERE cooperative_id = $1
     ORDER BY created_at DESC, id DESC`,
    [coopId]
  );
  const { rows: approvals } = await db.query(
    `SELECT a.change_id, a.approver_id
     FROM cooperative_membership_change_approvals a
     JOIN cooperative_membership_changes c ON c.id = a.change_id
     WHERE c.cooperative_id = $1`,
    [coopId]
  );

  const counts = new Map();
  for (const row of approvals) {
    const key = Number(row.change_id);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const data = changes.map((change) => {
    const preview = buildMembershipChangePreview({
      change,
      members,
      threshold: Number(change.threshold_required) || threshold,
    });
    return serializeChange(change, preview, counts.get(Number(change.id)) || 0);
  });

  res.json({ success: true, data });
});

// GET /api/cooperatives/:id/membership-changes/:changeId
router.get('/:id/membership-changes/:changeId', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const changeId = parseId(req.params.changeId);
  if (!coopId || !changeId) {
    return err(res, 400, 'Invalid membership change id', 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows } = await db.query(
    `SELECT * FROM cooperative_membership_changes WHERE id = $1 AND cooperative_id = $2`,
    [changeId, coopId]
  );
  const change = rows[0];
  if (!change) return err(res, 404, 'Membership change not found', 'not_found');

  const threshold = await getThreshold(coopId);
  if (threshold == null) return err(res, 404, 'Cooperative not found', 'not_found');
  const members = await loadMembers(coopId);
  const approvals = await loadApprovalCount(changeId);
  const preview = buildMembershipChangePreview({
    change,
    members,
    threshold: Number(change.threshold_required) || threshold,
  });

  res.json({ success: true, data: serializeChange(change, preview, approvals) });
});

// POST /api/cooperatives/:id/membership-changes/:changeId/approve
router.post('/:id/membership-changes/:changeId/approve', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const changeId = parseId(req.params.changeId);
  if (!coopId || !changeId) {
    return err(res, 400, 'Invalid membership change id', 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows } = await db.query(
    `SELECT * FROM cooperative_membership_changes WHERE id = $1 AND cooperative_id = $2`,
    [changeId, coopId]
  );
  const change = rows[0];
  if (!change) return err(res, 404, 'Membership change not found', 'not_found');
  if (change.status !== 'pending') {
    return err(res, 409, `Membership change is ${change.status}`, 'invalid_state');
  }

  const insertResult = await db.query(
    `INSERT INTO cooperative_membership_change_approvals (change_id, approver_id)
     VALUES ($1, $2)
     ON CONFLICT (change_id, approver_id) DO NOTHING
     RETURNING id`,
    [changeId, req.user.id]
  );
  if ((insertResult.rowCount ?? insertResult.rows?.length ?? 0) === 0) {
    return err(res, 409, 'Already approved this change', 'already_approved');
  }

  const approvalCount = await loadApprovalCount(changeId);
  const required = Number(change.threshold_required) || 1;
  let updated = change;
  if (approvalCount >= required) {
    const { rows: updatedRows } = await db.query(
      `UPDATE cooperative_membership_changes
       SET status = 'approved', decided_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending'
       RETURNING *`,
      [changeId]
    );
    if (updatedRows[0]) updated = updatedRows[0];
    else updated = { ...change, status: 'approved' };
  }

  const threshold = await getThreshold(coopId);
  const members = await loadMembers(coopId);
  const preview = buildMembershipChangePreview({
    change: updated,
    members,
    threshold: Number(updated.threshold_required) || threshold || 1,
  });

  res.json({
    success: true,
    data: serializeChange(updated, preview, approvalCount),
  });
});

// POST /api/cooperatives/:id/membership-changes/:changeId/execute
router.post('/:id/membership-changes/:changeId/execute', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const changeId = parseId(req.params.changeId);
  if (!coopId || !changeId) {
    return err(res, 400, 'Invalid membership change id', 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');
  if (!membership.is_admin) {
    return err(res, 403, 'Only cooperative admins can execute membership changes', 'forbidden');
  }

  const ledgerReference = req.body?.ledger_reference ?? req.body?.effective_ledger ?? null;
  if (!ledgerReference || typeof ledgerReference !== 'string' || !ledgerReference.trim()) {
    return err(res, 400, 'ledger_reference is required', 'validation_error');
  }

  const { rows } = await db.query(
    `SELECT * FROM cooperative_membership_changes WHERE id = $1 AND cooperative_id = $2`,
    [changeId, coopId]
  );
  const change = rows[0];
  if (!change) return err(res, 404, 'Membership change not found', 'not_found');
  if (change.status !== 'approved') {
    return err(res, 409, `Membership change must be approved before execution (current: ${change.status})`, 'invalid_state');
  }

  const threshold = await getThreshold(coopId);
  const members = await loadMembers(coopId);
  const preview = buildMembershipChangePreview({
    change,
    members,
    threshold: Number(change.threshold_required) || threshold || 1,
  });

  if (!preview.allowed && preview.blockReason === 'quorum_unreachable') {
    return err(
      res,
      409,
      'Removing this member would leave the cooperative unable to reach its threshold',
      'quorum_unreachable'
    );
  }
  if (!preview.allowed) {
    return err(res, 409, `Membership change is no longer applicable: ${preview.blockReason}`, preview.blockReason);
  }

  if (change.action === 'remove') {
    const target = members.find((m) => Number(m.user_id) === Number(change.target_user_id));
    if (target?.is_admin) {
      const adminCount = members.filter((m) => m.is_admin).length;
      if (adminCount <= 1) {
        return err(res, 400, 'Transfer admin role before removing the last admin', 'last_admin');
      }
    }
  }

  // Apply the membership state change and mark the workflow executed. The
  // status guard prevents double execution; a retry can be driven from this
  // recorded change record if a downstream signer update fails.
  if (change.action === 'add') {
    await db.query(
      `INSERT INTO cooperative_members (cooperative_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (cooperative_id, user_id) DO NOTHING`,
      [coopId, change.target_user_id]
    );
  } else {
    await db.query(
      `DELETE FROM cooperative_members WHERE cooperative_id = $1 AND user_id = $2`,
      [coopId, change.target_user_id]
    );
  }

  const { rows: updatedRows } = await db.query(
    `UPDATE cooperative_membership_changes
     SET status = 'executed', effective_ledger = $1,
         executed_at = CURRENT_TIMESTAMP,
         decided_at = COALESCE(decided_at, CURRENT_TIMESTAMP)
     WHERE id = $2 AND status = 'approved'
     RETURNING *`,
    [ledgerReference.trim(), changeId]
  );
  const updated = updatedRows[0] || {
    ...change,
    status: 'executed',
    effective_ledger: ledgerReference.trim(),
    executed_at: new Date().toISOString(),
  };

  const finalMembers = await loadMembers(coopId);
  const finalPreview = buildMembershipChangePreview({
    change,
    members: finalMembers,
    threshold: Number(change.threshold_required) || threshold || 1,
  });

  res.json({
    success: true,
    data: {
      ...serializeChange(updated, preview, await loadApprovalCount(changeId)),
      effectiveLedger: updated.effective_ledger,
      finalMembership: finalMembers.map((m) => ({
        userId: Number(m.user_id),
        isAdmin: Boolean(m.is_admin),
        stellarPublicKey: m.stellar_public_key || null,
      })),
      finalSigners: finalMembers
        .filter((m) => m.stellar_public_key)
        .map((m) => Number(m.user_id)),
      finalQuorum: finalPreview.quorumAfter,
    },
  });
});

module.exports = router;
