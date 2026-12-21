/**
 * usePaymentStatusNotifier — polls payment status and shows an in-app notification
 * when a payment remains pending beyond the configured interval or transitions to a
 * state that needs buyer action.
 * Notifications are idempotent — the same (paymentId, status) pair fires at most once.
 * Addresses issue #398.
 *
 * @param {object} options
 * @param {string} options.paymentId - Unique payment attempt identifier
 * @param {Function} options.fetchStatus - Async function returning { status, orderId }
 * @param {Function} options.onNotify - Called with { paymentId, status, orderId, message }
 * @param {number}  [options.pollIntervalMs=15000]
 * @param {number}  [options.pendingTimeoutMs=60000] - Notify after this many ms still pending
 */
import { useEffect, useRef } from "react";

const ACTION_STATUSES = new Set(["failed", "expired", "action_required"]);

export function usePaymentStatusNotifier({
  paymentId,
  fetchStatus,
  onNotify,
  pollIntervalMs = 15_000,
  pendingTimeoutMs = 60_000,
}) {
  const fired      = useRef(new Set());
  const startedAt  = useRef(Date.now());
  const intervalId = useRef(null);

  useEffect(() => {
    if (!paymentId || !fetchStatus) return;

    fired.current.clear();
    startedAt.current = Date.now();

    async function check() {
      let result;
      try {
        result = await fetchStatus(paymentId);
      } catch {
        return; // network error — keep polling
      }

      const { status, orderId } = result ?? {};
      const key = `${paymentId}:${status}`;

      if (fired.current.has(key)) return;

      if (ACTION_STATUSES.has(status)) {
        fired.current.add(key);
        onNotify?.({
          paymentId,
          status,
          orderId,
          message: `Your payment needs attention (${status}). View your order for details.`,
        });
      } else if (
        status === "pending" &&
        Date.now() - startedAt.current >= pendingTimeoutMs &&
        !fired.current.has(`${paymentId}:pending_timeout`)
      ) {
        fired.current.add(`${paymentId}:pending_timeout`);
        onNotify?.({
          paymentId,
          status: "pending",
          orderId,
          message: "Your payment is still being confirmed. We will update you when it clears.",
        });
      }
    }

    intervalId.current = setInterval(check, pollIntervalMs);
    check(); // immediate first check

    return () => clearInterval(intervalId.current);
  }, [paymentId, fetchStatus, onNotify, pollIntervalMs, pendingTimeoutMs]);
}
