DROP TABLE IF EXISTS cooperative_member_permissions;
DROP INDEX IF EXISTS idx_products_cooperative_id;
ALTER TABLE products DROP COLUMN IF EXISTS cooperative_id;
DROP INDEX IF EXISTS idx_cooperatives_storefront_slug;
ALTER TABLE cooperatives DROP COLUMN IF EXISTS storefront_published;
ALTER TABLE cooperatives DROP COLUMN IF EXISTS storefront_description;
ALTER TABLE cooperatives DROP COLUMN IF EXISTS storefront_slug;
