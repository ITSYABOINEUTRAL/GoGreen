# Soroban Deployment Manifest

This document describes the deployment manifest format used by GoGreen Soroban contracts
and contains the per-network deployment records.

## Manifest file

The canonical machine-readable manifest lives at `contracts/deploy-manifest.json`.
Each top-level key is a network name (`testnet` or `mainnet`).

```json
{
  "testnet": {
    "contract_name":    "gogreen-escrow",
    "contract_id":      "CEXAMPLE_TESTNET_CONTRACT_ID",
    "artifact_hash":    "sha256:abc123...",
    "release_version":  "1.2.0",
    "deployment_ledger": 12345678,
    "deployed_at":      "2026-03-01T10:00:00Z"
  },
  "mainnet": {
    "contract_name":    "gogreen-escrow",
    "contract_id":      "CEXAMPLE_MAINNET_CONTRACT_ID",
    "artifact_hash":    "sha256:def456...",
    "release_version":  "1.2.0",
    "deployment_ledger": 55566677,
    "deployed_at":      "2026-03-15T14:30:00Z"
  }
}
```

## Field descriptions

| Field               | Description                                                      |
|---------------------|------------------------------------------------------------------|
| `contract_name`     | Human-readable contract name matching the Cargo package name     |
| `contract_id`       | On-chain Stellar contract address                                |
| `artifact_hash`     | SHA-256 of the `.wasm` artifact (`sha256:hex`)                   |
| `release_version`   | Semver release that produced this artifact                       |
| `deployment_ledger` | Stellar ledger sequence at time of deployment                    |
| `deployed_at`       | ISO-8601 UTC timestamp of deployment transaction                 |

## Updating the manifest

After a successful deployment:

1. Run `contracts/scripts/verify-deployment.sh` to confirm the on-chain hash matches.
2. Update `contracts/deploy-manifest.json` with the new contract ID, artifact hash,
   version, ledger, and timestamp.
3. Commit the manifest update in the same PR as the release tag.

## Verification

Use `contracts/scripts/verify-deployment.sh` to compare the on-chain contract hash
against the `artifact_hash` recorded here.

Use `contracts/scripts/preflight.sh` to validate a manifest before deploying.
