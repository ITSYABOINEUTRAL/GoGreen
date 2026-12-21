CREATE TABLE IF NOT EXISTS product_price_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  target_price REAL NOT NULL CHECK(target_price > 0),
  active INTEGER NOT NULL DEFAULT 1,
  last_notified_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(buyer_id, product_id)
);
CREATE TABLE IF NOT EXISTS delivery_windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  farmer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  capacity INTEGER NOT NULL CHECK(capacity > 0),
  cutoff_at DATETIME NOT NULL,
  reserved_count INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_delivery_windows_farmer_time ON delivery_windows(farmer_id, starts_at);
ALTER TABLE orders ADD COLUMN substitution_policy TEXT NOT NULL DEFAULT 'none';
ALTER TABLE orders ADD COLUMN fulfillment_method TEXT NOT NULL DEFAULT 'delivery';
ALTER TABLE orders ADD COLUMN delivery_fee REAL NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN delivery_window_id INTEGER REFERENCES delivery_windows(id);
