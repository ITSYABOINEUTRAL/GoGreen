-- Migration: 034_farmer_issue_policies
-- Description: Farmer-configurable order issue-resolution policies, versioned per order

CREATE TABLE IF NOT EXISTS farmer_issue_policies (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  farmer_id          INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  response_window_hours INTEGER NOT NULL DEFAULT 72,
  resolution_options TEXT NOT NULL DEFAULT '["refund","replacement"]',
  version            INTEGER NOT NULL DEFAULT 1,
  updated_at         DATETIME DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE orders ADD COLUMN issue_policy_version INTEGER;
ALTER TABLE orders ADD COLUMN issue_policy_snapshot TEXT;
