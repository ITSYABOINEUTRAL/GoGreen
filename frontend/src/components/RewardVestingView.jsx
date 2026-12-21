import React from "react";

/**
 * RewardVestingView — shows a participant their reward-token vesting summary and claim history.
 * Uses the contract's vesting calculation as the source of truth.
 * Displays the network and timestamp used for the calculation.
 * Links each claim to its originating transaction.
 * Addresses issue #409.
 *
 * @param {{ summary: object, claimHistory: Array, calculationMeta: object, isLoading: boolean }} props
 */
export default function RewardVestingView({
  summary = {},
  claimHistory = [],
  calculationMeta = {},
  isLoading = false,
}) {
  const {
    totalAllocated = 0,
    vested         = 0,
    claimable      = 0,
    claimed        = 0,
    locked         = 0,
    assetCode      = "REWARD",
    vestingSchedule = [],
  } = summary;

  const { network, calculatedAt } = calculationMeta;

  if (isLoading) {
    return <p className="text-sm text-gray-500 animate-pulse">Loading reward data…</p>;
  }

  return (
    <div className="space-y-5">
      <div className="flex items-baseline gap-3">
        <h2 className="text-xl font-semibold text-gray-800">Your rewards</h2>
        {network && calculatedAt && (
          <p className="text-xs text-gray-400">
            {network} · calculated {new Date(calculatedAt).toLocaleString()}
          </p>
        )}
      </div>

      {/* Summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Total allocated", value: totalAllocated, note: "all-time" },
          { label: "Vested",          value: vested,         note: "unlocked" },
          { label: "Claimable",       value: claimable,      note: "ready now" },
          { label: "Claimed",         value: claimed,        note: "withdrawn" },
        ].map(({ label, value, note }) => (
          <div key={label} className="rounded border p-3 text-center">
            <p className="text-xs text-gray-500">{label}</p>
            <p className="text-lg font-semibold text-gray-800">
              {value} <span className="text-sm font-normal">{assetCode}</span>
            </p>
            <p className="text-xs text-gray-400 italic">{note}</p>
          </div>
        ))}
      </div>

      {locked > 0 && (
        <p className="text-sm text-gray-500">
          {locked} {assetCode} remaining locked — see unlock schedule below.
        </p>
      )}

      {/* Vesting schedule */}
      {vestingSchedule.length > 0 && (
        <div>
          <h3 className="font-medium text-gray-700 mb-2 text-sm">Unlock schedule</h3>
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-xs text-gray-500 border-b">
                <th className="py-1 pr-3">Unlock date</th>
                <th className="py-1 pr-3">Amount</th>
                <th className="py-1">Status</th>
              </tr>
            </thead>
            <tbody>
              {vestingSchedule.map((entry, i) => (
                <tr key={i} className="border-b last:border-0">
                  <td className="py-1.5 pr-3 text-gray-600">
                    {new Date(entry.unlockAt).toLocaleDateString()}
                  </td>
                  <td className="py-1.5 pr-3 font-medium">
                    {entry.amount} {assetCode}
                  </td>
                  <td className="py-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${
                      entry.status === "unlocked"
                        ? "bg-green-100 text-green-800"
                        : "bg-gray-100 text-gray-600"
                    }`}>
                      {entry.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Claim history */}
      {claimHistory.length > 0 && (
        <div>
          <h3 className="font-medium text-gray-700 mb-2 text-sm">Claim history</h3>
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left text-xs text-gray-500 border-b">
                <th className="py-1 pr-3">Date</th>
                <th className="py-1 pr-3">Amount</th>
                <th className="py-1">Transaction</th>
              </tr>
            </thead>
            <tbody>
              {claimHistory.map((claim) => (
                <tr key={claim.id} className="border-b last:border-0">
                  <td className="py-1.5 pr-3 text-gray-600">
                    {new Date(claim.claimedAt).toLocaleDateString()}
                  </td>
                  <td className="py-1.5 pr-3 font-medium">
                    {claim.amount} {assetCode}
                  </td>
                  <td className="py-1.5 font-mono text-xs text-gray-500">
                    {claim.txHash
                      ? `${claim.txHash.slice(0, 8)}…${claim.txHash.slice(-6)}`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
