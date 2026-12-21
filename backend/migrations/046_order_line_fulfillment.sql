ALTER TABLE orders ADD COLUMN fulfilled_quantity INTEGER NOT NULL DEFAULT 0 CHECK(fulfilled_quantity >= 0);
ALTER TABLE returns ADD COLUMN return_quantity INTEGER NOT NULL DEFAULT 1 CHECK(return_quantity > 0);
