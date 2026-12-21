import React, { useState } from "react";

/**
 * PayoutAddressEditor — lets a farm owner update their payout destination.
 * Requires owner re-confirmation and shows affected pending payouts.
 * Addresses issue #395.
 */

/** Basic Stellar public key format check (G…, 56 chars). */
function isValidStellarKey(key) {
  return typeof key === "string" && /^G[A-Z2-7]{55}$/.test(key);
}

/**
 * @param {{ currentAddress: string, pendingPayouts: Array<{id:string, amount:string}>, onSave: Function }} props
 */
export default function PayoutAddressEditor({ currentAddress, pendingPayouts = [], onSave }) {
  const [newAddress, setNewAddress]     = useState("");
  const [confirmed, setConfirmed]       = useState(false);
  const [error, setError]               = useState(null);
  const [submitted, setSubmitted]       = useState(false);

  function handleSubmit(e) {
    e.preventDefault();
    setError(null);

    if (!isValidStellarKey(newAddress)) {
      setError("Please enter a valid Stellar public key (starts with G, 56 characters).");
      return;
    }
    if (newAddress === currentAddress) {
      setError("The new address is the same as the current address.");
      return;
    }
    if (!confirmed) {
      setError("Please confirm that you are the account owner before saving.");
      return;
    }

    onSave?.({ newAddress, confirmedAt: new Date().toISOString() });
    setSubmitted(true);
  }

  if (submitted) {
    return <p className="text-green-700">Payout address updated successfully.</p>;
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <p className="text-sm text-gray-600">Current payout address:</p>
        <code className="break-all text-xs">{currentAddress}</code>
      </div>

      {pendingPayouts.length > 0 && (
        <div className="rounded border border-yellow-400 bg-yellow-50 p-3 text-sm">
          <strong>Affected pending payouts ({pendingPayouts.length}):</strong>
          <ul className="mt-1 list-disc pl-4">
            {pendingPayouts.map((p) => (
              <li key={p.id}>Order {p.id} — {p.amount}</li>
            ))}
          </ul>
          <p className="mt-1 text-yellow-800">
            These payouts will be sent to the new address once the change is confirmed.
          </p>
        </div>
      )}

      <label className="block">
        <span className="text-sm font-medium">New payout address</span>
        <input
          type="text"
          value={newAddress}
          onChange={(e) => setNewAddress(e.target.value.trim())}
          className="mt-1 block w-full rounded border px-3 py-2 font-mono text-sm"
          placeholder="G…"
          required
        />
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        I confirm I am the account owner and authorise this change.
      </label>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <button
        type="submit"
        className="rounded bg-green-700 px-4 py-2 text-white hover:bg-green-800"
      >
        Save new payout address
      </button>
    </form>
  );
}
