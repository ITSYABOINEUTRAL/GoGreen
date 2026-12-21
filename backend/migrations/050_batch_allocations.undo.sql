DROP INDEX IF EXISTS idx_batch_allocations_batch;
DROP TABLE IF EXISTS batch_allocations;
ALTER TABLE products DROP COLUMN batch_tracked;
ALTER TABLE harvest_batches DROP COLUMN quantity;
