-- Migration: 034_preorders
-- Description: Preorders against planned harvest capacity (issue #368)
-- Preorder commitments are tracked separately from on-hand product stock.

CREATE TABLE IF NOT EXISTS preorders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  farmer_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  harvest_window_start DATE NOT NULL,
  harvest_window_end DATE NOT NULL,
  quantity_cap INTEGER NOT NULL,
  expected_fulfillment_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (farmer_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS preorder_commitments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preorder_id INTEGER NOT NULL,
  buyer_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (preorder_id) REFERENCES preorders(id) ON DELETE CASCADE,
  FOREIGN KEY (buyer_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS preorder_date_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preorder_id INTEGER NOT NULL,
  previous_expected_fulfillment_date DATE NOT NULL,
  new_expected_fulfillment_date DATE NOT NULL,
  reason TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (preorder_id) REFERENCES preorders(id) ON DELETE CASCADE
);

CREATE INDEX idx_preorders_product ON preorders(product_id);
CREATE INDEX idx_preorders_farmer ON preorders(farmer_id);
CREATE INDEX idx_preorder_commitments_preorder ON preorder_commitments(preorder_id);
CREATE INDEX idx_preorder_commitments_buyer ON preorder_commitments(buyer_id);
CREATE INDEX idx_preorder_date_revisions_preorder ON preorder_date_revisions(preorder_id);
