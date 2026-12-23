# Cooperative Treasury Governance

Issue #415 adds a guided way for authorized cooperative members to define the
signer set and approval threshold for shared treasury actions.

## Rules

- A policy has at least one signer and no duplicate signers.
- `threshold` must satisfy `1 <= threshold <= signer_count`.
- A policy with an empty signer set or a threshold above the signer count is
  rejected, because it cannot meet its own threshold or recover.
- Only an authorized cooperative governance action can change the policy: the
  caller must be a cooperative admin and, when a policy already exists, must be
  in the current signer set.
- Every change is recorded in `cooperative_governance_history`.

## On-chain contract

`contracts/cooperative-governance` implements the same policy rules in Soroban:

- `init(admin, signers, threshold)` — set the first policy.
- `get_policy()` — current signers, threshold and effective ledger.
- `preview_policy(signers, threshold)` — signer count, required approvals,
  effective ledger (`current_ledger + 1`), validity and reason code.
- `update_policy(caller, signers, threshold)` — authorized change that appends
  to on-chain history and emits `("coop_gov", "policy")`.
- `get_history()` — auditable policy changes, oldest first.
- `is_signer(address)` — membership check against the current policy.

## Backend API

Mounted under both `/api` and `/api/v1`:

| Method | Path | Description |
|---|---|---|
| GET | `/cooperatives/:id/governance` | Current policy and preview |
| POST | `/cooperatives/:id/governance/preview` | Preview a proposed policy |
| PUT | `/cooperatives/:id/governance` | Update policy (authorized admin) |
| GET | `/cooperatives/:id/governance/history` | Auditable change history |

All endpoints require an authenticated cooperative member. Signers may be
cooperative member IDs or their Stellar public keys, and must match an active
cooperative member.

The preview returns `signer_count`, `required_approvals`,
`effective_ledger` (current ledger + 1), `valid`, and `errors`.

## Database

Migration `056_cooperative_governance` adds:

- `cooperative_governance_policies` — current signers, threshold, effective
  ledger and last editor per cooperative.
- `cooperative_governance_history` — every change with old/new signers,
  thresholds and effective ledger.

## Frontend

`CooperativeGovernancePanel` shows the current policy, accepts a signer list
and threshold, previews signer count, required approvals and effective ledger,
blocks saving invalid policies, and lists the governance history.
