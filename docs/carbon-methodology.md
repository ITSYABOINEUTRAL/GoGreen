# Carbon Calculation Methodology

This document publishes the calculation rules and emission factors used by
GoGreen carbon footprint estimates. Each estimate records the methodology
version, the factor source, and the inputs that produced it so the result can
be understood and reproduced later.

- **Current methodology version:** `1.1.0`
- **Last factor update:** 2026-12-27
- **Implementation:** `backend/src/utils/carbon.js`
- **Stored estimate schema:** `backend/migrations/055_carbon_estimate_methodology.sqlite` / `.postgres`
- **API metadata:** `GET /api/carbon/methodology`

## Formula

For an order line with quantity `Q`, distance `D` (km), base factor `B` per
unit, verified production multiplier `M`, and verified packaging factor `P`:

```
basePerUnit      = (B * M) + P
transportPerUnit = (D * 0.1) / Q        (0 when D or Q is 0)
carbonKg         = (basePerUnit + transportPerUnit) * Q
supermarketKg    = carbonKg * 2.5
savingsPercent   = clamp(round((supermarketKg - carbonKg) / supermarketKg * 100), 0, 100)
```

`B` is the farmer-supplied `carbon_kg_per_unit` when it is a finite
non-negative number. Otherwise `B` is the category default below. `M` and `P`
come from administrator-verified farm inputs; missing, pending, rejected, or
declined inputs use `M = 1` and `P = 0`. A verified transport distance replaces
the optional farm-to-buyer distance.

## Emission factors (version 1.1.0)

| Category   | Default kg CO2 per unit | Source                            |
|------------|-------------------------|-----------------------------------|
| vegetables | 0.4                     | GoGreen category factor table     |
| fruits     | 0.5                     | GoGreen category factor table     |
| grains     | 0.6                     | GoGreen category factor table     |
| dairy      | 1.2                     | GoGreen category factor table     |
| meat       | 5.0                     | GoGreen category factor table     |
| eggs       | 1.5                     | GoGreen category factor table     |
| other      | 0.8                     | GoGreen category factor table     |

| Factor                    | Value | Source                                      |
|---------------------------|-------|---------------------------------------------|
| Transport per km per unit | 0.1   | GoGreen transport factor                    |
| Supermarket baseline      | 2.5x  | GoGreen supermarket baseline multiplier     |
| Farmer-supplied value     | n/a   | Listing `products.carbon_kg_per_unit`       |

| Verified production method | Multiplier |
|----------------------------|------------|
| Open field                 | 1.00       |
| Greenhouse                 | 1.35       |
| Hydroponic                 | 1.60       |
| Regenerative               | 0.75       |
| Organic                    | 0.90       |

| Verified packaging | kg CO2e per unit |
|--------------------|------------------|
| None               | 0.00             |
| Compostable        | 0.02             |
| Paper              | 0.03             |
| Recycled plastic   | 0.05             |
| Plastic            | 0.08             |

## Included inputs

- Product category.
- Optional farmer-supplied `carbon_kg_per_unit` for the listing.
- Administrator-verified production method and packaging (optional).
- Ordered quantity.
- Verified farm transport distance, or optional farm-to-buyer distance in
  kilometres (Haversine distance when buyer coordinates are supplied).
- Category and transport emission factors.
- Supermarket comparison multiplier.

## Exclusions

- Packaging materials beyond the listed package-type factors.
- Cold-chain and storage energy.
- Last-mile transport beyond the farm-to-buyer distance.
- Land-use change and lifecycle emissions.
- Offset purchases or verification fees.

## Recorded estimates and version retention

When an order is marked `delivered`, the backend stores a `carbon_estimates`
row with the estimate, `methodology_version`, `factor_source`, and an
`inputs_json` snapshot. Inserts use `ON CONFLICT (order_id) DO NOTHING`, so an
existing estimate keeps the methodology version that produced it even after
newer factor tables are published. The on-chain carbon offset certificate
(`contract/carbon-offset`) binds the order id, kilogram amount, and verifier;
the versioned calculation metadata is retrieved through
`GET /api/orders/:id/carbon`.

## Version history

### 1.0.0 — 2026-12-18

- Initial published methodology.
- Adds methodology version, factor source, and input metadata to every estimate.
- Persists the methodology version with each recorded order estimate.
- **Migration/comparison note:** This version is the baseline. No previously
  recorded estimates existed before versioning, so no recalculated comparison
  is required. All estimates recorded from this release forward reference
  `1.0.0`.

### 1.1.0 — 2026-12-27

- Adds administrator-verified production method and packaging factors, plus
  verified transport distance, to product and delivered-order estimates.
- Pending, rejected, and declined inputs continue to use the prior defaults.
- **Migration/comparison note:** Existing `carbon_estimates` rows stay at
  `1.0.0`; new estimates record `1.1.0` and include the verified inputs used.
  Estimates without verified farm inputs retain the same numeric formula as
  `1.0.0`.

## Changing factors

A factor change requires all of the following:

1. Bump `METHODOLOGY_VERSION` and `METHODOLOGY_UPDATED_AT` in
   `backend/src/utils/carbon.js`.
2. Add the new factor values and sources to this document under a new
   version-history entry.
3. Add a migration or comparison note that explains the difference from the
   previous version and, when practical, the expected change to estimates.
4. Do not rewrite existing `carbon_estimates` rows. Previously recorded
   estimates must keep the version that produced them.
