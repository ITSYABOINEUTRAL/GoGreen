/**
 * Cooperative treasury withdrawal approvals (issue #416) — mounted at /cooperatives.
 *
 *   POST  /:id/withdrawals                      — create a withdrawal proposal
 *   GET   /:id/withdrawals                      — list proposals with details, approvals, execution
 *   PATCH /:id/withdrawals/:proposalId          — change details (invalidates earlier approvals)
 *   POST  /:id/withdrawals/:proposalId/approve  — active signer approves the exact proposal hash
 *   POST  /:id/withdrawals/:proposalId/execute  — execute after threshold approvals
 *
 * A proposal stays pending until the configured threshold of distinct active
 * cooperative signers approves the exact destination, asset, amount and
 * expiration. Changing details invalidates earlier approvals.
 */

'use strict';

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const {
  canonicalProposalHash,
  validateWithdrawal,
  isExpired,
  SUPPORTED_EXECUTION_ASSETS,
} = require('../utils/cooperativeWithdrawals');

function parseCoopId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function loadMembership(coopId, userId) {
  const { rows } = await db.query(
    `SELECT cm.user_id, cm.is_admin,
            u.stellar_public_key,
            c.stellar_secret_key, c.stellar_public_key AS cooperative_public_key,
            c.multisig_threshold
     FROM cooperative_members cm
     JOIN cooperatives c ON c.id = cm.cooperative_id
     LEFT JOIN users u ON u.id = cm.user_id
     WHERE cm.cooperative_id = $1 AND cm.user_id = $2`,
    [coopId, userId],
  );
  return rows[0] || null;
}

async function loadActiveSignerIds(coopId) {
  const { rows } = await db.query(
    `SELECT DISTINCT cm.user_id
     FROM cooperative_members cm
     JOIN users u ON u.id = cm.user_id
     WHERE cm.cooperative_id = $1
       AND u.stellar_public_key IS NOT NULL
       AND u.stellar_public_key <> ''`,
    [coopId],
  );
  return (rows || []).map((row) => Number(row.user_id));
}

function requiredApprovalsFor(membership) {
  const configured = Number(membership && membership.multisig_threshold);
  return Number.isInteger(configured) && configured >= 1 ? configured : 1;
}

function serializeProposal(row, { approvals = [], signerIds = [], requiredApprovals = 1, now = Date.now() } = {}) {
  const expired = row.status === 'pending' && isExpired(row.expires_at, now);
  const status = expired ? 'expired' : row.status;
  const activeIds = new Set(signerIds.map(Number));
  const distinct = new Set();
  for (const approval of approvals) {
    if (Number(approval.proposal_id) !== Number(row.id)) continue;
    if (approval.proposal_hash !== row.proposal_hash) continue;
    if (!activeIds.has(Number(approval.user_id))) continue;
    distinct.add(Number(approval.user_id));
  }
  const approvalsCount = distinct.size;
  return {
    id: Number(row.id),
    cooperative_id: Number(row.cooperative_id),
    proposer_id: row.proposer_id ?? null,
    destination: row.destination,
    asset: row.asset,
    amount: Number(row.amount),
    proposal_hash: row.proposal_hash,
    expires_at: row.expires_at,
    status,
    expired,
    approvals_count: approvalsCount,
    approved_by: [...distinct],
    required_approvals: requiredApprovals,
    can_execute: status === 'pending' && !expired && approvalsCount >= requiredApprovals,
    tx_hash: row.tx_hash || null,
    executed_at: row.executed_at || null,
    executed_by: row.executed_by ?? null,
    created_at: row.created_at || null,
  };
}

