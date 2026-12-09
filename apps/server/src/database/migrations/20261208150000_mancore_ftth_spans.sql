CREATE TABLE IF NOT EXISTS mancore_ftth_spans (
  core_key text PRIMARY KEY REFERENCES mancore_usage(core_key),
  span_key text NOT NULL,
  span_label text NOT NULL
);
