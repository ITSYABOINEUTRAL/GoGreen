# Governed Cooperative Membership Changes

Issue #418 adds a proposal and approval workflow for adding or removing
cooperative members so the application membership and treasury signer set stay
in sync. Routes live in `backend/src/routes/cooperativeMembership.js` and the
preview logic is in `backend/src/utils/cooperativeMembership.js`.

## Workflow

1. **Propose** — `POST /api/cooperatives/:id/membership-changes` (admin) with
   `target_user_id` and `action: add | remove`. The response includes a
   before/after preview of members, signers, and whether quorum stays reachable.
2. **Approve** — `POST .../membership-changes/:changeId/approve`. Each current
   member can approve once (`UNIQUE (change_id, approver_id)`). The configured
   governance threshold (`cooperatives.multisig_threshold`) of distinct
   approvals moves the change to `approved`.
3. **Execute** — `POST .../membership-changes/:changeId/execute` (admin) with a
   `ledger_reference`. The service re-checks the preview, applies the membership
   add/remove, records `status = executed` and `effective_ledger`, and returns
   the final membership and signer state.

## Quorum safety

Removing a signer is rejected with `409 quorum_unreachable` if the remaining
signers would fall below the configured threshold. Removing the last admin is
blocked with `last_admin`. The preview shown before approval lists the current
and proposed signer sets and `quorumAfter.canReachQuorum`.

## Data model

- `cooperative_membership_changes` — cooperative, target user, action, proposer,
  status, threshold requirement, effective ledger, timestamps.
- `cooperative_membership_change_approvals` — one approval per member.

Frontend API helpers are exposed in `frontend/src/api/client.js`.
