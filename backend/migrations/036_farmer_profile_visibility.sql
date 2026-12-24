-- Migration: 036_farmer_profile_visibility
-- Description: Per-field disclosure flags for optional farmer profile contact/location fields
ALTER TABLE users ADD COLUMN show_location BOOLEAN DEFAULT 1;
ALTER TABLE users ADD COLUMN show_farm_address BOOLEAN DEFAULT 1;
ALTER TABLE users ADD COLUMN show_coordinates BOOLEAN DEFAULT 1;
