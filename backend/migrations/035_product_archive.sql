-- Migration: 035_product_archive
-- Description: Add archive state to farmer listings (archived listings are hidden from buyers)
ALTER TABLE products ADD COLUMN archived_at TIMESTAMP;
