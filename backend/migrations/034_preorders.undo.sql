-- Undo: 034_preorders

DROP INDEX IF EXISTS idx_preorder_date_revisions_preorder;
DROP INDEX IF EXISTS idx_preorder_commitments_buyer;
DROP INDEX IF EXISTS idx_preorder_commitments_preorder;
DROP INDEX IF EXISTS idx_preorders_farmer;
DROP INDEX IF EXISTS idx_preorders_product;
DROP TABLE IF EXISTS preorder_date_revisions;
DROP TABLE IF EXISTS preorder_commitments;
DROP TABLE IF EXISTS preorders;
