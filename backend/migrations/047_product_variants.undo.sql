ALTER TABLE orders DROP COLUMN variant_unit_price;
ALTER TABLE orders DROP COLUMN variant_name_snapshot;
ALTER TABLE orders DROP COLUMN product_variant_id;
DROP INDEX IF EXISTS idx_product_variants_product;
DROP TABLE IF EXISTS product_variants;
