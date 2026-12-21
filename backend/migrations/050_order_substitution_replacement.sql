ALTER TABLE orders ADD COLUMN substitution_product_id INTEGER REFERENCES products(id);