async function countActiveApprovals(coopId, proposalId, proposalHash) {
  const { rows } = await db.query(
    `SELECT DISTINCT a.user_id
     FROM cooperative_withdrawal_approvals a
     JOIN cooperative_members cm ON cm.cooperative_id = $1 AND cm.user_id = a.user_id
     JOIN users u ON u.id = a.user_id
     WHERE a.proposal_id = $2
       AND a.proposal_hash = $3
       AND u.stellar_public_key IS NOT NULL
       AND u.stellar_public_key <> ''`,
    [coopId, proposalId, proposalHash],
  );
  return new Set((rows || []).map((row) => Number(row.user_id))).size;
}

// POST /:id/withdrawals — create a withdrawal proposal
router.post('/:id/withdrawals', auth, async (req, res) => {
  const coopId = parseCoopId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  try {
    const membership = await loadMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');

    const check = validateWithdrawal(req.body || {});
    if (!check.valid) {
      return res.status(400).json({
        success: false,
        error: 'validation_error',
        code: 'validation_error',
        message: check.errors.join('; '),
        details: { errors: check.errors },
      });
    }

    const { destination, asset, amount, expires_at } = check.normalized;
    const proposalHash = canonicalProposalHash({ destination, asset, amount, expires_at });
    const requiredApprovals = requiredApprovalsFor(membership);

    const insert = await db.query(
      `INSERT INTO cooperative_withdrawal_proposals
         (cooperative_id, proposer_id, destination, asset, amount, proposal_hash, expires_at, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING id, created_at`,
      [coopId, req.user.id, destination, asset, amount, proposalHash, expires_at],
    );
    const row = insert.rows && insert.rows[0] ? insert.rows[0] : {};
    const proposal = serializeProposal(
      {
        id: row.id,
        cooperative_id: coopId,
        proposer_id: req.user.id,
        destination,
        asset,
        amount,
        proposal_hash: proposalHash,
        expires_at,
        status: 'pending',
        created_at: row.created_at || null,
      },
      { requiredApprovals },
    );

    return res.status(201).json({ success: true, data: proposal });
  } catch (error) {
    return err(res, 500, `Could not create withdrawal proposal: ${error.message}`, 'withdrawal_create_failed');
  }
});

// GET /:id/withdrawals — list proposals for members
router.get('/:id/withdrawals', auth, async (req, res) => {
  const coopId = parseCoopId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  try {
    const membership = await loadMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');

    const requiredApprovals = requiredApprovalsFor(membership);
    const { rows: proposalRows } = await db.query(
      `SELECT * FROM cooperative_withdrawal_proposals
       WHERE cooperative_id = $1
       ORDER BY created_at DESC, id DESC`,
      [coopId],
    );
    const signerIds = await loadActiveSignerIds(coopId);
    const { rows: approvalRows } = await db.query(
      `SELECT a.proposal_id, a.user_id, a.proposal_hash
       FROM cooperative_withdrawal_approvals a
       JOIN cooperative_withdrawal_proposals p ON p.id = a.proposal_id
       WHERE p.cooperative_id = $1`,
      [coopId],
    );

    const now = Date.now();
    const data = (proposalRows || []).map((row) =>
      serializeProposal(row, {
        approvals: approvalRows || [],
        signerIds,
        requiredApprovals,
        now,
      }),
    );

    return res.json({ success: true, data });
  } catch (error) {
    return err(res, 500, `Could not load withdrawal proposals: ${error.message}`, 'withdrawal_list_failed');
  }
});

