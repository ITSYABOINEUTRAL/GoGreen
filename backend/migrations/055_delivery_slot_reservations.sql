-- #336: one row per delivery slot taken from a window.
--   held      a checkout is holding the slot until expires_at
--   pending   an unpaid order has the slot; the order's outcome settles it
--   confirmed a paid order has the slot
--   released / expired: the slot went back to the window
-- delivery_windows.reserved_count always equals the held + pending + confirmed rows.
CREATE TABLE IF NOT EXISTS delivery_slot_reservations (
  id TEXT PRIMARY KEY,
  window_id INTEGER NOT NULL REFERENCES delivery_windows(id) ON DELETE CASCADE,
  buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'held' CHECK(status IN ('held','pending','confirmed','released','expired')),
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_delivery_slots_window ON delivery_slot_reservations(window_id, status);
CREATE INDEX IF NOT EXISTS idx_delivery_slots_expiry ON delivery_slot_reservations(status, expires_at);

ALTER TABLE orders ADD COLUMN delivery_reservation_id TEXT;
ALTER TABLE bundle_orders ADD COLUMN delivery_window_id INTEGER;
ALTER TABLE bundle_orders ADD COLUMN delivery_reservation_id TEXT;
CREATE INDEX IF NOT EXISTS idx_orders_delivery_reservation ON orders(delivery_reservation_id);
CREATE INDEX IF NOT EXISTS idx_bundle_orders_delivery_reservation ON bundle_orders(delivery_reservation_id);

-- Orders placed before this table existed took one slot each.
INSERT INTO delivery_slot_reservations (id, window_id, buyer_id, status, expires_at)
SELECT 'order-' || o.id, o.delivery_window_id, o.buyer_id,
       CASE WHEN o.buyer_cancelled = 1 OR o.escrow_status = 'refunded'
              OR o.status IN ('failed', 'payment_failed', 'cancelled', 'refunded') THEN 'released'
            WHEN o.status = 'pending' THEN 'pending'
            ELSE 'confirmed' END,
       CURRENT_TIMESTAMP
FROM orders o WHERE o.delivery_window_id IS NOT NULL;
UPDATE orders SET delivery_reservation_id = 'order-' || id WHERE delivery_window_id IS NOT NULL;
UPDATE delivery_windows SET reserved_count = (
  SELECT COUNT(*) FROM delivery_slot_reservations r
  WHERE r.window_id = delivery_windows.id AND r.status IN ('held', 'pending', 'confirmed'));
