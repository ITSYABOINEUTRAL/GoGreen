# Carbon production inputs

This document defines the bounded schema that farmers use to supply optional
production inputs for carbon estimates. It also defines the fallback
methodology that buyers see when a value is missing or declined.

## Input schema

A submission belongs to one farm (`farmer_id`) and can belong to one listing
(`product_id`). A listing-level record replaces the farm-level record for that
listing.

| Field | Unit | Allowed values | Notes |
| --- | --- | --- | --- |
| `production_method` | multiplier | `open_field` (1.0), `greenhouse` (1.35), `hydroponic` (1.6), `regenerative` (0.75), `organic` (0.9) | Applied to the category base factor. |
| `packaging` | kg CO2e per unit | `none` (0), `compostable` (0.02), `paper` (0.03), `recycled_plastic` (0.05), `plastic` (0.08) | Added to the base factor. |
| `transport_distance_km` | km | Whole number from 0 to 20000 | Uses 0.1 kg CO2e per km, divided by the ordered quantity. |
| `evidence_url` | URL | `https` only, at most 500 characters, no credentials | Reviewed by an administrator; not shown to buyers. |
| `declined` | boolean | `true` or `false` | `true` removes all values and forces the fallback method. |

A submission must include at least one value, or set `declined` to `true`.

## Review status

Each record has a review status:

- `pending` — submitted or changed by the farmer, not yet reviewed.
- `verified` — an administrator accepted the evidence.
- `rejected` — an administrator rejected the evidence.

Only `verified` values are used in a published estimate. `pending` and
`rejected` values are kept for the review workflow but do not change the
estimate. A farmer edit returns the record to `pending`.

Reviewer notes are private. Buyers see the review status and the per-factor
source (`verified` or `default`), but not the note or the evidence URL.

## Fallback methodology (`category_default_v1`)

When a factor is missing, declined, pending, or rejected, the estimate uses the
published category defaults from `backend/src/utils/carbon.js`:

| Category | kg CO2e per unit |
| --- | --- |
| vegetables | 0.4 |
| fruits | 0.5 |
| grains | 0.6 |
| dairy | 1.2 |
| meat | 5.0 |
| eggs | 1.5 |
| other | 0.8 |

The defaults are a fallback, not a claim about the farm. The published response
labels them as `default` so buyers can tell them apart from verified farm data.

## API

| Method | Path | Who | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/carbon-inputs` | Farmer | List your farm and listing inputs. |
| `PUT` | `/api/carbon-inputs` | Farmer | Create or replace an input record. |
| `GET` | `/api/admin/carbon-inputs?status=` | Admin | Inspect submissions and evidence. |
| `PATCH` | `/api/admin/carbon-inputs/:id/review` | Admin | Verify or reject a submission. |
| `GET` | `/api/products/:id/carbon` | Public | Estimate with per-factor source labels. |

The `GET /api/products/:id/carbon` response includes `factors`,
`dataQuality` (`verified`, `partial`, or `default`), `reviewStatus`,
`verifiedFarmData`, and `fallbackMethodology`.

## Reference verification

To check the published defaults and range limits:

```bash
cd backend
npx jest src/__tests__/carbon.test.js src/__tests__/carbonInputs.test.js tests/carbonInputs.test.js
```
