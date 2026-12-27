# Carbon Offset Contract

Stores verifiable carbon offset records on-chain so farmers can display a carbon
neutrality certificate for a delivered order.

## Build & Deploy

```bash
cd contract/carbon-offset
cargo build --target wasm32-unknown-unknown --release
soroban contract deploy --wasm target/wasm32-unknown-unknown/release/carbon_offset.wasm --network testnet
```

## Initialize

```bash
soroban contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- initialize \
  --admin <PLATFORM_PUBLIC_KEY>
```

## Environment Variables

Add to backend/.env:
```
SOROBAN_CARBON_OFFSET_CONTRACT_ID=<deployed_contract_id>
```

## Usage

After delivery is confirmed, the backend first calls `authorize_offset(order_id,
kg_co2, verifier)` signed by the farmer/verifier, then calls
`record_offset(order_id, kg_co2, verifier)` signed by the platform admin. When
the listing is linked to a reviewed carbon project, the backend calls
`record_project_offset(project_id, order_id, kg_co2, verifier)` instead. That
entrypoint rejects every project status except `Approved`, so a suspended
project cannot accept new offsets. See `docs/carbon-project-review.md`.

Administrators register projects with `submit_project(project_id, owner)` and
change their review status with `review_project(project_id, status, reviewer)`.
`get_project` returns the project, status, reviewer, and review timestamp. The
record call requires that exact verifier approval and rejects zero kilograms.
The returned `offset_paid` field remains false because this contract does not
verify or process an offset payment.

Farm-specific production inputs (production method, packaging, and transport
distance) are stored off-chain and reviewed before use. See
`docs/carbon-production-inputs.md` for the bounded schema, review status, and
the published fallback methodology.

`get_offset` is public and returns `None` when no active record exists; it backs
`GET /api/orders/:id/carbon` without relying on a host error for the normal
not-found case.

## Retirement certificates

After the offset record exists, the platform admin calls
`retire_offset(order_id, project, methodology)`. The contract stores a
`RetirementRecord` (order id, amount copied from the record, project,
methodology, ledger timestamp) and emits `("carbon", "retire", order_id, kg_co2)`.
The record can be retired once. `void_offset` and `amend_offset` clear the
retirement, so a corrected offset must be retired again before a new
certificate can be issued.

```bash
soroban contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source <ADMIN_SECRET_KEY> \
  -- retire_offset \
  --order_id 42 \
  --project Mangoes \
  --methodology carbon-estimate-v1
```

`get_retirement(order_id)` is public and returns the retirement record, or
`None` when the offset is not retired. It backs
`GET /api/certificates/:reference/verify`. An admin can correct a record with `amend_offset` (which also
requires verifier authorization), or call `void_offset` before authorizing and
recording a replacement. Admin instance storage and persistent offset records
have their TTL refreshed, and admin-transfer/upgrade operations emit events.

## Methodology and data sources

Carbon estimates are produced by the backend's versioned methodology
(`backend/src/utils/carbon.js`). The current version, factor table, included
inputs, exclusions, and update date are published in
[`docs/carbon-methodology.md`](../../docs/carbon-methodology.md) and exposed at
`GET /api/carbon/methodology`.

When an order is delivered, the backend stores the methodology version, factor
source, and inputs in `carbon_estimates` before calling this contract. The
on-chain record stores the order id, kilogram amount, verifier, and payment
flag; `GET /api/orders/:id/carbon` joins the on-chain record with the recorded
estimate so callers can see which methodology produced the amount. Older
estimates retain the version that produced them because recorded estimate rows
are immutable and inserts keep the first recorded value for an order.
