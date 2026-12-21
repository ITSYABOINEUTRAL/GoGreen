import React from "react";

/**
 * EscrowTimeline — shows escrow order progress from deposit through release.
 * Combines order fulfillment events with on-chain state.
 * Pending network observations are labeled separately from confirmed state.
 * Addresses issue #406.
 *
 * @param {{ steps: Array<{ key: string, label: string, status: "complete"|"active"|"pending"|"future", note?: string }>, nextAction?: { actor: string, description: string } }} props
 */
export default function EscrowTimeline({ steps = [], nextAction }) {
  return (
    <div className="space-y-1">
      <h3 className="font-medium text-gray-700 text-sm mb-3">Escrow progress</h3>

      <ol className="relative border-l border-gray-200 pl-5 space-y-4">
        {steps.map((step) => {
          const iconClass =
            step.status === "complete"
              ? "bg-green-500 text-white"
              : step.status === "active"
              ? "bg-green-700 text-white animate-pulse"
              : step.status === "pending"
              ? "bg-yellow-400 text-white"
              : "bg-gray-200 text-gray-400";

          return (
            <li key={step.key} className="relative">
              <span
                className={`absolute -left-7 flex h-5 w-5 items-center justify-center rounded-full text-xs ${iconClass}`}
                aria-hidden="true"
              >
                {step.status === "complete" ? "✓" : step.status === "active" ? "●" : "○"}
              </span>
              <p className={`text-sm font-medium ${step.status === "future" ? "text-gray-400" : "text-gray-800"}`}>
                {step.label}
                {step.status === "pending" && (
                  <span className="ml-2 text-xs text-yellow-600 font-normal">
                    (awaiting network confirmation)
                  </span>
                )}
              </p>
              {step.note && (
                <p className="text-xs text-gray-500 mt-0.5">{step.note}</p>
              )}
            </li>
          );
        })}
      </ol>

      {nextAction && (
        <div className="mt-4 rounded border border-blue-200 bg-blue-50 px-3 py-2 text-sm">
          <strong>Next action ({nextAction.actor}):</strong> {nextAction.description}
        </div>
      )}
    </div>
  );
}
