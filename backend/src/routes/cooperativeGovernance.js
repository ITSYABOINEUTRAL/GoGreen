/**
 * Cooperative treasury governance routes (issue #415) — mounted at /cooperatives.
 *
 *   GET  /:id/governance             — current signer policy + preview
 *   POST /:id/governance/preview     — preview a proposed signer set + threshold
 *   PUT  /:id/governance             — update signer set + threshold (authorized action)
 *   GET  /:id/governance/history     — auditable history of policy changes
 *
 * The policy mirrors the on-chain `cooperative-governance` contract rules:
 * at least one signer, unique signers, 1 <= threshold <= signer_count.
 */

'use strict';

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const {
  validatePolicy,
  buildPolicyPreview,
  normalizeSigners,
} = require('../utils/cooperativeGovernance');

function parseJsonArray(value, fallback = []) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

async function getCurrentLedger() {
  const configured = Number.parseInt(process.env.STELLAR_LEDGER_SEQUENCE || '', 10);
  if (Number.isInteger(configured) && configured > 0) return configured;
  try {
    // eslint-disable-next-line global-require
    const stellar = require('../utils/stellar');
    if (stellar.sorobanServer && typeof stellar.sorobanServer.getLatestLedger === 'function') {
      const latest = await stellar.sorobanServer.getLatestLedger();
      if (latest && Number.isInteger(latest.sequence)) return latest.sequence;
    }
  } catch {
    // Ledger lookup is best-effort; callers fall back to ledger 0 + 1.
  }
  return 0;
}

function formatPolicyRow(row) {
  if (!row) return null;
  const signers = parseJsonArray(row.signers);
  const threshold = Number(row.threshold);
  return {
    cooperative_id: Number(row.cooperative_id),
    signers,
    threshold,
    effective_ledger: Number(row.effective_ledger || 0),
    updated_by: row.updated_by ?? null,
    updated_at: row.updated_at || null,
  };
}

function policyWithPreview(policy, currentLedger) {
  const preview = buildPolicyPreview({
    signers: policy ? policy.signers : [],
    threshold: policy ? policy.threshold : 0,
    currentLedger: policy && policy.effective_ledger ? policy.effective_ledger - 1 : currentLedger,
  });
  if (policy) {
    preview.effective_ledger = policy.effective_ledger || preview.effective_ledger;
  }
  return preview;
}

function signerMatchesMember(signer, member) {
  if (String(member.user_id) === String(signer)) return true;
  return Boolean(member.stellar_public_key && member.stellar_public_key === signer);
}

async function loadMembers(coopId) {
  const { rows } = await db.query(
    `SELECT cm.user_id, u.stellar_public_key
     FROM cooperative_members cm
     LEFT JOIN users u ON u.id = cm.user_id
     WHERE cm.cooperative_id = $1`,
    [coopId],
  );
  return rows || [];
}

async function requireMembership(coopId, userId) {
  const { rows } = await db.query(
    `SELECT cm.user_id, cm.is_admin, u.stellar_public_key
     FROM cooperative_members cm
     LEFT JOIN users u ON u.id = cm.user_id
     WHERE cm.cooperative_id = $1 AND cm.user_id = $2`,
    [coopId, userId],
  );
  return rows[0] || null;
}

// GET /api/cooperatives/:id/governance
router.get('/:id/governance', auth, async (req, res) => {
  const coopId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(coopId) || coopId <= 0) {
    return err(res, 400, 'Invalid cooperative id', 'validation_error');
  }

  try {
    const membership = await requireMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');

    const { rows } = await db.query(
      'SELECT * FROM cooperative_governance_policies WHERE cooperative_id = $1',
      [coopId],
    );
    const policy = formatPolicyRow(rows[0]);
    const ledger = await getCurrentLedger();

    if (!policy) {
      return res.json({
        success: true,
        data: {
          cooperative_id: coopId,
          configured: false,
          policy: null,
          preview: buildPolicyPreview({ signers: [], threshold: 0, currentLedger: ledger }),
        },
      });
    }

    return res.json({
      success: true,
      data: {
        cooperative_id: coopId,
        configured: true,
        policy,
        preview: policyWithPreview(policy, ledger),
      },
    });
  } catch (error) {
    return err(res, 500, `Could not load cooperative governance: ${error.message}`, 'governance_load_failed');
  }
});

// POST /api/cooperatives/:id/governance/preview
router.post('/:id/governance/preview', auth, async (req, res) => {
  const coopId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(coopId) || coopId <= 0) {
    return err(res, 400, 'Invalid cooperative id', 'validation_error');
  }

  try {
    const membership = await requireMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');

    const signers = req.body && req.body.signers;
    const threshold = req.body && req.body.threshold;
    const ledger = await getCurrentLedger();
    const preview = buildPolicyPreview({ signers, threshold, currentLedger: ledger });

    if (preview.valid) {
      const members = await loadMembers(coopId);
      const unknown = preview.signers.filter(
        (signer) => !members.some((member) => signerMatchesMember(signer, member)),
      );
      if (unknown.length > 0) {
        preview.valid = false;
        preview.reason = 'unknown_signer';
        preview.errors = [`These signers are not active cooperative members: ${unknown.join(', ')}`];
        preview.unknown_signers = unknown;
      }
    }

    return res.json({ success: true, data: preview });
  } catch (error) {
    return err(res, 500, `Could not preview cooperative governance: ${error.message}`, 'governance_preview_failed');
  }
});

