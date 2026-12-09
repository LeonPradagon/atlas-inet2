CREATE TABLE mancore_physical_sections (
  core_key text NOT NULL REFERENCES mancore_usage(core_key),
  usage_key text NOT NULL UNIQUE REFERENCES mancore_usage(core_key),
  start_m double precision NOT NULL,
  end_m double precision NOT NULL CHECK (end_m > start_m),
  span_label text NOT NULL,
  disconnected boolean NOT NULL DEFAULT false,
  PRIMARY KEY(core_key,start_m,end_m)
);
