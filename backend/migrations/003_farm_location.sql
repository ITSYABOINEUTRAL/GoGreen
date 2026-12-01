-- Migration: 003_farm_location
-- Description: Add farm location fields to users table

ALTER TABLE users ADD COLUMN latitude REAL;
ALTER TABLE users ADD COLUMN longitude REAL;
ALTER TABLE users ADD COLUMN farm_address TEXT;
