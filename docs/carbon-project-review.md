# Carbon offset project review

Carbon offset projects must be reviewed before buyers rely on them. This
document defines the review states, the evidence checklist, the API, and the
offset gating rules.

## Review states

| Status | Meaning | Accepts new offsets |
| --- | --- | --- |
| `submitted` | Farmer submitted the project; not reviewed yet. | No |
| `changes_requested` | Reviewer asked for more evidence or corrected details. | No |
| `approved` | Reviewer accepted the project and the evidence. | Yes |
| `suspended` | Reviewer suspended the project after approval, for example because evidence became invalid. | No |
| `rejected` | Reviewer rejected the project. | No |

Only `approved` projects can record new offset records. The rule is enforced in
two places:

1. The backend checks the linked project before it calls the contract.
2. `record_project_offset` in `contract/carbon-offset` panics with
   `project is not approved` for every other status.

## Evidence checklist

A submission includes:

| Field | Required | Notes |
| --- | --- | --- |
| `name` | Yes | 3–120 characters. |
| `description` | Yes | 20–2000 characters. |
| `methodology` | Yes | 3–80 characters, for example `agroforestry_v1`. |
| `location` | No | At most 200 characters. |
| `estimated_kg_co2` | No | Greater than 0 and at most 1000000000. |
| `evidence_refs` | No | Up to 10 HTTPS URLs. Visible to reviewers only. |
| `product_id` | No | A listing owned by the farmer. At most one project per listing. |

Reviewer-only evidence references are never returned by the public project
view. Reviewers see them in the admin detail response and in the admin panel.

## Decisions

| Decision | New status | Buyer-visible rationale |
| --- | --- | --- |
| `approve` | `approved` | Optional |
| `request_changes` | `changes_requested` | Required |
| `suspend` | `suspended` | Required |
| `reject` | `rejected` | Required |

Every decision writes an immutable row to `carbon_project_reviews` with the
reviewer, previous status, new status, public rationale, private notes, and
timestamp. The same action writes an `admin_audit_log` entry.

## API

| Method | Path | Who | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/carbon-projects` | Farmer | List your projects. |
| `POST` | `/api/carbon-projects` | Farmer | Submit a project for review. |
| `GET` | `/api/carbon-projects/:id` | Public | Buyer-visible project details and review history. |
| `GET` | `/api/admin/carbon-projects?status=` | Admin | Review queue. |
| `GET` | `/api/admin/carbon-projects/:id` | Admin | Details, private evidence, and decision history. |
| `POST` | `/api/admin/carbon-projects/:id/review` | Admin | Record a decision. |

The public endpoint returns the project only after its first review. A
`submitted` project is visible only to its owner and to administrators.

## Contract entrypoints

| Function | Who | Purpose |
| --- | --- | --- |
| `submit_project(project_id, owner)` | Project owner | Register a project on-chain with `Pending` status. |
| `review_project(project_id, status, reviewer)` | Platform admin | Record a review status on-chain. |
| `get_project(project_id)` | Public | Read the review record. |
| `record_project_offset(project_id, order_id, kg_co2, verifier)` | Platform admin | Record an offset only when the project is `Approved`. |

The existing `record_offset` entrypoint stays in place for listings that do not
have a linked project.

## Verification

```bash
cd backend
npx jest --forceExit src/__tests__/carbonProjects.test.js tests/carbonProjects.test.js
cd ../contract/carbon-offset
cargo test
```
