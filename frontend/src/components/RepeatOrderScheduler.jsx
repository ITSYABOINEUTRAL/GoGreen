import React, { useState } from "react";

/**
 * RepeatOrderScheduler — lets a buyer set up, pause, or skip a repeat order schedule
 * created from a past order or current cart.
 * Charges never happen automatically without explicit buyer review.
 * Addresses issue #392.
 *
 * @param {{ orderId: string, schedule: object|null, onSave: Function, onPause: Function, onSkipNext: Function, onCancel: Function }} props
 */
export default function RepeatOrderScheduler({
  orderId,
  schedule = null,
  onSave,
  onPause,
  onSkipNext,
  onCancel,
}) {
  const [frequency, setFrequency] = useState(schedule?.frequency ?? "weekly");
  const [paused, setPaused]       = useState(schedule?.paused ?? false);

  function handleSave(e) {
    e.preventDefault();
    onSave?.({ orderId, frequency, paused: false });
  }

  function handlePause() {
    setPaused(true);
    onPause?.({ orderId });
  }

  function handleResume() {
    setPaused(false);
    onPause?.({ orderId, resume: true });
  }

  return (
    <div className="rounded border p-4 space-y-4 max-w-md">
      <h3 className="font-semibold text-gray-800">Repeat order schedule</h3>

      {schedule ? (
        <div className="space-y-2 text-sm text-gray-700">
          <p>
            Frequency: <strong>{schedule.frequency}</strong>
            {schedule.nextDate && ` — next order: ${schedule.nextDate}`}
          </p>
          <p className="text-xs text-gray-500">
            You will receive a review prompt before each order is placed.
          </p>

          <div className="flex gap-2 flex-wrap">
            {paused ? (
              <button
                onClick={handleResume}
                className="rounded bg-green-700 px-3 py-1.5 text-sm text-white hover:bg-green-800"
              >
                Resume schedule
              </button>
            ) : (
              <button
                onClick={handlePause}
                className="rounded border px-3 py-1.5 text-sm hover:bg-gray-50"
              >
                Pause schedule
              </button>
            )}
            <button
              onClick={() => onSkipNext?.({ orderId })}
              className="rounded border px-3 py-1.5 text-sm hover:bg-gray-50"
            >
              Skip next order
            </button>
            <button
              onClick={() => onCancel?.({ orderId })}
              className="rounded border border-red-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50"
            >
              Cancel schedule
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-3">
          <label className="block text-sm">
            <span className="font-medium">Repeat frequency</span>
            <select
              value={frequency}
              onChange={(e) => setFrequency(e.target.value)}
              className="mt-1 block w-full rounded border px-3 py-2 text-sm"
            >
              <option value="weekly">Weekly</option>
              <option value="biweekly">Every two weeks</option>
              <option value="monthly">Monthly</option>
            </select>
          </label>
          <p className="text-xs text-gray-500">
            You will be asked to review each upcoming order before it is placed.
            No charges occur without your confirmation.
          </p>
          <button
            type="submit"
            className="rounded bg-green-700 px-4 py-2 text-sm text-white hover:bg-green-800"
          >
            Set up repeat order
          </button>
        </form>
      )}
    </div>
  );
}
