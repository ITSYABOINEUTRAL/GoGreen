ALTER TABLE orders ADD COLUMN checkout_group_id TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_checkout_group
  ON orders (buyer_id, checkout_group_id);

CREATE TABLE IF NOT EXISTS buyer_cart_items (
  buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (buyer_id, product_id)
);

CREATE TABLE IF NOT EXISTS inventory_reservations (
  id TEXT PRIMARY KEY,
  buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory_reservation_items (
  reservation_id TEXT NOT NULL REFERENCES inventory_reservations(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'released', 'expired')),
  PRIMARY KEY (reservation_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_inventory_reservation_expiry
  ON inventory_reservation_items (status, reservation_id);
