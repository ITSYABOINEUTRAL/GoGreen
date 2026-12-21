import React from "react";

/**
 * WalletFiatEstimate — displays a timestamped fiat estimate for a supported wallet asset.
 * Clearly labeled as informational; never implied as a guaranteed exchange rate.
 * Addresses issue #399.
 *
 * @param {{ assetCode: string, balance: number, fiatValue: number|null, fiatCurrency: string, rateTimestamp: string|null, supported: boolean }} props
 */
export default function WalletFiatEstimate({
  assetCode,
  balance,
  fiatValue,
  fiatCurrency = "USD",
  rateTimestamp,
  supported = true,
}) {
  if (!supported || fiatValue == null) return null;

  const formatted = new Intl.NumberFormat("en-US", {
    style:    "currency",
    currency: fiatCurrency,
    maximumFractionDigits: 2,
  }).format(fiatValue);

  const timeLabel = rateTimestamp
    ? new Date(rateTimestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : null;

  return (
    <p className="text-xs text-gray-500 mt-0.5" aria-label={`Estimated fiat value for ${assetCode}`}>
      ≈ {formatted} {fiatCurrency}
      {timeLabel && (
        <span className="ml-1 text-gray-400">(rate at {timeLabel})</span>
      )}
      <span className="ml-1 text-gray-400 italic">— informational only</span>
    </p>
  );
}
