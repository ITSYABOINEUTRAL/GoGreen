-- Migration: 034_product_handling_guidance
-- Description: Add optional structured storage, handling and best-before guidance to products

ALTER TABLE products ADD COLUMN storage_guidance TEXT;
ALTER TABLE products ADD COLUMN handling_guidance TEXT;
ALTER TABLE products ADD COLUMN best_before_guidance TEXT;
