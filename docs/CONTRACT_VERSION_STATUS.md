# Admin contract version status (#412)

`GET /api/v1/admin/contract-versions` gives administrators one read-only view of
the Soroban contracts the backend is configured to use.

The endpoint requires an authenticated administrator. It never reads or returns
signing material.

## Inputs

| Source | Purpose |
| --- | --- |
| `contracts/deploy-manifest.json` | Trusted deployment record: contract name, contract ID, artifact hash, release version, deployment ledger, deployment time |
| `contracts_registry` table | What the backend is configured to use, including the registered `wasm_hash` |
| `contracts/scripts/verification-results.log` | Hash checks written by `contracts/scripts/verify-deployment.sh` |

Override the paths with `DEPLOYMENT_MANIFEST_PATH` and `CONTRACT_VERIFICATION_LOG`
when the files live outside the repository root.

`contracts/deploy-manifest.json` is not committed with real values. Start from
`contracts/deploy-manifest.example.json` and follow
[DEPLOYMENT_MANIFEST.md](./DEPLOYMENT_MANIFEST.md).

## Response

```json
{
  "success": true,
  "data": {
    "network": "testnet",
    "generated_at": "2026-03-02T10:05:00.000Z",
    "stale_after_ms": 604800000,
    "manifest": { "path": "…", "available": true, "reason": null, "updated_at": "…" },
    "verification": { "log_path": "…", "available": true, "records": 4 },
    "contracts": [
      {
        "contract_name": "gogreen-escrow",
        "contract_id": "C…",
        "network": "testnet",
        "release_version": "1.2.0",
        "artifact_hash": { "expected": "sha256:…", "registered": "…", "status": "match" },
        "last_checked_at": "2026-03-02T10:00:00.000Z",
        "last_check_status": "pass",
        "stale": false,
        "warnings": []
      }
    ],
    "unmanaged_contracts": [],
    "warnings": []
  }
}
```

## Rules

- `artifact_hash.status` is `match` when the manifest hash and the registered
  `wasm_hash` are equal after normalising the `sha256:`/`0x` prefix and case.
- `status` is `unknown` when either side has no hash, and `mismatch` otherwise.
- `last_checked_at` comes from the newest verification log line for that contract
  and network. A contract without a log line is reported as `never_checked`.
- A value is `stale` when its last check is older than `CONTRACT_VERSION_STALE_AFTER_MS`
  (default 7 days) or has never run.
- A manifest mismatch adds a warning with a `support_reference`
  (`GG-CONTRACT-VERIFY-<contract>`). Give this reference to support when you
  report the problem.
- Only these manifest fields are returned: `contract_name`, `contract_id`,
  `artifact_hash`, `release_version`, `deployment_ledger`, `deployed_at`.
  Any other field in the file, including secrets, is dropped.

## UI

`frontend/src/components/admin/AdminContractVersionsPanel.jsx` renders the table
inside the admin dashboard. It shows the network, contract ID, release version,
hash status and last check time, and it marks stale rows.

## Tests

- `backend/tests/adminContractVersions.test.js`
- `frontend/src/test/AdminContractVersionsPanel.test.jsx`
