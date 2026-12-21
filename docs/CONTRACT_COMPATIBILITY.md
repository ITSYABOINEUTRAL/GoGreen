# Contract Interface & Migration Compatibility

This document tracks GoGreen Soroban contract public interfaces, storage changes, and
compatible application versions by release.

## How to use this table

- **Backend version** — the backend release range that can call this contract version.
- **Frontend version** — the frontend release range compatible with this contract version.
- **Breaking** — a ✗ means callers on the previous row must migrate before upgrading.

---

## Escrow Contract

| Contract version | Public methods                                     | Storage changes                          | Backend compat | Frontend compat | Breaking |
|------------------|----------------------------------------------------|------------------------------------------|----------------|-----------------|----------|
| 1.0.0            | `deposit`, `release`, `refund`                     | Initial schema                           | ≥ 1.0.0        | ≥ 1.0.0         | —        |
| 1.1.0            | adds `dispute`, `resolve_dispute`                  | Adds `disputes` map                      | ≥ 1.1.0        | ≥ 1.1.0         | ✗ if using 1.0 clients |
| 1.2.0            | adds `attach_evidence`                             | Adds `evidence` map per dispute ID       | ≥ 1.2.0        | ≥ 1.2.0         | No       |

### Migration notes

**1.0 → 1.1:** `dispute` and `resolve_dispute` are new entry points; existing escrows remain
valid. Clients that do not call these methods need no changes, but should be updated to surface
dispute status to users.

**1.1 → 1.2:** `attach_evidence` is additive. No storage migration required.

---

## Creator Earnings Contract

| Contract version | Public methods                                        | Storage changes                | Backend compat | Frontend compat | Breaking |
|------------------|-------------------------------------------------------|--------------------------------|----------------|-----------------|----------|
| 1.0.0            | `record_credit`, `claim`, `get_balance`               | Initial schema                 | ≥ 1.0.0        | ≥ 1.0.0         | —        |
| 1.1.0            | adds `get_claim_history` (paginated)                  | Adds `claim_log` sequence      | ≥ 1.1.0        | ≥ 1.1.0         | No       |

### Migration notes

**1.0 → 1.1:** `get_claim_history` is a new read-only entry point. No migration required for
existing data. Frontend callers should update to surface claim history to creators.

---

## Adding a new contract version

1. Add a row to the relevant table above.
2. Document any storage schema changes (new keys, renamed keys, removed keys).
3. Mark **Breaking** with ✗ when any existing public method signature changes or storage keys are removed.
4. Add a migration note explaining what callers must do before or after the upgrade.
5. Reference the deployment manifest (`docs/DEPLOYMENT_MANIFEST.md`) for the new contract IDs.
