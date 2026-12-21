/**
 * useWalletAccountGuard — detects wallet account or network changes during checkout
 * and clears stale payment state so the buyer must re-review before submitting.
 * Addresses issue #394.
 *
 * Usage:
 *   const { stale, resetStale } = useWalletAccountGuard(walletAdapter, paymentPreview);
 *   // If stale === true, block submission and show a re-review prompt.
 */
import { useEffect, useRef, useState } from "react";

/**
 * @param {object} walletAdapter - Wallet adapter with .publicKey and .network properties
 *                                 and optional .on("accountChanged") / .on("networkChanged") events.
 * @param {object|null} paymentPreview - The current payment preview. Treated as stale if the
 *                                       account or network changes after it was created.
 * @returns {{ stale: boolean, resetStale: Function }}
 */
export function useWalletAccountGuard(walletAdapter, paymentPreview) {
  const [stale, setStale] = useState(false);

  const previewRef = useRef(paymentPreview);
  useEffect(() => { previewRef.current = paymentPreview; }, [paymentPreview]);

  useEffect(() => {
    if (!walletAdapter) return;

    function markStale() {
      if (previewRef.current) {
        setStale(true);
      }
    }

    // Listen for account or network change events from the wallet adapter.
    walletAdapter.on?.("accountChanged", markStale);
    walletAdapter.on?.("networkChanged", markStale);

    return () => {
      walletAdapter.off?.("accountChanged", markStale);
      walletAdapter.off?.("networkChanged", markStale);
    };
  }, [walletAdapter]);

  function resetStale() {
    setStale(false);
  }

  return { stale, resetStale };
}
