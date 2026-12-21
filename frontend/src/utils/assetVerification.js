/**
 * Stellar asset issuer verification helpers.
 * Validates asset code and issuer against the GoGreen approved-issuer allowlist.
 * Addresses issue #390.
 */

/** Network-specific approved issuers. Keys are asset codes, values are sets of allowed issuers. */
const APPROVED_ISSUERS = {
  testnet: {
    USDC: new Set(["GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"]),
    XLM:  new Set(["native"]),
  },
  mainnet: {
    USDC: new Set(["GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"]),
    XLM:  new Set(["native"]),
  },
};

/**
 * Returns whether the given asset is on the GoGreen approved list for the current network.
 * @param {string} code  - e.g. "USDC"
 * @param {string} issuer - Stellar public key or "native"
 * @param {"testnet"|"mainnet"} network
 * @returns {boolean}
 */
export function isApprovedAsset(code, issuer, network = "testnet") {
  const list = APPROVED_ISSUERS[network] ?? APPROVED_ISSUERS.testnet;
  return list[code]?.has(issuer) ?? false;
}

/**
 * Returns a human-readable warning when an asset is not on the approved list.
 * Returns null when the asset is approved.
 * Shows the full issuer key so the buyer can compare it themselves.
 */
export function getIssuerWarning(code, issuer, network = "testnet") {
  if (isApprovedAsset(code, issuer, network)) return null;
  return (
    `${code} (issuer: ${issuer}) is not a GoGreen-approved asset on ${network}. ` +
    "Verify the issuer before proceeding or contact support."
  );
}
