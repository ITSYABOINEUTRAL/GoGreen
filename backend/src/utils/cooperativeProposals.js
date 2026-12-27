/**
 * Cooperative proposal read model (issue #417).
 *
 * Derives quorum progress, current votes, and finalized outcomes from stored
 * proposal and vote rows. Quorum progress counts distinct authorized members
 * only; votes from removed or non-member accounts are ignored.
 */

const PROPOSAL_STATUSES = ['pending', 'approved', 'rejected', 'expired', 'executed'];
const PROPOSAL_VOTES = ['for', 'against'];
const DEFAULT_APPROVAL_THRESHOLD_BPS = 5000;

function computeQuorumProgress({ votes = [], memberIds = [] }) {
  const authorized = new Set(memberIds.map(Number));
  const seen = new Set();
  let votesFor = 0;
  let votesAgainst = 0;

  for (const vote of votes) {
    const voterId = Number(vote.voter_id ?? vote.voterId ?? vote.user_id ?? vote.userId);
    if (!authorized.has(voterId) || seen.has(voterId)) continue;
    seen.add(voterId);
    if (vote.vote === 'for') votesFor += 1;
    else if (vote.vote === 'against') votesAgainst += 1;
  }

  const distinctVoters = seen.size;
  const authorizedMembers = authorized.size;
  const percent = authorizedMembers > 0
    ? Math.round((distinctVoters / authorizedMembers) * 100)
    : 0;

  return {
    distinctVoters,
    for: votesFor,
    against: votesAgainst,
    authorizedMembers,
    percent,
  };
}

function getQuorumRequired(proposal) {
  const value = Number(proposal.quorum_required ?? proposal.quorumRequired ?? 1);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
}

function getApprovalThresholdBps(proposal) {
  const value = Number(
    proposal.approval_threshold_bps ??
    proposal.approvalThresholdBps ??
    DEFAULT_APPROVAL_THRESHOLD_BPS
  );
  if (!Number.isFinite(value) || value < 0 || value > 10000) {
    return DEFAULT_APPROVAL_THRESHOLD_BPS;
  }
  return Math.floor(value);
}

function approvalsRequired(quorumRequired, thresholdBps) {
  if (quorumRequired <= 0) return 1;
  return Math.max(1, Math.ceil((quorumRequired * thresholdBps) / 10000));
}

/**
 * Derive the effective status of a proposal from its stored state and votes.
 *
 * @param {Object} params
 * @param {Object} params.proposal  - proposal row
 * @param {Array}  params.votes     - vote rows (only voter_id/user_id and vote are required)
 * @param {Array}  params.memberIds - current authorized member user ids
 * @param {Date|string} [params.now] - override for tests
 */
function deriveProposalState({ proposal, votes = [], memberIds = [], now = new Date() }) {
  const progress = computeQuorumProgress({ votes, memberIds });
  const quorumRequired = getQuorumRequired(proposal);
  const thresholdBps = getApprovalThresholdBps(proposal);
  const requiredForVotes = approvalsRequired(quorumRequired, thresholdBps);
  const quorumReached = progress.distinctVoters >= quorumRequired;
  const storedStatus = proposal.status || 'pending';
  const expiresAt = proposal.expires_at ?? proposal.expiresAt ?? null;
  const nowDate = now instanceof Date ? now : new Date(now);
  const isExpired = expiresAt ? new Date(expiresAt).getTime() < nowDate.getTime() : false;

  let status;
  if (storedStatus === 'executed') {
    status = 'executed';
  } else if (storedStatus === 'approved' || storedStatus === 'rejected') {
    status = storedStatus;
  } else if (storedStatus === 'expired') {
    status = 'expired';
  } else if (quorumReached && progress.for >= requiredForVotes && progress.for > progress.against) {
    status = 'approved';
  } else if (quorumReached) {
    status = 'rejected';
  } else if (isExpired) {
    status = 'expired';
  } else {
    status = 'pending';
  }

  return {
    status,
    finalized: status !== 'pending',
    finalOutcome: status === 'pending' ? null : status,
    ledgerReference: proposal.ledger_reference ?? proposal.ledgerReference ?? null,
    quorum: {
      required: quorumRequired,
      requiredApprovals: requiredForVotes,
      thresholdBps,
      ...progress,
      reached: quorumReached,
    },
  };
}

function serializeVote(row) {
  return {
    id: row.id,
    proposalId: row.proposal_id ?? row.proposalId ?? null,
    voterId: row.voter_id ?? row.voterId ?? row.user_id ?? row.userId,
    voterName: row.voter_name ?? row.voterName ?? null,
    vote: row.vote,
    ledgerReference: row.ledger_reference ?? row.ledgerReference ?? null,
    createdAt: row.created_at ?? row.createdAt ?? null,
  };
}

function serializeProposal(proposal, state, extra = {}) {
  return {
    id: proposal.id,
    cooperativeId: proposal.cooperative_id ?? proposal.cooperativeId,
    title: proposal.title,
    description: proposal.description ?? null,
    proposalType: proposal.proposal_type ?? proposal.proposalType ?? 'general',
    payload: parsePayload(proposal.payload_json ?? proposal.payloadJson ?? proposal.payload),
    proposedBy: proposal.proposed_by ?? proposal.proposedBy ?? null,
    status: state.status,
    storedStatus: proposal.status,
    finalOutcome: state.finalOutcome,
    ledgerReference: state.ledgerReference,
    finalized: state.finalized,
    quorum: state.quorum,
    expiresAt: proposal.expires_at ?? proposal.expiresAt ?? null,
    decidedAt: proposal.decided_at ?? proposal.decidedAt ?? null,
    executedAt: proposal.executed_at ?? proposal.executedAt ?? null,
    createdAt: proposal.created_at ?? proposal.createdAt ?? null,
    ...extra,
  };
}

function parsePayload(value) {
  if (value == null) return {};
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

module.exports = {
  PROPOSAL_STATUSES,
  PROPOSAL_VOTES,
  DEFAULT_APPROVAL_THRESHOLD_BPS,
  computeQuorumProgress,
  deriveProposalState,
  serializeVote,
  serializeProposal,
  approvalsRequired,
};
