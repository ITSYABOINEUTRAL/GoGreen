/**
 * Maps Stellar payment error codes to user-friendly messages and recovery actions.
 * Extends the existing stellarErrors.js boundary.
 * Addresses issue #393.
 */

/**
 * Map of Stellar result codes to recovery guidance.
 * Keys follow the Stellar SDK tx_failed / op_* naming convention.
 */
const RECOVERY_MAP = {
  tx_insufficient_balance: {
    message: "Your account does not have enough XLM to complete this payment.",
    action:  "Add funds to your wallet and try again.",
  },
  op_no_trust: {
    message: "Your account has not established a trustline for this asset.",
    action:  "Add a trustline for the asset in your wallet settings, then retry.",
  },
  op_no_destination: {
    message: "The destination account does not exist on the Stellar network.",
    action:  "Check the destination address. The recipient may need to create their account first.",
  },
  op_underfunded: {
    message: "Insufficient balance for this operation after the minimum reserve.",
    action:  "Add more XLM to cover the reserve and fee, then retry.",
  },
  tx_too_late: {
    message: "The transaction expired before it was confirmed.",
    action:  "Retry the payment. No funds were deducted.",
  },
  tx_bad_seq: {
    message: "Transaction sequence mismatch — another transaction may have completed first.",
    action:  "Refresh the page and retry.",
  },
};

const GENERIC = {
  message: "An unexpected payment error occurred.",
  action:  "Retry in a moment. If the problem continues, contact support and quote your order reference.",
};

/**
 * Returns a { message, action } object for a given Stellar result code.
 * Unknown codes receive the safe generic response.
 * @param {string} resultCode - e.g. "op_no_trust"
 * @returns {{ message: string, action: string }}
 */
export function getPaymentErrorGuidance(resultCode) {
  return RECOVERY_MAP[resultCode] ?? GENERIC;
}
