CREATE TABLE IF NOT EXISTS farmer_fulfillment_settings (
 farmer_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 pickup_enabled INTEGER NOT NULL DEFAULT 0,
 delivery_enabled INTEGER NOT NULL DEFAULT 1,
 delivery_fee REAL NOT NULL DEFAULT 0,
 pickup_instructions TEXT
);
