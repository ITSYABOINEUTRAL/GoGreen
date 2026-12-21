#!/usr/bin/env bash
# preflight.sh — Read-only Soroban deployment preflight report.
# Validates network, manifest, artifact hash, and admin config before any transaction.
# Addresses issue #403.
# Usage: ./preflight.sh [--network testnet|mainnet] [--manifest path/to/manifest.json]

set -euo pipefail

NETWORK="${GOGREEN_NETWORK:-testnet}"
MANIFEST="${GOGREEN_MANIFEST:-contracts/deploy-manifest.json}"

# Parse flags
while [[ $# -gt 0 ]]; do
  case "$1" in
    --network)  NETWORK="$2"; shift 2 ;;
    --manifest) MANIFEST="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

echo "============================================"
echo " GoGreen Soroban Deployment Preflight Report"
echo "============================================"
echo ""
echo "Network  : $NETWORK"
echo "Manifest : $MANIFEST"
echo ""

# 1. Validate network value
if [[ "$NETWORK" != "testnet" && "$NETWORK" != "mainnet" ]]; then
  echo "ERROR: --network must be testnet or mainnet." >&2
  exit 2
fi

# 2. Check manifest exists
if [[ ! -f "$MANIFEST" ]]; then
  echo "ERROR: Deployment manifest not found at $MANIFEST" >&2
  echo "Create contracts/deploy-manifest.json before deploying." >&2
  exit 2
fi

echo "[OK] Manifest file found."

# 3. Parse manifest fields (requires jq)
if ! command -v jq &>/dev/null; then
  echo "ERROR: jq is required for manifest parsing." >&2
  exit 2
fi

CONTRACT_ID=$(jq -r --arg net "$NETWORK" '.[$net].contract_id // empty' "$MANIFEST")
ARTIFACT_HASH=$(jq -r --arg net "$NETWORK" '.[$net].artifact_hash // empty' "$MANIFEST")
RELEASE_VERSION=$(jq -r --arg net "$NETWORK" '.[$net].release_version // empty' "$MANIFEST")
ADMIN=$(jq -r --arg net "$NETWORK" '.[$net].admin // empty' "$MANIFEST")

if [[ -z "$CONTRACT_ID" ]]; then
  echo "ERROR: manifest missing contract_id for network $NETWORK" >&2; exit 2
fi
if [[ -z "$ARTIFACT_HASH" ]]; then
  echo "ERROR: manifest missing artifact_hash for network $NETWORK" >&2; exit 2
fi
if [[ -z "$RELEASE_VERSION" ]]; then
  echo "ERROR: manifest missing release_version for network $NETWORK" >&2; exit 2
fi

echo "[OK] Manifest fields present."
echo ""
echo "Contract ID     : $CONTRACT_ID"
echo "Release version : $RELEASE_VERSION"
echo "Admin account   : ${ADMIN:0:8}…[REDACTED]"   # redact most of the key
echo "Artifact hash   : $ARTIFACT_HASH"
echo ""

# 4. Locate built artifact and compare hash
WASM_PATH="contracts/target/wasm32-unknown-unknown/release/gogreen_escrow.wasm"
if [[ -f "$WASM_PATH" ]]; then
  ACTUAL_HASH=$(sha256sum "$WASM_PATH" | awk "{print \$1}")
  if [[ "$ACTUAL_HASH" == "$ARTIFACT_HASH" ]]; then
    echo "[OK] Artifact hash matches manifest."
  else
    echo "MISMATCH: Artifact hash does not match manifest."
    echo "  Expected : $ARTIFACT_HASH"
    echo "  Actual   : $ACTUAL_HASH"
    echo "Rebuild from the tagged source revision before deploying." >&2
    exit 2
  fi
else
  echo "[SKIP] Built artifact not found at $WASM_PATH — skipping hash check."
fi

echo ""
echo "Preflight complete. No transactions were submitted."
echo "Review the report above before running the deploy command."
