CREATE TABLE network_olt_uplinks (
  cable_key text NOT NULL,
  core_number integer NOT NULL CHECK (core_number > 0),
  side text NOT NULL CHECK (side IN ('A','B')),
  otb_key text NOT NULL,
  otb_name text NOT NULL,
  otb_port text NOT NULL,
  olt text NOT NULL,
  pon text NOT NULL,
  splitter text NOT NULL,
  ratio integer NOT NULL CHECK (ratio BETWEEN 2 AND 128),
  output integer NOT NULL CHECK (output BETWEEN 1 AND ratio),
  revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY (cable_key, core_number),
  UNIQUE (otb_key, otb_port),
  UNIQUE (olt, pon, splitter, output)
);
