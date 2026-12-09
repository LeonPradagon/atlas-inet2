CREATE TABLE network_odc_splitters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  odc_asset_id text NOT NULL REFERENCES network_assets(id) ON DELETE CASCADE,
  feeder_core_id bigint NOT NULL UNIQUE REFERENCES network_cores(id) ON DELETE CASCADE,
  splitter_no integer NOT NULL CHECK (splitter_no > 0),
  ratio integer NOT NULL CHECK (ratio IN (2,4,8,16,32,64)),
  UNIQUE (odc_asset_id, splitter_no)
);

CREATE TABLE network_odc_splitter_outputs (
  splitter_id uuid NOT NULL REFERENCES network_odc_splitters(id) ON DELETE CASCADE,
  port_no integer NOT NULL CHECK (port_no BETWEEN 1 AND 64),
  distribution_core_id bigint NOT NULL UNIQUE REFERENCES network_cores(id) ON DELETE CASCADE,
  odp_asset_id text NOT NULL UNIQUE REFERENCES network_assets(id) ON DELETE CASCADE,
  PRIMARY KEY (splitter_id, port_no)
);
