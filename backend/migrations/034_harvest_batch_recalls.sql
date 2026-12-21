-- Migration: 034_harvest_batch_recalls
-- Harvest-batch recall workflow: recall records, recalled quantity tracking

CREATE TABLE IF NOT EXISTS harvest_batch_recalls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id      INTEGER NOT NULL REFERENCES harvest_batches(id) ON DELETE CASCADE,
  farmer_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason        TEXT NOT NULL,
  recalled_qty  INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'confirmed',
  created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_harvest_batch_recalls_batch ON harvest_batch_recalls(batch_id);

ALTER TABLE products ADD COLUMN recalled_quantity INTEGER NOT NULL DEFAULT 0;