// PATCH /:id/withdrawals/:proposalId — change details; earlier approvals are invalidated
router.patch('/:id/withdrawals/:proposalId', auth, async (req, res) => {
  const coopId = parseCoopId(req.params.id);
  const proposalId = Number.parseInt(req.params.proposalId, 10);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');
  if (!Number.isInteger(proposalId) || proposalId <= 0) {
    return err(res, 400, 'Invalid proposal id', 'validation_error');
  }

  try {
    const membership = await loadMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');

    const { rows } = await db.query(
      'SELECT * FROM cooperative_withdrawal_proposals WHERE id = $1 AND cooperative_id = $2',
      [proposalId, coopId],
    );
    const existing = rows[0];
    if (!existing) return err(res, 404, 'Withdrawal proposal not found', 'not_found');
    if (existing.status !== 'pending') {
      return err(res, 400, `Proposal is ${existing.status}`, 'invalid_state');
    }
    if (isExpired(existing.expires_at)) {
      return err(res, 400, 'Proposal has expired', 'expired');
    }

    const body = req.body || {};
    const check = validateWithdrawal({
      destination: body.destination !== undefined ? body.destination : existing.destination,
      asset: body.asset !== undefined ? body.asset : existing.asset,
      amount: body.amount !== undefined ? body.amount : existing.amount,
      expires_at: body.expires_at !== undefined ? body.expires_at : existing.expires_at,
    });
    if (!check.valid) {
      return res.status(400).json({
        success: false,
        error: 'validation_error',
        code: 'validation_error',
        message: check.errors.join('; '),
        details: { errors: check.errors },
      });
    }

    const { destination, asset, amount, expires_at } = check.normalized;
    const proposalHash = canonicalProposalHash({ destination, asset, amount, expires_at });
    const invalidated = proposalHash !== existing.proposal_hash;

    if (invalidated) {
      await db.query('DELETE FROM cooperative_withdrawal_approvals WHERE proposal_id = $1', [proposalId]);
    }

    await db.query(
      `UPDATE cooperative_withdrawal_proposals
       SET destination = $1, asset = $2, amount = $3, expires_at = $4, proposal_hash = $5
       WHERE id = $6 AND cooperative_id = $7`,
      [destination, asset, amount, expires_at, proposalHash, proposalId, coopId],
    );

    const updated = serializeProposal(
      {
        ...existing,
        destination,
        asset,
        amount,
        expires_at,
        proposal_hash: proposalHash,
      },
      { requiredApprovals: requiredApprovalsFor(membership) },
    );
    updated.invalidated_approvals = invalidated;

    return res.json({ success: true, data: updated });
  } catch (error) {
    return err(res, 500, `Could not update withdrawal proposal: ${error.message}`, 'withdrawal_update_failed');
  }
});

// POST /:id/withdrawals/:proposalId/approve
router.post('/:id/withdrawals/:proposalId/approve', auth, async (req, res) => {
  const coopId = parseCoopId(req.params.id);
  const proposalId = Number.parseInt(req.params.proposalId, 10);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');
  if (!Number.isInteger(proposalId) || proposalId <= 0) {
    return err(res, 400, 'Invalid proposal id', 'validation_error');
  }

  try {
    const membership = await loadMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');
    if (!membership.stellar_public_key) {
      return err(res, 403, 'Only active cooperative signers can approve withdrawals', 'not_active_signer');
    }

    const { rows } = await db.query(
      'SELECT * FROM cooperative_withdrawal_proposals WHERE id = $1 AND cooperative_id = $2',
      [proposalId, coopId],
    );
    const proposal = rows[0];
    if (!proposal) return err(res, 404, 'Withdrawal proposal not found', 'not_found');
    if (proposal.status !== 'pending') {
      return err(res, 400, `Proposal is ${proposal.status}`, 'invalid_state');
    }
    if (isExpired(proposal.expires_at)) {
      return err(res, 400, 'Proposal has expired', 'expired');
    }

    const { rows: existing } = await db.query(
      'SELECT 1 FROM cooperative_withdrawal_approvals WHERE proposal_id = $1 AND user_id = $2',
      [proposalId, req.user.id],
    );
    if (existing.length > 0) {
      return err(res, 400, 'Already approved this proposal', 'already_approved');
    }

    await db.query(
      `INSERT INTO cooperative_withdrawal_approvals (proposal_id, user_id, proposal_hash)
       VALUES ($1, $2, $3)`,
      [proposalId, req.user.id, proposal.proposal_hash],
    );

    const approvalsCount = await countActiveApprovals(coopId, proposalId, proposal.proposal_hash);
    const requiredApprovals = requiredApprovalsFor(membership);
    const thresholdMet = approvalsCount >= requiredApprovals;

    return res.json({
      success: true,
      data: {
        proposal_id: proposalId,
        user_id: req.user.id,
        approvals_count: approvalsCount,
        required_approvals: requiredApprovals,
        threshold_met: thresholdMet,
        can_execute: thresholdMet,
        proposal_hash: proposal.proposal_hash,
      },
    });
  } catch (error) {
    return err(res, 500, `Could not approve withdrawal: ${error.message}`, 'withdrawal_approve_failed');
  }
});

