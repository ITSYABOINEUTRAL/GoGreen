-- #373: Immutable audit history of farmer listing changes.
--
-- Columns:
--   product_id  — listing the change applies to
--   farmer_id   — farm (owner) the listing belongs to, used for authorization
--   actor_id    — user who performed the change
--   action      — short action name, e.g. 'listing_updated'
--   changed     — JSON object of { field: { from, to } } for changed fields
--   created_at  — timestamp of the change

CREATE TABLE IF NOT EXISTS product_listing_audit (
  id         INTEGER  PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER  NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  farmer_id  INTEGER  NOT NULL REFERENCES users(id),
  actor_id   INTEGER  NOT NULL REFERENCES users(id),
  action     TEXT     NOT NULL,
  changed    TEXT     NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_product_listing_audit_product
  ON product_listing_audit(product_id, created_at);

CREATE INDEX IF NOT EXISTS idx_product_listing_audit_farmer
  ON product_listing_audit(farmer_id);
