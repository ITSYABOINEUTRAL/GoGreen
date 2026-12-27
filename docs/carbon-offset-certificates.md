# Carbon offset retirement certificates

A completed order can produce a downloadable certificate that shows its carbon
offset was assigned and retired for that purchase (#422). The certificate lets
someone outside the buyer account check the record.

## Rules

1. A certificate is issued only after the order is `delivered` **and** the
   offset record is confirmed on-chain.
2. The record must be retired. If it is not, the backend calls
   `retire_offset(order_id, project, methodology)` signed by the platform admin.
   The contract allows one retirement per record.
3. One certificate per order. A second request returns the first certificate.
4. Public fields hold no buyer data: no name, email, address, price or payment
   reference.

## Contract

`contract/carbon-offset/src/lib.rs`:

| Entry point | Auth | Effect |
| --- | --- | --- |
| `retire_offset(order_id, project, methodology)` | platform admin | stores a `RetirementRecord`, emits `("carbon", "retire", order_id, kg_co2)` |
| `get_retirement(order_id)` | public read | returns `Option<RetirementRecord>` |

`RetirementRecord` holds `order_id`, `kg_co2` (copied from the offset record),
`project`, `methodology` and `retired_at` (ledger timestamp).

`void_offset` and `amend_offset` remove the retirement record, so a corrected
offset must be retired again before a new certificate can be issued.

## Backend

- `backend/src/services/carbonCertificate.js` builds, stores and verifies
  certificates.
  - The reference is random: `GGC-` plus 16 hex characters. It does not contain
    the order id.
  - `content_hash` is a SHA-256 over the reference, project, amount, method
    version, retirement transaction and retirement time.
- `backend/migrations/056_carbon_offset_certificates` adds the
  `carbon_offset_certificates` table: one row per order, with a unique reference.
- `POST /api/orders/:id/carbon-certificate` issues the certificate. It is
  limited to the buyer, the farmer and admins. Errors:
  - `403 forbidden`
  - `409 order_not_delivered`
  - `409 offset_not_confirmed`
  - `409 offset_not_retired`
- `GET /api/certificates/:reference` returns the public certificate. No login.
- `GET /api/certificates/:reference/file` downloads it as a text file. No login.
- `GET /api/certificates/:reference/verify` reads the contract record and checks:
  content hash, retirement on-chain, amount, method version. No login.

## Environment

```bash
SOROBAN_CARBON_OFFSET_CONTRACT_ID=<deployed_contract_id>
CARBON_OFFSET_ADMIN_SECRET=<platform_admin_secret>
FRONTEND_URL=https://app.example.com
```

## Limit

The retirement transaction hash is stored when this backend performs the
retirement. If a previous attempt retired the record and then failed before
storing the certificate, the stored value is `on-chain`. The verification
endpoint still checks the contract record, so the certificate stays verifiable.
