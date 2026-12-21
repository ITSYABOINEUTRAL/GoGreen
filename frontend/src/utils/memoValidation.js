/**
 * Memo validation helpers for Stellar payments.
 * Some destination accounts (exchanges, custodians) require a memo to identify the recipient.
 * Addresses issue #397.
 */

/**
 * Destination metadata shape:
 * { requiresMemo: boolean, memoType?: "id"|"text"|"hash", memoHint?: string }
 */

/**
 * Validates memo presence and format for a destination that requires one.
 * @param {object} destinationMeta
 * @param {string|null} memoValue
 * @returns {{ valid: boolean, warning: string|null }}
 */
export function validateMemo(destinationMeta, memoValue) {
  if (!destinationMeta?.requiresMemo) return { valid: true, warning: null };

  if (!memoValue || memoValue.trim() === "") {
    return {
      valid: false,
      warning:
        "This destination requires a memo to identify your account. " +
        "Sending without a memo may result in lost funds.",
    };
  }

  const { memoType } = destinationMeta;

  if (memoType === "id") {
    if (!/^\d+$/.test(memoValue.trim())) {
      return {
        valid: false,
        warning: "This destination requires a numeric memo ID (digits only).",
      };
    }
  }

  if (memoType === "text" && memoValue.length > 28) {
    return {
      valid: false,
      warning: "Memo text must be 28 characters or fewer for Stellar text memos.",
    };
  }

  return { valid: true, warning: null };
}

/**
 * Returns a hint string for the memo input field based on destination metadata.
 * @param {object} destinationMeta
 * @returns {string}
 */
export function getMemoHint(destinationMeta) {
  if (!destinationMeta?.requiresMemo) return "";
  if (destinationMeta.memoHint) return destinationMeta.memoHint;
  if (destinationMeta.memoType === "id") return "Enter your numeric account ID";
  return "Enter the required memo for this destination";
}
