CREATE TABLE network_odp_splitters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  odp_asset_id text NOT NULL REFERENCES network_assets(id) ON DELETE CASCADE,
  input_core_id bigint NOT NULL UNIQUE REFERENCES network_cores(id) ON DELETE CASCADE,
  splitter_no integer NOT NULL CHECK (splitter_no > 0),
  ratio integer NOT NULL CHECK (ratio IN (2,4,8,16,32,64)),
  input_remark text NOT NULL DEFAULT '',
  UNIQUE (odp_asset_id, splitter_no)
);

CREATE TABLE network_odp_splitter_ports (
  splitter_id uuid NOT NULL REFERENCES network_odp_splitters(id) ON DELETE CASCADE,
  port_no integer NOT NULL CHECK (port_no BETWEEN 1 AND 64),
  drop_asset_id text REFERENCES network_assets(id) ON DELETE SET NULL,
  drop_reference text NOT NULL DEFAULT '',
  customer_id text NOT NULL DEFAULT '',
  usage_status text NOT NULL CHECK (usage_status IN ('Used','Idle')),
  connectivity text NOT NULL CHECK (connectivity IN ('Connected','Spliced','Pass-through','Terminated','Disconnected','Pending Splice')),
  remark text NOT NULL DEFAULT '',
  PRIMARY KEY (splitter_id, port_no)
);
