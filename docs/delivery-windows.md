# Delivery windows and slots (#336)

A farmer can publish delivery windows: a start and end, a time zone, an order
cutoff and a capacity. Each delivery takes one slot.

- **Farmers** publish windows in the dashboard (**Your delivery windows**), see who
  booked each one, change its capacity, and close or reopen it. Capacity cannot go
  below the slots taken, and the time is fixed once a buyer has a slot.
- **Buyers** see only windows that start in the future, are before their cutoff and
  have capacity left. Times are shown in the farmer's time zone.
- While a farmer has open windows, full or not, every delivery checkout must name
  one (`409 delivery_window_required`). Pickup needs no slot. Farmers who publish
  no windows are unaffected.

## Reservations

`delivery_slot_reservations` has one row per slot taken, and
`delivery_windows.reserved_count` counts the active ones. Both change in one
transaction that locks the window row, and the counter only goes up while it is
below the capacity, so concurrent checkouts cannot overbook a window.

| Status | Meaning |
| --- | --- |
| `held` | In checkout, for up to 10 minutes and never past the cutoff |
| `pending` | An unpaid order has it (a payment link lasts 30 minutes) |
| `confirmed` | A paid order has it |
| `released`, `expired` | Back in the window: payment failed, order cancelled or refunded, or the hold ran out |

- `POST /api/orders` and `POST /api/bundles/purchase` accept `delivery_window_id`
  and take the slot themselves.
- A cart takes one slot per farm: it calls
  `POST /api/delivery-windows/:id/reservations` first and passes the returned id as
  `delivery_reservation_id` with each of that farm's lines.
- An expired hold is free for others at once. The `delivery-slot-expiry` job tidies
  up the rows every minute.

Subscription, auction and waitlist orders are created by background jobs with no
buyer present to choose a time. They take no slot, so the farmer schedules them by
message.
