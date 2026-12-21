import React, { useState } from "react";

/**
 * CreatorEarningsDashboard — shows a creator their earnings summary and paginated claim history.
 * Distinguishes confirmed from pending amounts.
 * Never exposes another creator's data (data must be pre-filtered to the authenticated creator).
 * Addresses issue #407.
 *
 * @param {{ summary: object, claimHistory: Array, isLoading: boolean, onClaim: Function }} props
 */
export default function CreatorEarningsDashboard({
  summary = {},
  claimHistory = [],
  isLoading = false,
  onClaim,
}) {
  const PAGE_SIZE = 10;
  const [page, setPage] = useState(0);

  const {
    totalEarned  = 0,
    available    = 0,
    claimed      = 0,
    pending      = 0,
    assetCode    = "XLM",
  } = summary;

  const pageItems  = claimHistory.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalPages = Math.ceil(claimHistory.length / PAGE_SIZE);

  if (isLoading) {
    return <p className="text-sm text-gray-500 animate-pulse">Loading earnings…</p>;
  }

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-semibold text-gray-800">Creator earnings</h2>

      {/* Summary cards */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[
          { label: "Total earned",  value: totalEarned, note: "confirmed" },
          { label: "Available",     value: available,   note: "ready to claim" },
          { label: "Claimed",       value: claimed,     note: "withdrawn" },
          { label: "Pending",       value: pending,     note: "awaiting confirmation" },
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

      {available > 0 && (
        <button
          onClick={() => onClaim?.({ amount: available })}
          className="rounded bg-green-700 px-4 py-2 text-sm text-white hover:bg-green-800"
        >
          Claim {available} {assetCode}
        </button>
      )}

      {/* Claim history */}
      <div>
        <h3 className="font-medium text-gray-700 mb-2">Claim history</h3>
        {claimHistory.length === 0 ? (
          <p className="text-sm text-gray-500">No claims yet.</p>
        ) : (
          <>
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left text-xs text-gray-500 border-b">
                  <th className="py-1 pr-3">Date</th>
                  <th className="py-1 pr-3">Amount</th>
                  <th className="py-1 pr-3">Source activity</th>
                  <th className="py-1">Status</th>
                </tr>
              </thead>
              <tbody>
                {pageItems.map((item) => (
                  <tr key={item.id} className="border-b last:border-0">
                    <td className="py-1.5 pr-3 text-gray-600">
                      {new Date(item.claimedAt).toLocaleDateString()}
                    </td>
                    <td className="py-1.5 pr-3 font-medium">
                      {item.amount} {assetCode}
                    </td>
                    <td className="py-1.5 pr-3 text-gray-600">{item.sourceRef ?? "—"}</td>
                    <td className="py-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-xs font-medium ${
                          item.status === "confirmed"
                            ? "bg-green-100 text-green-800"
                            : "bg-yellow-100 text-yellow-800"
                        }`}
                      >
                        {item.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {totalPages > 1 && (
              <div className="flex gap-2 mt-3 text-sm">
                <button
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="px-2 py-1 rounded border disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="py-1 text-gray-500">
                  Page {page + 1} of {totalPages}
                </span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={page === totalPages - 1}
                  className="px-2 py-1 rounded border disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
