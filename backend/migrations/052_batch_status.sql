-- Recall / withdrawal state of a harvest batch, shown on the public trace view.
ALTER TABLE harvest_batches ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
