-- Undo: 034_harvest_batch_recalls

ALTER TABLE products DROP COLUMN IF EXISTS recalled_quantity;
DROP INDEX IF EXISTS idx_harvest_batch_recalls_batch;
DROP TABLE IF EXISTS harvest_batch_recalls;
