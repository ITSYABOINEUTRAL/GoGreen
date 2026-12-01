CREATE TABLE IF NOT EXISTS product_scheduling (
  product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  available_from TIMESTAMP NOT NULL
);

INSERT INTO product_scheduling (product_id, available_from)
SELECT id, available_from
FROM products
WHERE available_from IS NOT NULL
ON CONFLICT (product_id) DO NOTHING;
