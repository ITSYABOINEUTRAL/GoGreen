/**
 * Cooperative proposal and voting history routes (issue #417).
 *
 * Mounted under /api/cooperatives:
 *   GET  /:id/proposals                    — list proposals (filter by status)
 *   POST /:id/proposals                    — create a proposal (members only)
 *   GET  /:id/proposals/:proposalId        — proposal detail with votes (members only)
 *   POST /:id/proposals/:proposalId/vote   — cast a vote (members only)
 *   POST /:id/proposals/:proposalId/execute — record execution ledger reference
 *
 * Quorum progress is derived from distinct current cooperative members only.
 */

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const {
  PROPOSAL_STATUSES,
  PROPOSAL_VOTES,
  DEFAULT_APPROVAL_THRESHOLD_BPS,
  deriveProposalState,
  serializeVote,
  serializeProposal,
} = require('../utils/cooperativeProposals');

const PROPOSAL_TTL_DAYS = 7;

async function getMembership(coopId, userId) {
  const { rows } = await db.query(
    `SELECT cm.is_admin
     FROM cooperative_members cm
     WHERE cm.cooperative_id = $1 AND cm.user_id = $2`,
    [coopId, userId]
  );
  return rows[0] || null;
}

async function loadMemberIds(coopId) {
  const { rows } = await db.query(
    `SELECT user_id FROM cooperative_members WHERE cooperative_id = $1 ORDER BY user_id ASC`,
    [coopId]
  );
  return rows.map((row) => row.user_id);
}

async function loadProposalVotes(proposalId) {
  const { rows } = await db.query(
    `SELECT v.id, v.proposal_id, v.voter_id, v.vote, v.ledger_reference, v.created_at,
            u.name AS voter_name
     FROM cooperative_proposal_votes v
     JOIN users u ON u.id = v.voter_id
     WHERE v.proposal_id = $1
     ORDER BY v.created_at ASC, v.id ASC`,
    [proposalId]
  );
  return rows;
}

