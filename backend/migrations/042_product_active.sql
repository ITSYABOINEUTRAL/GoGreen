-- Add the availability flag used by order reservation and expiration jobs.
ALTER TABLE products ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
