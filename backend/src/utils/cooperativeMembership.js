/**
 * Cooperative membership change preview helpers (issue #418).
 *
 * A membership change updates the application membership and the cooperative
 * signer set together. Preview data shows the effect on signers and quorum
 * before approval, and execution rejects removals that would leave the
 * cooperative unable to reach its configured threshold.
 */

const CHANGE_ACTIONS = ['add', 'remove'];
const CHANGE_STATUSES = ['pending', 'approved', 'rejected', 'expired', 'executed'];

function normalizeMember(member) {
  return {
    userId: Number(member.user_id ?? member.userId),
    isAdmin: Boolean(member.is_admin ?? member.isAdmin),
    stellarPublicKey: member.stellar_public_key ?? member.stellarPublicKey ?? null,
  };
}

/**
 * Build a before/after preview for a membership change.
 *
 * @param {Object} params
 * @param {{action: string, target_user_id: number}|Object} params.change
 * @param {Array} params.members - current cooperative members
 * @param {number} params.threshold - configured governance/signer threshold
 */
function buildMembershipChangePreview({ change, members = [], threshold = 1 }) {
  const action = change.action;
  const targetUserId = Number(change.target_user_id ?? change.targetUserId ?? change.target_user_id);
  const current = members.map(normalizeMember);
  const currentIds = new Set(current.map((m) => m.userId));
  const required = Math.max(1, Number(threshold) || 1);
  const isMember = currentIds.has(targetUserId);

  let after;
  if (action === 'add') {
    after = isMember
      ? current
      : [...current, { userId: targetUserId, isAdmin: false, stellarPublicKey: null }];
  } else if (action === 'remove') {
    after = current.filter((m) => m.userId !== targetUserId);
  } else {
    after = current;
  }

  const currentSigners = current
    .filter((m) => m.stellarPublicKey)
    .map((m) => ({ userId: m.userId, stellarPublicKey: m.stellarPublicKey }));
  const proposedSigners = after
    .filter((m) => m.stellarPublicKey)
    .map((m) => ({ userId: m.userId, stellarPublicKey: m.stellarPublicKey }));

  const currentMemberCount = current.length;
  const proposedMemberCount = after.length;
  const currentSignerCount = currentSigners.length;
  const proposedSignerCount = proposedSigners.length;

  const canReachQuorumAfter = proposedMemberCount >= required;
  const signerThresholdSatisfiedAfter = proposedSignerCount >= required;
  const allowed =
    (action === 'add' ? !isMember : action === 'remove' ? isMember : false) &&
    canReachQuorumAfter &&
    signerThresholdSatisfiedAfter;

  return {
    action,
    targetUserId,
    isCurrentlyMember: isMember,
    threshold: required,
    current: {
      memberCount: currentMemberCount,
      signerCount: currentSignerCount,
      signers: currentSigners,
      canReachQuorum: currentMemberCount >= required && currentSignerCount >= required,
    },
    proposed: {
      memberCount: proposedMemberCount,
      signerCount: proposedSignerCount,
      signers: proposedSigners,
      canReachQuorum: canReachQuorumAfter && signerThresholdSatisfiedAfter,
    },
    quorumAfter: {
      threshold: required,
      remainingMembers: proposedMemberCount,
      remainingSigners: proposedSignerCount,
      canReachQuorum: canReachQuorumAfter && signerThresholdSatisfiedAfter,
    },
    allowed,
    blockReason: allowed
      ? null
      : action === 'add' && isMember
        ? 'target_already_member'
        : action === 'remove' && !isMember
          ? 'target_not_member'
          : !canReachQuorumAfter || !signerThresholdSatisfiedAfter
            ? 'quorum_unreachable'
            : 'invalid_action',
  };
}

module.exports = {
  CHANGE_ACTIONS,
  CHANGE_STATUSES,
  buildMembershipChangePreview,
};
