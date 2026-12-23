# Carbon estimate methodology

This document describes the carbon estimate shown on product and order pages
(#421). The estimate is an informed guess. It is **not** a measured value and
**not** a certified offset.

## Method version

Current version: `carbon-estimate-v1`.

The version string lives in `backend/src/utils/carbon.js`
(`METHODOLOGY_VERSION`). Change it whenever a factor or the formula changes.
Every order stores the version that applied when the buyer placed the order.

## Formula

For a quantity `q`, distance `d` (km), and base footprint `b` (kg CO2e per unit):

```
transport_per_unit = d * 0.1 / q
carbon_kg          = (b + transport_per_unit) * q
supermarket_kg     = carbon_kg * 2.5
savings_percent    = clamp(round((supermarket_kg - carbon_kg) / supermarket_kg * 100), 0, 100)
```

- `b` is the product's `carbon_kg_per_unit` when the farmer supplied a
  non-negative value. Otherwise `b` is the category default.
- `d` is the Haversine distance between the buyer's delivery point and the
  farm when both are known.

### Factors

| Input | Value |
| --- | --- |
| Transport | 0.1 kg CO2e per km |
| Supermarket multiplier | 2.5 |
| vegetables | 0.4 kg CO2e per unit |
| fruits | 0.5 kg CO2e per unit |
| grains | 0.6 kg CO2e per unit |
| dairy | 1.2 kg CO2e per unit |
| meat | 5.0 kg CO2e per unit |
| eggs | 1.5 kg CO2e per unit |
| other | 0.8 kg CO2e per unit |

## Missing inputs

`explainCarbonFootprint` (in `backend/src/utils/carbon.js`) returns a
`missingInputs` list. The estimate uses a fallback, and the UI shows the
fallback. It never presents a missing input as a zero without a note.

- `carbon_kg_per_unit`: the farmer gave no figure. The category default is used.
- `category`: the category is not one of the known slugs. The `other` default is used.
- `distance_km`: the distance is unknown or zero. Transport is left out.
- `quantity`: no orderable quantity was supplied. The estimate is zero.

## Snapshots on orders

When a buyer places an order, the backend stores:

| Column | Content |
| --- | --- |
| `carbon_estimate_kg` | the estimated footprint for the order |
| `carbon_methodology_version` | the method version at purchase time |
| `carbon_estimate_inputs` | JSON: `inputs`, `missingInputs`, `supermarketCarbonKg`, `savingsPercent` |
| `carbon_estimated_at` | when the estimate was frozen |

Later factor changes do not change these columns. When the order is marked
delivered, the on-chain carbon offset uses the stored `carbon_estimate_kg`.

The estimate is kept apart from `total_price`, fees and payment records. It
never changes what the buyer pays.

## API

- `GET /api/products/:id/carbon` returns the estimate with `isEstimate`,
  `methodology`, `inputs` and `missingInputs`. Optional `lat` and `lng` add distance.
- `GET /api/orders/:id/carbon-estimate` returns the snapshot stored with the order.
  It is limited to the buyer, the farmer and admins.

## UI

- The product page shows "Estimated", the value, the inputs, the missing inputs
  and a link to `/carbon-methodology`.
- The order list shows the stored snapshot with the same label and link.
- `/carbon-methodology` explains the method and its limits in plain words.
