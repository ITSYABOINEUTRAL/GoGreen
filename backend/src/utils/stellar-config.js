// Shared Stellar network configuration for account/key-derivation utilities.
// Kept separate from stellar.js so key-management code (stellar-accounts.js)
// does not need to pull in the full payments/escrow module surface.
const StellarSdk = require('@stellar/stellar-sdk');
const logger = require('../logger');

const STELLAR_NETWORK = (process.env.STELLAR_NETWORK || 'testnet').toLowerCase();

if (!['testnet', 'mainnet'].includes(STELLAR_NETWORK)) {
  throw new Error(`Invalid STELLAR_NETWORK "${STELLAR_NETWORK}". Must be "testnet" or "mainnet".`);
}

const isTestnet = STELLAR_NETWORK === 'testnet';

if (STELLAR_NETWORK === 'mainnet' && process.env.STELLAR_MAINNET_CONFIRMED !== 'true') {
  throw new Error(
    'Mainnet use requires STELLAR_MAINNET_CONFIRMED=true in your environment. ' +
      'This guard prevents accidental real-fund transactions.'
  );
}

// Testnet faucet (Friendbot). The destination is fixed to the canonical testnet
// Friendbot endpoint and can never be overridden by user-supplied input.
const TESTNET_FRIENDBOT_URL = 'https://friendbot.stellar.org';

// The faucet is only available when the server is explicitly configured for
// Stellar testnet AND the faucet has not been disabled.
const testnetFaucetEnabled =
  isTestnet && String(process.env.STELLAR_TESTNET_FAUCET_ENABLED || 'true').toLowerCase() !== 'false';

if (!isTestnet && String(process.env.STELLAR_TESTNET_FAUCET_ENABLED || '').toLowerCase() === 'true') {
  throw new Error(
    '[stellar-config] STELLAR_TESTNET_FAUCET_ENABLED=true is not allowed on mainnet. ' +
      'Disable the testnet faucet in production.'
  );
}

const horizonUrl =
  process.env.STELLAR_HORIZON_URL ||
  (isTestnet ? 'https://horizon-testnet.stellar.org' : 'https://horizon.stellar.org');

const sorobanRpcUrl =
  process.env.SOROBAN_RPC_URL ||
  (isTestnet ? 'https://soroban-testnet.stellar.org' : 'https://soroban.stellar.org');
const networkPassphrase = isTestnet ? StellarSdk.Networks.TESTNET : StellarSdk.Networks.PUBLIC;

function normalizeServerUrlCompat(serverInstance) {
  if (serverInstance && serverInstance.serverURL && typeof serverInstance.serverURL.href === 'function') {
    serverInstance.serverURL.href = String(serverInstance.serverURL.href());
  }
  return serverInstance;
}

const server = normalizeServerUrlCompat(new StellarSdk.Horizon.Server(horizonUrl));
const sorobanServer = normalizeServerUrlCompat(new StellarSdk.SorobanRpc.Server(sorobanRpcUrl));

// Required Soroban/escrow environment variables. Missing values cause cryptic
// runtime failures at the contract call site, so we validate them at startup.
// Variable names match backend/src/config.js (the typed config layer).
const REQUIRED_STELLAR_VARS = [
  'SOROBAN_ESCROW_CONTRACT_ID',
  'SOROBAN_XLM_TOKEN_CONTRACT_ID',
];

const OPTIONAL_STELLAR_VARS = ['REWARD_TOKEN_CONTRACT_ID', 'REWARD_TOKEN_ADMIN_SECRET'];

function validateStellarConfig() {
  const network = isTestnet ? 'testnet' : 'mainnet';
  logger.info(`[stellar-config] Validating Stellar config for ${network} (${networkPassphrase})`);

  const resolved = {
    SOROBAN_RPC_URL: sorobanRpcUrl,
    SOROBAN_ESCROW_CONTRACT_ID: process.env.SOROBAN_ESCROW_CONTRACT_ID,
    SOROBAN_XLM_TOKEN_CONTRACT_ID: process.env.SOROBAN_XLM_TOKEN_CONTRACT_ID,
  };

  const missing = REQUIRED_STELLAR_VARS.filter((name) => !resolved[name]);
  if (missing.length > 0) {
    throw new Error(
      `[stellar-config] Missing required Stellar/Soroban environment variable(s): ${missing.join(', ')}. ` +
        `Detected network: ${network}. Copy backend/.env.example to backend/.env and set these values.`
    );
  }

  for (const name of OPTIONAL_STELLAR_VARS) {
    if (!process.env[name]) {
      logger.warn(`[stellar-config] Optional variable ${name} is not set; related features are disabled.`);
    }
  }

  return { network, networkPassphrase };
}

// #382 — per-network allowlist of accepted payment assets (code + issuer).
// Only assets listed here may be used to settle a marketplace order.
const USDC_ISSUERS = {
  testnet: process.env.USDC_TESTNET_ISSUER || 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  mainnet: process.env.USDC_MAINNET_ISSUER || 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
};

const ACCEPTED_ASSETS = {
  testnet: [{ code: 'USDC', issuer: USDC_ISSUERS.testnet }],
  mainnet: [{ code: 'USDC', issuer: USDC_ISSUERS.mainnet }],
};

function getAcceptedAssets(network = STELLAR_NETWORK) {
  return ACCEPTED_ASSETS[network] || [];
}

/**
 * Returns the allowlisted asset for the active network, or null when the
 * requested code/issuer pair is not approved for settlement.
 */
function resolveAcceptedAsset(assetCode, assetIssuer, network = STELLAR_NETWORK) {
  if (!assetCode) return null;
  const code = String(assetCode).toUpperCase();
  const issuer = assetIssuer ? String(assetIssuer) : null;
  return (
    getAcceptedAssets(network).find((a) => a.code === code && a.issuer === issuer) || null
  );
}

module.exports = {
  StellarSdk,
  STELLAR_NETWORK,
  TESTNET_FRIENDBOT_URL,
  testnetFaucetEnabled,
  isTestnet,
  horizonUrl,
  sorobanRpcUrl,
  networkPassphrase,
  server,
  sorobanServer,
  validateStellarConfig,
  USDC_ISSUERS,
  ACCEPTED_ASSETS,
  getAcceptedAssets,
  resolveAcceptedAsset,
};
