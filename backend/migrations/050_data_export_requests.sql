-- Migration: 050_data_export_requests
-- Description: Self-service personal data export jobs (#435)

CREATE TABLE IF NOT EXISTS data_export_requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'pending',
  token_hash    TEXT NOT NULL UNIQUE,
  expires_at    DATETIME NOT NULL,
  payload       TEXT,
  downloaded_at DATETIME,
  created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_data_export_requests_user_id ON data_export_requests(user_id);
