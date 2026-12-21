-- Undo: 034_farmer_issue_policies
DROP TABLE IF EXISTS farmer_issue_policies;
-- SQLite cannot drop columns directly; orders.issue_policy_version and
-- orders.issue_policy_snapshot are kept on rollback.
