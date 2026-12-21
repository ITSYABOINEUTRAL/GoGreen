CREATE TABLE IF NOT EXISTS saved_marketplace_searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (buyer_id, name)
);
CREATE INDEX IF NOT EXISTS idx_saved_marketplace_searches_buyer ON saved_marketplace_searches(buyer_id, updated_at);
