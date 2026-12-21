DROP INDEX IF EXISTS idx_inventory_reservation_expiry;
DROP TABLE IF EXISTS inventory_reservation_items;
DROP TABLE IF EXISTS inventory_reservations;
DROP TABLE IF EXISTS buyer_cart_items;
DROP INDEX IF EXISTS idx_orders_checkout_group;
ALTER TABLE orders DROP COLUMN checkout_group_id;
