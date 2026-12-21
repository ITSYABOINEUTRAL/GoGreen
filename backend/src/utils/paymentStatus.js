/**
 * Authoritative Stellar payment lifecycle for an order.
 *
 * States:
 *   awaiting_signature — order is pending and no transaction has been submitted yet
 *   submitted          — a transaction hash exists but the ledger has not confirmed it
 *   confirmed          — the configured network's transaction result confirmed the payment
 *   failed             — the payment failed or expired; `reason` explains what to do next
 *
 * The state is derived from persisted order columns only, so refreshing order
 * details can never regress a confirmed payment back to pending.
 */

const STATES = {
  AWAITING_SIGNATURE: 'awaiting_signature',
  SUBMITTED: 'submitted',
  CONFIRMED: 'confirmed',
  FAILED: 'failed',
};

const NEXT_STEPS = {
  [STATES.AWAITING_SIGNATURE]: 'Open your wallet and sign the payment transaction to continue.',
  [STATES.SUBMITTED]: 'Payment submitted. Waiting for the Stellar network to confirm it — no action needed.',
  [STATES.CONFIRMED]: 'Payment confirmed on the Stellar network. No further action needed.',
  [STATES.FAILED]: 'Payment did not complete. Retry the payment or cancel the order.',
};

function derivePaymentStatus(order) {
  if (!order) return null;

  const status = order.status;
  const txHash = order.stellar_tx_hash || null;
  const updatedAt =
    order.payment_updated_at ||
    order.stellar_confirmed_at ||
    order.updated_at ||
    order.created_at ||
    null;

  let state;
  let reason = null;

  if (status === 'paid' || status === 'completed' || order.stellar_confirmed_at) {
    state = STATES.CONFIRMED;
  } else if (status === 'failed' || status === 'cancelled' || status === 'expired') {
    state = STATES.FAILED;
    reason = order.payment_failure_reason || order.failure_reason || null;
  } else if (txHash) {
    state = STATES.SUBMITTED;
  } else {
    state = STATES.AWAITING_SIGNATURE;
  }

  return {
    state,
    tx_hash: txHash,
    updated_at: updatedAt,
    next_step: NEXT_STEPS[state],
    reason,
  };
}

module.exports = { derivePaymentStatus, PAYMENT_STATES: STATES };
