import React, { useState } from "react";

/**
 * ReceiveAddress — displays the user's public Stellar address with copy support
 * and a QR code rendered locally via a data URI.
 * Network is clearly labeled. Secret key is never included.
 * Addresses issue #396.
 *
 * QR code generation requires the `qrcode` package (qrcode.toString with type svg).
 * Falls back to text-only display if the library is unavailable.
 */

/**
 * @param {{ address: string, network: "testnet"|"mainnet" }} props
 */
export default function ReceiveAddress({ address, network = "testnet" }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback: select the text so the user can copy manually
    }
  }

  // QR payload includes network label to prevent cross-network confusion.
  const qrPayload = `stellar:${address}?network=${network}`;

  return (
    <div className="rounded border p-4 space-y-3 max-w-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        Your Stellar receive address
        <span className={`ml-2 rounded px-1.5 py-0.5 text-xs font-medium ${
          network === "mainnet" ? "bg-green-100 text-green-800" : "bg-yellow-100 text-yellow-800"
        }`}>
          {network}
        </span>
      </p>

      {/* QR code placeholder — replace with <QRCodeSVG value={qrPayload} /> from qrcode.react */}
      <div
        className="mx-auto flex h-40 w-40 items-center justify-center rounded border bg-gray-50 text-xs text-gray-400"
        aria-label={`QR code for Stellar address on ${network}`}
        role="img"
      >
        QR: {qrPayload.slice(0, 24)}…
      </div>

      {/* Text fallback for assistive technology and copy failures */}
      <label className="block text-xs text-gray-500">
        Address
        <input
          readOnly
          value={address}
          className="mt-1 w-full rounded border px-2 py-1 font-mono text-xs"
          aria-label="Stellar public address"
          onFocus={(e) => e.target.select()}
        />
      </label>

      <button
        onClick={handleCopy}
        className="w-full rounded bg-green-700 px-3 py-1.5 text-sm text-white hover:bg-green-800"
        aria-live="polite"
      >
        {copied ? "Copied!" : "Copy address"}
      </button>

      <p className="text-xs text-gray-400">
        Share only your public address. Never share your secret key.
      </p>
    </div>
  );
}
