# Cooperative Proposals and Voting History

Issue #417 adds a member-only read model for cooperative proposals and votes.
Routes are mounted under `/api/cooperatives` and live in
`backend/src/routes/cooperativeProposals.js`. The pure status/quorum derivation
is in `backend/src/utils/cooperativeProposals.js`.

## Data model

- `cooperative_proposals` — title, description, type, payload, proposer,
  `status`, `quorum_required`, `approval_threshold_bps`, `final_outcome`,
  `ledger_reference`, `expires_at`, `decided_at`, `executed_at`.
- `cooperative_proposal_votes` — one vote per member per proposal
  (`UNIQUE (proposal_id, voter_id)`), `vote` is `for` or `against`.

## Statuses and filtering

`GET /api/cooperatives/:id/proposals?status=<status>` accepts:

`pending`, `approved`, `rejected`, `expired`, `executed`.

Stored expired proposals are swept on list requests. Approved or rejected
proposals are derived when quorum and the approval threshold are met, and
executed proposals keep their final outcome and ledger reference.

## Quorum

Quorum progress counts distinct voters who are current members of the
cooperative only. Duplicate rows and votes from removed or non-member accounts
are ignored. A proposal is approved when quorum is reached, the approval share
reaches `approval_threshold_bps`, and `for` votes exceed `against` votes.

## Access control

Every proposal route requires authentication and current cooperative
membership. Non-members receive `403 forbidden` before any proposal or vote
details are read. Public cooperative profile lookups (`?farmer_id=`) do not
expose proposal data.

## Ledger references

Completed proposals expose `finalOutcome` and `ledgerReference`. Members submit
`ledger_reference` (or `tx_hash`) when finalizing a vote or executing an approved
proposal; this records the verified transaction/ledger reference for the
decision.

## Endpoints

- `GET /api/cooperatives/:id/proposals?status=`
- `POST /api/cooperatives/:id/proposals`
- `GET /api/cooperatives/:id/proposals/:proposalId`
- `POST /api/cooperatives/:id/proposals/:proposalId/vote`
- `POST /api/cooperatives/:id/proposals/:proposalId/execute`

Frontend helpers are exposed in `frontend/src/api/client.js`.
