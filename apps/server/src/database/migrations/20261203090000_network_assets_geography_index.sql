CREATE INDEX IF NOT EXISTS network_assets_geography_idx
  ON network_assets USING gist ((geometry::geography));
