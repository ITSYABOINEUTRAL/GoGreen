-- Issue #361: shared cooperative storefront
-- A cooperative can publish a storefront grouping member farms' listings.
-- Listing ownership (products.farmer_id), inventory and order attribution stay
-- with the supplying farm; the storefront only groups listings for display.

ALTER TABLE cooperatives ADD COLUMN storefront_slug TEXT;
ALTER TABLE cooperatives ADD COLUMN storefront_description TEXT;
ALTER TABLE cooperatives ADD COLUMN storefront_published BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cooperatives_storefront_slug
  ON cooperatives (storefront_slug)
  WHERE storefront_slug IS NOT NULL;

-- Optional link from a listing to the cooperative storefront it is published in.
-- NULL means the listing is not part of any storefront.
ALTER TABLE products ADD COLUMN cooperative_id INTEGER REFERENCES cooperatives(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_cooperative_id ON products (cooperative_id);

-- Per-member permissions for shared cooperative profile fields.
-- Members may only edit the shared profile fields explicitly granted to them.
CREATE TABLE IF NOT EXISTS cooperative_member_permissions (
  cooperative_id INTEGER NOT NULL,
  user_id        INTEGER NOT NULL,
  can_edit_profile BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (cooperative_id, user_id),
  FOREIGN KEY (cooperative_id) REFERENCES cooperatives(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id)        REFERENCES users(id) ON DELETE CASCADE
);
