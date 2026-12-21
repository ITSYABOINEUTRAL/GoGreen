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

## Listing performance report (`/listing-report`)

A private report of how each of a farmer's listings is doing over a date
range.

| Metric | Definition |
|---|---|
| Impressions | Times the listing was shown in marketplace results. |
| Views | Times the listing's detail page was opened. |
| Cart additions | Orders placed for the listing. GoGreen has no separate cart, so placing an order is the add-to-cart step. |
| Completed orders | Those orders that were paid (status `paid`, `processing`, `shipped` or `delivered`). |

- **Date range.** `GET /api/listing-report?from=YYYY-MM-DD&to=YYYY-MM-DD`.
  Both days are inclusive and are UTC calendar days (from 00:00:00 on `from` to
  23:59:59 on `to`). The default is the last 30 days; the maximum is one year.
- **Scope and privacy.** Only the signed-in farmer's own listings are
  returned, as counts. No buyer, user or network identifier is returned, and
  the event table (`listing_events`, migration `047`) stores none.
- **No double counting.** The browser sends one random event id per listing
  and type for the session, and the server keeps one row per
  (listing, type, event id). A page refresh, a retried request or a double
  submit stores the event once. Orders are counted from the orders table, so a
  retry cannot add to them.
- **Collection.** `POST /api/listing-events` takes `{ type, events: [{ product_id, event_id }] }`
  (up to 50 events). It is public and anonymous, accepts only existing
  listings and replies `202`.

## Staff roles for farm accounts (`/team`)

A farm owner can invite helpers who sign in with **their own account**.

**Roles** (an invitation carries one or more):

| Role | Allowed |
|---|---|
| `listings` | Create, edit and delete listings, batches, availability calendar entries and harvest plans. |
| `fulfillment` | List the farm's orders and sales and update order status. |
| `reports` | Read-only: sales, farmer analytics and the listing performance report. |

**Owner only, always:** payouts and the wallet, staff and role administration,
account settings and anything not in the table above.

**Invitation lifecycle**
1. The owner creates an invitation with the person's email and roles
   (`POST /api/farm-team/invitations`). The one-time link
   (`/team?token=...`) is returned to the owner; only its hash is stored, and
   no email is sent by the app, so the owner shares it.
2. The invited person signs in with the account that has that email and opens
   the link (`POST /api/farm-team/accept`). A different account is refused.
3. The owner can change roles (`PATCH /api/farm-team/:id`) or remove the
   person or withdraw the invitation (`DELETE /api/farm-team/:id`). Removal
   takes effect on the next request. A removed person can be invited again.

**How permissions are enforced.** Staff send `X-Farm-Id: <owner id>` with each
request. The auth middleware checks that the caller is an **active member** of
that farm and that one of their roles allows that exact method and path
(`backend/src/services/farmAccess.js`). If so, the request runs as the owner's
farmer identity; if not it is refused with `403`. Paths that are not listed
for any role are refused for staff, which is what keeps payouts and
membership administration with the owner. The UI hides what a role cannot do,
but the server decides.

**Activity history.** Every successful change a staff member makes (anything
other than GET) is recorded with the acting staff account, method, path and
time. The owner sees it under *Staff activity* (`GET /api/farm-team/activity`).
At most 25 staff per farm.

## Revenue and order reconciliation (#360)

`GET /api/reconciliation?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Area/City` (add `&format=csv`
for a file). The **Reconciliation** page in the farmer menu shows it with a CSV button.

- **Rows:** one per completed (paid, processing, shipped, delivered) or refunded order of
  your own listings. Pending and failed orders are excluded.
- **Dates:** an order is in the period when its creation time, in the chosen time zone, is
  on a calendar day from `from` to `to`, both included. The zone and range are in the
  response and on the first line of the CSV.
- **Amounts:** gross = order total; fee = the platform fee for that total
  (`PLATFORM_FEE_PERCENT`, 0 if not set); refund = the whole total of a refunded order;
  net = gross - fee - refund. This system records no partial adjustments, so
  `adjustments` is always 0.
- **Payout status:** `refunded`; `in escrow` while escrow is funded; otherwise
  `paid directly`, because the buyer's payment goes straight to the farmer's wallet.
- **Trace:** each row has the order id (linking to the order) and the Stellar transaction hash.
- **Access:** the query is scoped to the signed-in farmer's listings, so another farmer's
  orders can never appear.
