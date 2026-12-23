# Escrow dispute deadline reminders

## Deadline source

The escrow contract records `DisputeOpenedAt` and requires evidence submission
within 48 hours. The application exposes the deadline as
`dispute_opened_at + 48 hours` and reports timestamps in UTC.

When a dispute is filed through the application API, the persisted
`response_deadline_at` is set to 48 hours from the filing time. The escrow
state endpoint derives the deadline from the contract-authoritative
`disputeOpenedUnix` value.

## Reminder intervals

The background reminder job runs every five minutes and sends at:

- 24 hours before the deadline
- 6 hours before the deadline
- 1 hour before the deadline

Only the dispute buyer and the product farmer receive reminders.

## Closure and delivery

Open disputes stop producing reminders when they become `resolved` or
`cancelled`. A dispute reminder delivery is uniquely keyed by dispute,
authorized party, interval, and channel (`push` or `email`). Retry attempts
may reattempt a failed delivery but cannot send a second delivery after a
channel is marked `sent`.