// POST /:id/withdrawals/:proposalId/execute
router.post('/:id/withdrawals/:proposalId/execute', auth, async (req, res) => {
  const coopId = parseCoopId(req.params.id);
  const proposalId = Number.parseInt(req.params.proposalId, 10);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');
  if (!Number.isInteger(proposalId) || proposalId <= 0) {
    return err(res, 400, 'Invalid proposal id', 'validation_error');
  }

  try {
    const membership = await loadMembership(coopId, req.user.id);
    if (!membership) return err(res, 403, 'Not a member', 'forbidden');
    if (!membership.stellar_public_key) {
      return err(res, 403, 'Only active cooperative signers can execute withdrawals', 'not_active_signer');
    }

    const { rows } = await db.query(
      'SELECT * FROM cooperative_withdrawal_proposals WHERE id = $1 AND cooperative_id = $2',
      [proposalId, coopId],
    );
    const proposal = rows[0];
    if (!proposal) return err(res, 404, 'Withdrawal proposal not found', 'not_found');
    if (proposal.status === 'executing') {
      if (!proposal.tx_hash) {
        return err(
          res,
          409,
          'Payment submission is still being reconciled. Check the treasury account before retrying.',
          'execution_pending',
        );
      }

      const { reconcilePayment } = require('../utils/stellar');
      const reconciledHash = await reconcilePayment(proposal.tx_hash);
      if (!reconciledHash) {
        return err(
          res,
          409,
          'Payment is not visible on Stellar yet. Retry this request later to reconcile it.',
          'execution_pending',
        );
      }

      const { rows: completedRows } = await db.query(
        `UPDATE cooperative_withdrawal_proposals
         SET status = 'executed', tx_hash = $1, executed_at = CURRENT_TIMESTAMP, executed_by = $2
         WHERE id = $3 AND cooperative_id = $4 AND status = 'executing'
         RETURNING id`,
        [reconciledHash, req.user.id, proposalId, coopId],
      );
      if (!completedRows.length) {
        return err(res, 409, 'Withdrawal state changed while reconciling payment', 'invalid_state');
      }

      const executed = serializeProposal(
        {
          ...proposal,
          status: 'executed',
          tx_hash: reconciledHash,
          executed_at: new Date().toISOString(),
          executed_by: req.user.id,
        },
        { requiredApprovals: requiredApprovalsFor(membership) },
      );
      executed.can_execute = false;
      executed.expired = false;
      return res.json({ success: true, data: executed });
    }
    if (proposal.status !== 'pending') {
      return err(res, 400, `Proposal is ${proposal.status}`, 'invalid_state');
    }
    if (isExpired(proposal.expires_at)) {
      return err(res, 400, 'Proposal has expired', 'expired');
    }

    const approvalsCount = await countActiveApprovals(coopId, proposalId, proposal.proposal_hash);
    const requiredApprovals = requiredApprovalsFor(membership);
    if (approvalsCount < requiredApprovals) {
      return res.status(400).json({
        success: false,
        error: 'threshold_not_met',
        code: 'threshold_not_met',
        message: `Requires ${requiredApprovals} distinct active signer approvals; only ${approvalsCount} so far.`,
        details: { approvals_count: approvalsCount, required_approvals: requiredApprovals },
      });
    }

    const asset = String(proposal.asset || '').toUpperCase();
    if (!SUPPORTED_EXECUTION_ASSETS.includes(asset)) {
      return err(res, 400, `Executing ${asset} withdrawals is not supported yet`, 'unsupported_asset');
    }
    if (!membership.stellar_secret_key) {
      return err(res, 400, 'Cooperative treasury wallet is not configured', 'treasury_wallet_missing');
    }

    // Claim the proposal in one conditional update so concurrent execute
    // requests cannot both submit the same Stellar payment.
    const { rows: claimedRows } = await db.query(
      `UPDATE cooperative_withdrawal_proposals
       SET status = 'executing'
       WHERE id = $1 AND cooperative_id = $2 AND status = 'pending'
       RETURNING id`,
      [proposalId, coopId],
    );
    if (!claimedRows.length) {
      return err(res, 409, 'Withdrawal is already being executed or its state changed', 'invalid_state');
    }

    const { sendPayment } = require('../utils/stellar');
    const { decrypt } = require('../utils/crypto');

    let txHash;
    try {
      txHash = await sendPayment({
        senderSecret: await decrypt(membership.stellar_secret_key),
        receiverPublicKey: proposal.destination,
        amount: Number(proposal.amount),
        memo: `Coop withdrawal #${proposalId}`.slice(0, 28),
        onTransactionPrepared: async (preparedHash) => {
          const { rows: preparedRows } = await db.query(
            `UPDATE cooperative_withdrawal_proposals
             SET tx_hash = $1
             WHERE id = $2 AND cooperative_id = $3 AND status = 'executing'
             RETURNING id`,
            [preparedHash, proposalId, coopId],
          );
          if (!preparedRows.length) {
            throw new Error('Withdrawal state changed before payment submission');
          }
        },
      });
    } catch (error) {
      if (
        error.code === 'payment_rejected' ||
        error.code === 'payment_preparation_failed' ||
        !error.txHash
      ) {
        await db.query(
          `UPDATE cooperative_withdrawal_proposals
           SET status = 'pending', tx_hash = NULL
           WHERE id = $1 AND cooperative_id = $2 AND status = 'executing'`,
          [proposalId, coopId],
        );
        return err(res, 502, `Submission was rejected: ${error.message}`, 'payment_failed');
      }

      if (error.txHash) {
        await db.query(
          `UPDATE cooperative_withdrawal_proposals
           SET tx_hash = $1
           WHERE id = $2 AND cooperative_id = $3 AND status = 'executing'`,
          [error.txHash, proposalId, coopId],
        );
      }
      return err(
        res,
        503,
        'Payment outcome is uncertain. The proposal is locked while its transaction is reconciled; retry later.',
        'payment_uncertain',
      );
    }

    const { rows: completedRows } = await db.query(
      `UPDATE cooperative_withdrawal_proposals
       SET status = 'executed', tx_hash = $1, executed_at = CURRENT_TIMESTAMP, executed_by = $2
       WHERE id = $3 AND cooperative_id = $4 AND status = 'executing'
       RETURNING id`,
      [txHash, req.user.id, proposalId, coopId],
    );
    if (!completedRows.length) {
      return err(res, 409, 'Payment was submitted, but withdrawal state needs reconciliation', 'execution_pending');
    }

    const executed = serializeProposal(
      {
        ...proposal,
        status: 'executed',
        tx_hash: txHash,
        executed_at: new Date().toISOString(),
        executed_by: req.user.id,
      },
      { requiredApprovals },
    );
    executed.approvals_count = approvalsCount;
    executed.can_execute = false;
    executed.expired = false;

    return res.json({ success: true, data: executed });
  } catch (error) {
    return err(res, 500, `Could not execute withdrawal: ${error.message}`, 'withdrawal_execute_failed');
  }
});

module.exports = router;
