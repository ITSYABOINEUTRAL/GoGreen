/**
 * Stellar account reserve and spendable balance helpers.
 * Addresses issue #391.
 */

/** Base reserve in XLM per sub-entry as of protocol 19. */
const BASE_RESERVE_XLM = 0.5;

/** Minimum base reserve for any account (2 × base reserve). */
const MIN_ACCOUNT_RESERVE_XLM = 1.0;

/**
 * Calculates the minimum balance an account must retain.
 * @param {number} numSubEntries - Number of trustlines, offers, signers, etc.
 * @returns {number} minimum reserve in XLM
 */
export function minReserve(numSubEntries = 0) {
  return MIN_ACCOUNT_RESERVE_XLM + numSubEntries * BASE_RESERVE_XLM;
}

/**
 * Returns the spendable XLM after the minimum reserve and estimated fee.
 * Returns 0 if the account cannot cover the reserve.
 * @param {number} balanceXlm - Current account balance in XLM
 * @param {number} numSubEntries
 * @param {number} feeXlm - Estimated transaction fee (default 0.00001 XLM)
 * @returns {number}
 */
export function spendableBalance(balanceXlm, numSubEntries = 0, feeXlm = 0.00001) {
  const reserved = minReserve(numSubEntries) + feeXlm;
  return Math.max(0, balanceXlm - reserved);
}

/**
 * Returns a human-readable explanation when an operation amount exceeds spendable balance.
 * Returns null when the operation is feasible.
 * @param {number} amount - Amount the user wants to send/spend
 * @param {number} balanceXlm
 * @param {number} numSubEntries
 * @param {number} feeXlm
 * @returns {string|null}
 */
export function reserveWarning(amount, balanceXlm, numSubEntries = 0, feeXlm = 0.00001) {
  const spendable = spendableBalance(balanceXlm, numSubEntries, feeXlm);
  if (amount > spendable) {
    return (
      `Insufficient balance. You can spend up to ${spendable.toFixed(7)} XLM after the ` +
      `${minReserve(numSubEntries)} XLM minimum reserve and ${feeXlm} XLM network fee.`
    );
  }
  return null;
}
