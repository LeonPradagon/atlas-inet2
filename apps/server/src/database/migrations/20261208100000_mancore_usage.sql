CREATE TABLE IF NOT EXISTS mancore_usage (
  core_key text PRIMARY KEY,
  initial_status text NOT NULL CHECK (initial_status IN ('Used', 'Idle')),
  kmz_status text NOT NULL CHECK (kmz_status IN ('Used', 'Idle')),
  atlas_status text NOT NULL CHECK (atlas_status IN ('Used', 'Idle'))
);
