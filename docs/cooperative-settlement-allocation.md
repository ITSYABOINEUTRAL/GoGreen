# Cooperative Settlement Allocations

Issue #419 adds settlement breakdowns that assign cooperative sales proceeds
and fees to the supplying farm for each order line. Routes live in
`backend/src/routes/cooperativeSettlements.js`; integer-cent allocation logic
lives in `backend/src/utils/cooperativeSettlement.js`.

## Data model

- `cooperative_fee_rules` — versioned shared fee rules with `fee_bps`,
  `status`, `threshold_required`, and `effective_from`. Only approved rules are
  used for new settlements.
- `cooperative_fee_rule_approvals` — one approval per member per rule.
- `cooperative_settlements` — cooperative, optional checkout group, settled
  payment amount, and a snapshot of the fee rule id and basis points used.
- `cooperative_settlement_allocations` — one row per order line
  (`UNIQUE (order_id)`) with farm id, gross amount, fee amount, and net amount.

## Allocation rules

Each order line keeps its supplying farm from the immutable order line seller
(`products.farmer_id`) and price snapshot (`orders.total_price`). Fees are
computed in integer cents:

```
grossCents = round(total_price * 100)
feeCents   = floor(grossCents * fee_bps / 10000)
netCents   = grossCents - feeCents
```

The settlement summary groups allocations per farm and reports gross amount,
fees, and net allocation. `totals.netAmount + totals.fees` must equal the
settled payment; `reconciles` is true only when it does.

## Fee rule changes

Proposing a fee rule (`POST /api/cooperatives/:id/fee-rules`) creates a pending
version that needs the cooperative's configured governance threshold of distinct
approvals. Approval records `effective_from`, and every settlement snapshots the
approved rule id and `fee_bps`. Existing settlement rows and allocations are
never updated, so fee changes apply only to future orders.

## Endpoints

- `GET /api/cooperatives/:id/fee-rules`
- `POST /api/cooperatives/:id/fee-rules`
- `POST /api/cooperatives/:id/fee-rules/:ruleId/approve`
- `GET /api/cooperatives/:id/settlements`
- `POST /api/cooperatives/:id/settlements`
- `GET /api/cooperatives/:id/settlements/:settlementId`

Frontend helpers are exposed in `frontend/src/api/client.js`.
