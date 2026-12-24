-- Migration: 034_product_image_alt_text
-- Description: Add optional accessible alt text to product images (issue #447)
ALTER TABLE product_images ADD COLUMN alt_text TEXT;
