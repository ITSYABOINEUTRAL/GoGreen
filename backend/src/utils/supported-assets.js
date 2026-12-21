const config = require('../config');

/**
 * Single source of truth for marketplace-supported Stellar assets.
 * Used both for wallet display and for payment validation so the asset
 * identity (code + issuer) can never drift between the two.
 */

const NETWORK_ASSET_ALLOWLIST = {
  mainnet: [
    { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
    { code: 'AQUA', issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA' },
  ],
  testnet: [
    { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
  ],
};

function currentNetwork() {
  const net = String(config.stellarNetwork || 'testnet').toLowerCase();
  return net === 'mainnet' || net === 'public' ? 'mainnet' : 'testnet';
}

/**
 * Returns the configured allowlist for the active network, including the
 * reward token when an issuer is configured.
 * @returns {{ code: string, issuer: string }[]}
 */
function getSupportedAssets() {
  const list = [...(NETWORK_ASSET_ALLOWLIST[currentNetwork()] || [])];
  if (config.rewardTokenIssuer) {
    list.push({ code: config.rewardTokenCode, issuer: config.rewardTokenIssuer });
  }
  return list;
}

/**
 * Canonical asset identity string, e.g. `USDC:GISSUER`.
 * @param {{ code?: string, issuer?: string|null }} asset
 * @returns {string}
 */
function assetIdentity(asset) {
  if (!asset || !asset.code) return '';
  return `${asset.code}:${asset.issuer || ''}`;
}

/**
 * Finds the allowlisted asset matching the given code/issuer, or null.
 * @param {string} code
 * @param {string} [issuer]
 * @returns {{ code: string, issuer: string }|null}
 */
function findSupportedAsset(code, issuer) {
  if (!code) return null;
  const wanted = assetIdentity({ code, issuer });
  return getSupportedAssets().find((a) => assetIdentity(a) === wanted) || null;
}

module.exports = {
  NETWORK_ASSET_ALLOWLIST,
  getSupportedAssets,
  assetIdentity,
  findSupportedAsset,
};
