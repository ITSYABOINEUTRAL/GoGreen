# Farmer tools

## Harvest calendar (`/harvest-calendar`)

Farmers plan upcoming harvests without affecting what buyers can purchase.

- **A plan** has a crop, an expected date range, an estimated quantity and a
  unit. Plans are stored in `harvest_plans` (migration `046`), separate from
  `products`.
- **Planned quantity is a forecast.** It is never added to `products.quantity`.
  Sellable stock changes only when the farmer **confirms the harvested
  quantity** (`POST /api/harvest-plans/:id/confirm`), and then only on the
  plan's draft listing.
- **Draft listings.** `POST /api/harvest-plans/:id/draft-listing` creates a
  product with quantity 0 and `active = 0`, so it is neither stocked nor
  published. The farmer publishes it from the dashboard. Confirming the
  harvest later sets the draft's quantity to the confirmed amount (it stays
  inactive until published).
- **Edit and cancel.** Plans can be edited (`PATCH`) and cancelled (`DELETE`,
  which keeps the row with status `cancelled`) while they are still
  `planned`. Harvested and cancelled plans are read-only.
- **Filtering.** `GET /api/harvest-plans?from=YYYY-MM-DD&to=YYYY-MM-DD&crop=...`
  returns plans whose date range overlaps `from`..`to` (both inclusive) and
  whose crop contains the text (case-insensitive). Cancelled plans are hidden
  unless `status=cancelled` is requested.

All routes require a farmer account and only ever read or change the caller's
own plans.
