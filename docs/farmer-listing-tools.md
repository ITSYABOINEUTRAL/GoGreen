# Farmer listing tools

## Buyer preview (#353)

The Add New Product form has a **Preview as a buyer** button. It shows the draft
as a marketplace card or as the detail page, at a mobile (375px) or desktop
(900px) width. The preview only reads the form values. It makes no API call, so
nothing is saved or published. **List product** still posts the form to
`POST /api/products`, so the server applies the same validation as before.

## Bulk edit of stock and status (#354)

The dashboard has a **Bulk edit stock and status** panel. Select listings, then
choose a stock change (`set` a quantity, or `adjust` by a signed amount), a
status change (`active` or `paused`), or both. **Review changes** calls
`POST /api/products/bulk-edit` with `dry_run: true`; the server returns the
outcome for every listing and nothing is written. **Confirm** repeats the call
without `dry_run`.

Rules, applied per listing:

- A listing that is not found or not yours is reported and left alone.
- Stock cannot go below zero or above 1,000,000. An adjustment is checked again
  in the `UPDATE` itself, so a concurrent order cannot push it below zero.
- A listing past its best-before date cannot be reactivated until the date is
  edited.
- A paused listing is hidden from the public product list and cannot be
  ordered (orders already required `active`).
- One request edits at most 100 listings. An invalid row never blocks the others.

Each saved listing writes its new quantity and a `listing_history` row in one
transaction. Read the history with `GET /api/products/history` (optional
`product_id` and `limit`).

## Harvest batch allocations (#355)

A batch can record how many units it yielded (`harvest_batches.quantity`, set
when the batch is created or with `PATCH /api/batches/:id/quantity`). A farmer
then sets aside units of it for a listing:

| Call | Purpose |
| --- | --- |
| `GET /api/batch-allocations?product_id=N` | allocations and the listing's sellable quantity |
| `PUT /api/batch-allocations` | `{ product_id, batch_id, quantity }`: create or resize an allocation |
| `DELETE /api/batch-allocations/:productId/:batchId` | release the unsold units |

Rules:

- The listing and the batch must both belong to the caller.
- An allocation cannot exceed the batch's unallocated quantity (`quantity` minus
  everything allocated to any listing) and cannot be lowered below what was sold.
- The listing's sellable quantity from batches is the sum of
  `quantity - sold_quantity` over its allocations. `GET /api/products/:id`
  returns it as `batch_sellable_quantity`, or `null` for a listing with no
  allocations.
- When a listing has allocations, an order cannot exceed that sellable quantity
  (`409 batch_stock_exceeded`). A listing without allocations behaves as before.
- A unit reserved by an order is taken from the oldest batch first. When stock is restored
  after a failed order, units go back to the newest batch first. Sold units stay
  on the allocation, so releasing a batch keeps the link for traceability.
