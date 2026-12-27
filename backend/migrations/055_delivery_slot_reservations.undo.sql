-- reserved_count is left as it is: it still counts the slots taken by live orders.
DROP INDEX IF EXISTS idx_bundle_orders_delivery_reservation;
DROP INDEX IF EXISTS idx_orders_delivery_reservation;
ALTER TABLE bundle_orders DROP COLUMN delivery_reservation_id;
ALTER TABLE bundle_orders DROP COLUMN delivery_window_id;
ALTER TABLE orders DROP COLUMN delivery_reservation_id;
DROP TABLE IF EXISTS delivery_slot_reservations;
