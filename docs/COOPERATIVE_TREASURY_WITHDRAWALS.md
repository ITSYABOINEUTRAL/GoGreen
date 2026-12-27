# Cooperative Treasury Withdrawals

Issue #416 requires member approval before a cooperative treasury withdrawal
executes. A single member can create a proposal, but it stays pending until the
configured threshold of distinct active cooperative signers approves the exact
destination, asset, amount and expiration.

## Rules

- A proposal records destination, asset, amount, expiration, a canonical
  proposal hash and its approvals.
- Approvals bind to the canonical proposal hash. Changing destination, asset,
  amount or expiration produces a new hash and clears earlier approvals.
- Only distinct active cooperative signers count toward the threshold. Active
  signers are cooperative members with a Stellar public key. The threshold is
  the cooperative's configured `multisig_threshold` (minimum 1).
- Expired proposals cannot be approved or executed.
- Execution atomically claims a proposal before submitting its payment, so two
  concurrent requests cannot both send funds. An uncertain Horizon response
  keeps the proposal locked with its prepared transaction hash; another execute
  request reconciles that hash before changing the proposal to `executed`.
- Execution requires the threshold of approvals and records the final
  transaction hash, execution time and executor for members.

## On-chain contract

`contracts/cooperative-treasury` implements the same rules in Soroban:

- `init(admin, signers, threshold)` / `set_policy(...)` / `get_policy()`.
- `create_withdrawal(proposer, destination, asset, amount, expires_at_ledger)`.
- `update_withdrawal(caller, id, destination, asset, amount, expires_at_ledger)`
  — recomputes the canonical hash and clears earlier approvals.
- `approve_withdrawal(approver, id)` — only distinct active signers; rejects
  expired proposals and duplicate approvals.
- `approval_count(id)` / `preview_withdrawal(id)` — approval progress and
  execution readiness.
- `execute_withdrawal(executor, id, tx_hash)` — requires threshold and live
  proposal; records `tx_hash` and `executed_ledger`.
- `get_withdrawal(id)`.

## Backend API

Mounted under both `/api` and `/api/v1`:

| Method | Path | Description |
|---|---|---|
| POST | `/cooperatives/:id/withdrawals` | Create a withdrawal proposal |
| GET | `/cooperatives/:id/withdrawals` | List proposals with details, approvals and execution |
| PATCH | `/cooperatives/:id/withdrawals/:proposalId` | Change details; invalidates earlier approvals |
| POST | `/cooperatives/:id/withdrawals/:proposalId/approve` | Active signer approves the exact proposal hash |
| POST | `/cooperatives/:id/withdrawals/:proposalId/execute` | Execute after threshold approvals |

Canonical proposal hash inputs: trimmed destination, upper-case asset,
normalized amount and ISO-8601 expiration, hashed with SHA-256.

Execution currently pays native XLM with the cooperative wallet and records the
returned transaction hash on the proposal. Other assets are rejected with
`unsupported_asset` until their execution path is added.

## Database

Migration `057_cooperative_withdrawals` adds:

- `cooperative_withdrawal_proposals` — details, canonical hash, expiration,
  status, `tx_hash`, `executed_at` and `executed_by`.
- `cooperative_withdrawal_approvals` — one approval per signer per proposal,
  bound to the proposal hash.

## Frontend

`CooperativeWithdrawalsPanel` creates proposals and shows destination, asset,
amount, expiration, status, approval progress, execute readiness and the final
transaction hash. It also lets members change pending proposal details and
explains that earlier approvals were invalidated.
