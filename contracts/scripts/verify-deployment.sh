#!/usr/bin/env bash
# verify-deployment.sh — Compare on-chain Soroban contract hash to release artifact hash.
# Reports mismatches as a non-zero exit status.
# Addresses issue #400.
#
# Usage: ./verify-deployment.sh [--network testnet|mainnet] [--manifest path/to/manifest.json]

set -euo pipefail

NETWORK="${GOGREEN_NETWORK:-testnet}"
MANIFEST="${GOGREEN_MANIFEST:-contracts/deploy-manifest.json}"
RESULTS_LOG="contracts/scripts/verification-results.log"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --network)  NETWORK="$2"; shift 2 ;;
    --manifest) MANIFEST="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

echo "================================================"
echo " GoGreen Soroban Contract Verification"
echo "================================================"
echo "Network  : $NETWORK"
echo "Manifest : $MANIFEST"
echo ""

if [[ ! -f "$MANIFEST" ]]; then
  echo "ERROR: Manifest not found at $MANIFEST" >&2; exit 2
fi

if ! command -v jq &>/dev/null; then
  echo "ERROR: jq is required." >&2; exit 2
fi

CONTRACT_ID=$(jq -r --arg net "$NETWORK" '.[$net].contract_id // empty' "$MANIFEST")
EXPECTED_HASH=$(jq -r --arg net "$NETWORK" '.[$net].artifact_hash // empty' "$MANIFEST")
RELEASE_VERSION=$(jq -r --arg net "$NETWORK" '.[$net].release_version // empty' "$MANIFEST")

if [[ -z "$CONTRACT_ID" || -z "$EXPECTED_HASH" ]]; then
  echo "ERROR: Manifest missing contract_id or artifact_hash for $NETWORK." >&2; exit 2
fi

echo "Contract ID      : $CONTRACT_ID"
echo "Release version  : $RELEASE_VERSION"
echo "Expected hash    : $EXPECTED_HASH"
echo ""

# Fetch on-chain wasm hash using Stellar CLI (soroban contract info)
if ! command -v stellar &>/dev/null && ! command -v soroban &>/dev/null; then
  echo "SKIP: stellar/soroban CLI not found — cannot fetch on-chain hash."
  echo "Install the Stellar CLI to enable on-chain verification."
  exit 0
fi

CLI_CMD=$(command -v stellar 2>/dev/null || command -v soroban)
ONCHAIN_HASH=$(
  "$CLI_CMD" contract info     --network "$NETWORK"     --id "$CONTRACT_ID"     --output json 2>/dev/null   | jq -r '.wasm_hash // empty'
) || true

if [[ -z "$ONCHAIN_HASH" ]]; then
  echo "ERROR: Could not retrieve on-chain hash for contract $CONTRACT_ID on $NETWORK." >&2
  exit 2
fi

echo "On-chain hash    : $ONCHAIN_HASH"
echo ""

TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

if [[ "$ONCHAIN_HASH" == "$EXPECTED_HASH" ]]; then
  echo "PASS: On-chain hash matches release artifact."
  echo "$TIMESTAMP network=$NETWORK contract=$CONTRACT_ID version=$RELEASE_VERSION status=PASS" >> "$RESULTS_LOG"
  exit 0
else
  echo "FAIL: Hash mismatch!"
  echo "  Expected : $EXPECTED_HASH"
  echo "  On-chain : $ONCHAIN_HASH"
  echo "$TIMESTAMP network=$NETWORK contract=$CONTRACT_ID version=$RELEASE_VERSION status=FAIL" >> "$RESULTS_LOG"
  exit 1
fi