// PUT /api/cooperatives/:id/governance
router.put('/:id/governance', auth, async (req, res) => {
  const coopId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(coopId) || coopId <= 0) {
    return err(res, 400, 'Invalid cooperative id', 'validation_error');
  }

  const { signers, threshold } = req.body || {};

  try {
    const membership = await requireMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');
    if (!membership.is_admin) {
      return err(res, 403, 'Only cooperative admins can change the treasury policy', 'forbidden');
    }

    const { rows: existingRows } = await db.query(
      'SELECT * FROM cooperative_governance_policies WHERE cooperative_id = $1',
      [coopId],
    );
    const currentPolicy = formatPolicyRow(existingRows[0]);

    // The current policy must authorize the change.
    if (currentPolicy) {
      const authorized = currentPolicy.signers.some(
        (signer) => signerMatchesMember(signer, membership),
      );
      if (!authorized) {
        return err(
          res,
          403,
          'Current governance policy does not authorize this member to change it',
          'policy_unauthorized',
        );
      }
    }

    const check = validatePolicy(signers, threshold);
    if (!check.valid) {
      return res.status(400).json({
        success: false,
        error: 'invalid_policy',
        code: check.reason,
        message: 'The proposed governance policy is invalid.',
        details: {
          reason: check.reason,
          reason_code: check.reason_code,
          preview: buildPolicyPreview({ signers, threshold, currentLedger: 0 }),
        },
      });
    }

    const normalizedSigners = normalizeSigners(signers);
    const members = await loadMembers(coopId);
    const unknown = normalizedSigners.filter(
      (signer) => !members.some((member) => signerMatchesMember(signer, member)),
    );
    if (unknown.length > 0) {
      return err(
        res,
        400,
        `These signers are not active cooperative members: ${unknown.join(', ')}`,
        'unknown_signer',
      );
    }

    const ledger = await getCurrentLedger();
    const effectiveLedger = ledger + 1;
    const signersJson = JSON.stringify(normalizedSigners);

    await db.query(
      `INSERT INTO cooperative_governance_policies
         (cooperative_id, signers, threshold, effective_ledger, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (cooperative_id) DO UPDATE SET
         signers = EXCLUDED.signers,
         threshold = EXCLUDED.threshold,
         effective_ledger = EXCLUDED.effective_ledger,
         updated_by = EXCLUDED.updated_by,
         updated_at = CURRENT_TIMESTAMP`,
      [coopId, signersJson, threshold, effectiveLedger, req.user.id],
    );

    await db.query(
      `INSERT INTO cooperative_governance_history
         (cooperative_id, changed_by, old_signers, old_threshold, new_signers, new_threshold, effective_ledger)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        coopId,
        req.user.id,
        JSON.stringify(currentPolicy ? currentPolicy.signers : []),
        currentPolicy ? currentPolicy.threshold : null,
        signersJson,
        threshold,
        effectiveLedger,
      ],
    );

    const policy = {
      cooperative_id: coopId,
      signers: normalizedSigners,
      threshold,
      effective_ledger: effectiveLedger,
      updated_by: req.user.id,
    };

    return res.json({
      success: true,
      data: {
        policy,
        preview: policyWithPreview(policy, ledger),
      },
    });
  } catch (error) {
    return err(res, 500, `Could not update cooperative governance: ${error.message}`, 'governance_update_failed');
  }
});

// GET /api/cooperatives/:id/governance/history
router.get('/:id/governance/history', auth, async (req, res) => {
  const coopId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(coopId) || coopId <= 0) {
    return err(res, 400, 'Invalid cooperative id', 'validation_error');
  }

  try {
    const membership = await requireMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');

    const { rows } = await db.query(
      `SELECT * FROM cooperative_governance_history
       WHERE cooperative_id = $1
       ORDER BY created_at ASC, id ASC`,
      [coopId],
    );

    const history = (rows || []).map((row) => ({
      id: row.id,
      cooperative_id: Number(row.cooperative_id),
      changed_by: row.changed_by ?? null,
      old_signers: parseJsonArray(row.old_signers),
      old_threshold: row.old_threshold == null ? null : Number(row.old_threshold),
      new_signers: parseJsonArray(row.new_signers),
      new_threshold: Number(row.new_threshold),
      effective_ledger: Number(row.effective_ledger || 0),
      created_at: row.created_at || null,
    }));

    return res.json({ success: true, data: history });
  } catch (error) {
    return err(res, 500, `Could not load governance history: ${error.message}`, 'governance_history_failed');
  }
});

module.exports = router;
