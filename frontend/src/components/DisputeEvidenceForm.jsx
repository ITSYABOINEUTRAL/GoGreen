import React, { useState } from "react";

/**
 * DisputeEvidenceForm — lets an authorized dispute party attach a short statement
 * and private evidence references to an open escrow dispute.
 * Evidence references are stored as hashes or private object keys — never raw URLs.
 * Addresses issue #405.
 *
 * @param {{ disputeId: string, orderId: string, partyRole: "buyer"|"farmer", onSubmit: Function }} props
 */
export default function DisputeEvidenceForm({ disputeId, orderId, partyRole, onSubmit }) {
  const [statement, setStatement]         = useState("");
  const [evidenceRefs, setEvidenceRefs]   = useState("");
  const [submitted, setSubmitted]         = useState(false);
  const [error, setError]                 = useState(null);

  const MAX_STATEMENT_CHARS = 1000;

  function handleSubmit(e) {
    e.preventDefault();
    setError(null);

    if (statement.trim().length < 10) {
      setError("Please provide a statement of at least 10 characters.");
      return;
    }

    const refs = evidenceRefs
      .split(/\r?\n/)
      .map((r) => r.trim())
      .filter(Boolean);

    onSubmit?.({
      disputeId,
      orderId,
      partyRole,
      statement: statement.trim(),
      evidenceRefs: refs,
      submittedAt: new Date().toISOString(),
    });

    setSubmitted(true);
  }

  if (submitted) {
    return (
      <p className="text-green-700 text-sm">
        Your evidence has been submitted and linked to dispute {disputeId}.
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 max-w-lg">
      <h3 className="font-semibold text-gray-800">Submit evidence for dispute {disputeId}</h3>
      <p className="text-xs text-gray-500">
        Order: {orderId} — Role: {partyRole}
      </p>

      <label className="block text-sm">
        <span className="font-medium">Your statement</span>
        <textarea
          value={statement}
          onChange={(e) => setStatement(e.target.value)}
          maxLength={MAX_STATEMENT_CHARS}
          rows={5}
          className="mt-1 block w-full rounded border px-3 py-2 text-sm"
          placeholder="Describe the issue from your perspective…"
          required
        />
        <span className="text-xs text-gray-400">
          {statement.length}/{MAX_STATEMENT_CHARS} characters
        </span>
      </label>

      <label className="block text-sm">
        <span className="font-medium">Evidence references</span>
        <p className="text-xs text-gray-500 mb-1">
          Enter one reference per line (upload token, storage key, or file hash).
          Do not paste direct download links or private URLs.
        </p>
        <textarea
          value={evidenceRefs}
          onChange={(e) => setEvidenceRefs(e.target.value)}
          rows={3}
          className="mt-1 block w-full rounded border px-3 py-2 font-mono text-xs"
          placeholder="sha256:abc123&#10;upload-token-xyz"
        />
      </label>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <button
        type="submit"
        className="rounded bg-green-700 px-4 py-2 text-sm text-white hover:bg-green-800"
      >
        Submit evidence
      </button>
    </form>
  );
}