function parseId(value) {
  const id = parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function parseExpiry(value) {
  if (value == null) {
    return new Date(Date.now() + PROPOSAL_TTL_DAYS * 24 * 60 * 60 * 1000);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// GET /api/cooperatives/:id/proposals?status=pending|approved|rejected|expired|executed
router.get('/:id/proposals', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  const statusFilter = req.query.status;
  if (statusFilter && !PROPOSAL_STATUSES.includes(statusFilter)) {
    return err(
      res,
      400,
      `status must be one of: ${PROPOSAL_STATUSES.join(', ')}`,
      'validation_error'
    );
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  await db.query(
    `UPDATE cooperative_proposals
     SET status = 'expired', final_outcome = 'expired', decided_at = CURRENT_TIMESTAMP
     WHERE cooperative_id = $1
       AND status = 'pending'
       AND expires_at IS NOT NULL
       AND expires_at < CURRENT_TIMESTAMP`,
    [coopId]
  );

  const { rows: proposals } = await db.query(
    `SELECT * FROM cooperative_proposals
     WHERE cooperative_id = $1
     ORDER BY created_at DESC, id DESC`,
    [coopId]
  );

  const { rows: voteRows } = await db.query(
    `SELECT v.id, v.proposal_id, v.voter_id, v.vote, v.ledger_reference, v.created_at
     FROM cooperative_proposal_votes v
     JOIN cooperative_proposals p ON p.id = v.proposal_id
     WHERE p.cooperative_id = $1
     ORDER BY v.created_at ASC, v.id ASC`,
    [coopId]
  );

  const memberIds = await loadMemberIds(coopId);

  const votesByProposal = new Map();
  for (const row of voteRows) {
    const key = Number(row.proposal_id);
    if (!votesByProposal.has(key)) votesByProposal.set(key, []);
    votesByProposal.get(key).push(row);
  }

  const counts = Object.fromEntries(PROPOSAL_STATUSES.map((status) => [status, 0]));
  const all = proposals.map((proposal) => {
    const votes = votesByProposal.get(Number(proposal.id)) || [];
    const state = deriveProposalState({ proposal, votes, memberIds });
    counts[state.status] = (counts[state.status] || 0) + 1;
    return serializeProposal(proposal, state);
  });

  const data = statusFilter ? all.filter((p) => p.status === statusFilter) : all;

  res.json({
    success: true,
    data,
    counts,
    meta: {
      total: all.length,
      availableFilters: PROPOSAL_STATUSES,
      appliedFilter: statusFilter || null,
    },
  });
});

// POST /api/cooperatives/:id/proposals
router.post('/:id/proposals', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  if (!coopId) return err(res, 400, 'Invalid cooperative id', 'validation_error');

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const {
    title,
    description = null,
    proposal_type = 'general',
    payload = {},
    quorum_required,
    approval_threshold_bps = DEFAULT_APPROVAL_THRESHOLD_BPS,
    expires_at,
  } = req.body || {};

  if (!title || typeof title !== 'string' || !title.trim()) {
    return err(res, 400, 'title is required', 'validation_error');
  }

  const { rows: coopRows } = await db.query(
    `SELECT c.id, c.multisig_threshold,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM cooperative_members cm
             WHERE cm.cooperative_id = c.id) AS member_count
     FROM cooperatives c
     WHERE c.id = $1`,
    [coopId]
  );
  if (!coopRows.length) return err(res, 404, 'Cooperative not found', 'not_found');

  const memberCount = Math.max(1, Number(coopRows[0].member_count) || 1);
  const defaultQuorum = Math.min(
    Math.max(1, Number(coopRows[0].multisig_threshold) || 1),
    memberCount
  );
  const quorum = quorum_required == null ? defaultQuorum : Number(quorum_required);
  if (!Number.isInteger(quorum) || quorum < 1 || quorum > memberCount) {
    return err(
      res,
      400,
      `quorum_required must be an integer between 1 and ${memberCount}`,
      'validation_error'
    );
  }

  const thresholdBps = Number(approval_threshold_bps);
  if (!Number.isInteger(thresholdBps) || thresholdBps < 0 || thresholdBps > 10000) {
    return err(
      res,
      400,
      'approval_threshold_bps must be an integer between 0 and 10000',
      'validation_error'
    );
  }

  const expiry = parseExpiry(expires_at);
  if (!expiry) return err(res, 400, 'expires_at must be a valid date', 'validation_error');

  const memberIds = await loadMemberIds(coopId);

  const { rows } = await db.query(
    `INSERT INTO cooperative_proposals
       (cooperative_id, title, description, proposal_type, payload_json,
        proposed_by, quorum_required, approval_threshold_bps, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      coopId,
      title.trim(),
      description,
      proposal_type || 'general',
      JSON.stringify(payload ?? {}),
      req.user.id,
      quorum,
      thresholdBps,
      expiry.toISOString(),
    ]
  );

  const proposal = rows[0];
  const state = deriveProposalState({ proposal, votes: [], memberIds });
  res.status(201).json({ success: true, data: serializeProposal(proposal, state, { votes: [] }) });
});

// GET /api/cooperatives/:id/proposals/:proposalId
router.get('/:id/proposals/:proposalId', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const proposalId = parseId(req.params.proposalId);
  if (!coopId || !proposalId) {
    return err(res, 400, 'Invalid proposal id', 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows } = await db.query(
    `SELECT * FROM cooperative_proposals WHERE id = $1 AND cooperative_id = $2`,
    [proposalId, coopId]
  );
  const proposal = rows[0];
  if (!proposal) return err(res, 404, 'Proposal not found', 'not_found');

  const voteRows = await loadProposalVotes(proposalId);
  const memberIds = await loadMemberIds(coopId);
  const votes = voteRows.map(serializeVote);
  const state = deriveProposalState({ proposal, votes: voteRows, memberIds });
  const myVote = votes.find((v) => Number(v.voterId) === Number(req.user.id))?.vote ?? null;

  res.json({
    success: true,
    data: serializeProposal(proposal, state, { votes, myVote }),
  });
});

// POST /api/cooperatives/:id/proposals/:proposalId/vote
router.post('/:id/proposals/:proposalId/vote', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const proposalId = parseId(req.params.proposalId);
  if (!coopId || !proposalId) {
    return err(res, 400, 'Invalid proposal id', 'validation_error');
  }

  const { vote, ledger_reference = null } = req.body || {};
  if (!PROPOSAL_VOTES.includes(vote)) {
    return err(res, 400, "vote must be 'for' or 'against'", 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const { rows } = await db.query(
    `SELECT * FROM cooperative_proposals WHERE id = $1 AND cooperative_id = $2`,
    [proposalId, coopId]
  );
  const proposal = rows[0];
  if (!proposal) return err(res, 404, 'Proposal not found', 'not_found');

  if (proposal.status !== 'pending') {
    return err(res, 409, `Proposal is ${proposal.status}`, 'invalid_state');
  }
  if (proposal.expires_at && new Date(proposal.expires_at) < new Date()) {
    await db.query(
      `UPDATE cooperative_proposals
       SET status = 'expired', final_outcome = 'expired', decided_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending'`,
      [proposalId]
    );
    return err(res, 409, 'Proposal has expired', 'expired');
  }

  const insertResult = await db.query(
    `INSERT INTO cooperative_proposal_votes (proposal_id, voter_id, vote, ledger_reference)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (proposal_id, voter_id) DO NOTHING
     RETURNING id, proposal_id, voter_id, vote, ledger_reference, created_at`,
    [proposalId, req.user.id, vote, ledger_reference]
  );
  if ((insertResult.rowCount ?? insertResult.rows?.length ?? 0) === 0) {
    return err(res, 409, 'Already voted on this proposal', 'already_voted');
  }

  const voteRows = await loadProposalVotes(proposalId);
  const memberIds = await loadMemberIds(coopId);
  let current = proposal;
  let state = deriveProposalState({ proposal: current, votes: voteRows, memberIds });

  if (state.finalized && current.status === 'pending') {
    const finalStatus = state.status;
    const finalLedger = ledger_reference || current.ledger_reference || null;
    const { rows: updatedRows } = await db.query(
      `UPDATE cooperative_proposals
       SET status = $1, final_outcome = $2, decided_at = CURRENT_TIMESTAMP,
           ledger_reference = COALESCE($3, ledger_reference)
       WHERE id = $4 AND status = 'pending'
       RETURNING *`,
      [finalStatus, finalStatus, finalLedger, proposalId]
    );
    current = updatedRows[0] || {
      ...current,
      status: finalStatus,
      final_outcome: finalStatus,
      ledger_reference: finalLedger,
      decided_at: new Date().toISOString(),
    };
    state = deriveProposalState({ proposal: current, votes: voteRows, memberIds });
  }

  res.json({
    success: true,
    data: serializeProposal(current, state),
    finalized: state.finalized,
  });
});

// POST /api/cooperatives/:id/proposals/:proposalId/execute
router.post('/:id/proposals/:proposalId/execute', auth, async (req, res) => {
  const coopId = parseId(req.params.id);
  const proposalId = parseId(req.params.proposalId);
  if (!coopId || !proposalId) {
    return err(res, 400, 'Invalid proposal id', 'validation_error');
  }

  const membership = await getMembership(coopId, req.user.id);
  if (!membership) return err(res, 403, 'Not a member', 'forbidden');

  const ledgerReference = req.body?.ledger_reference ?? req.body?.tx_hash ?? null;
  if (!ledgerReference || typeof ledgerReference !== 'string' || !ledgerReference.trim()) {
    return err(res, 400, 'ledger_reference is required', 'validation_error');
  }

  const { rows } = await db.query(
    `SELECT * FROM cooperative_proposals WHERE id = $1 AND cooperative_id = $2`,
    [proposalId, coopId]
  );
  const proposal = rows[0];
  if (!proposal) return err(res, 404, 'Proposal not found', 'not_found');

  const voteRows = await loadProposalVotes(proposalId);
  const memberIds = await loadMemberIds(coopId);
  const state = deriveProposalState({ proposal, votes: voteRows, memberIds });
  if (state.status !== 'approved') {
    return err(
      res,
      409,
      `Only approved proposals can be executed (current status: ${state.status})`,
      'invalid_state'
    );
  }

  const { rows: updatedRows } = await db.query(
    `UPDATE cooperative_proposals
     SET status = 'executed', final_outcome = 'executed',
         executed_at = CURRENT_TIMESTAMP,
         decided_at = COALESCE(decided_at, CURRENT_TIMESTAMP),
         ledger_reference = $1
     WHERE id = $2
     RETURNING *`,
    [ledgerReference.trim(), proposalId]
  );
  const updated = updatedRows[0] || {
    ...proposal,
    status: 'executed',
    final_outcome: 'executed',
    ledger_reference: ledgerReference.trim(),
    executed_at: new Date().toISOString(),
  };
  const finalState = deriveProposalState({ proposal: updated, votes: voteRows, memberIds });

  res.json({ success: true, data: serializeProposal(updated, finalState) });
});

module.exports = router;
