# Availability windows for seasonal produce (#349)

A listing can have an availability window: `available_from` and
`available_until`. Both are optional; a listing with neither is always available.

| State | Meaning | Can be ordered |
| --- | --- | --- |
| `available` | now is inside the window (or there is none) | yes |
| `upcoming` | the window has not opened | only when the listing is a pre-order |
| `ended` | the window has closed | no |

The server computes the state (`utils/availability.js`) and returns it as
`availability_state` on `GET /api/products` and `GET /api/products/:id`.

- **Farmers** set or clear the window per listing in the dashboard
  (**Availability dates**), which calls `PATCH /api/products/:id`. The window must
  end in the future and open before it ends. An empty value clears that end. The
  `product_scheduling` row is kept in step with `available_from`.
- **Marketplace** requests `include_windowed=true`, so upcoming and ended
  listings are returned and labelled (`Opens …`, `Available until …`, `Ended …`).
  Without that parameter the API still returns only listings inside their window.
- **Product detail** shows the state and disables Buy for `ended` listings and for
  `upcoming` listings that are not pre-orders.
- **Orders** are checked on the server (`POST /api/orders`): before the window
  opens, `422 product_not_yet_available` unless the listing is a pre-order; after
  it closes, `410 product_unavailable`. The stock reservation repeats the same
  rule in SQL, so a stale client cannot slip an order through.

# Inventory adjustment ledger (#350)

Every change to `products.quantity` is recorded in the append-only
`inventory_adjustments` table by a database trigger (migration 051), so orders,
returns, restocks, edits and bulk changes are all covered. Each row has the
change (`delta`), the stock after it, a reason and a source (`system` or
`manual`).

- `POST /api/products/:id/adjust-stock` `{ delta, reason }`: manual correction.
  A reason is required, stock cannot go below zero, and only the owning farmer
  can adjust a listing.
- `GET /api/products/:id/adjustments?page&limit`: paginated history, newest
  first, owner only. The dashboard shows it in the **Inventory ledger** panel.
