DROP INDEX IF EXISTS network_core_end_connections_route_node_key;
CREATE UNIQUE INDEX network_core_end_connections_route_node_key
  ON network_core_end_connections
  (core_id, node_asset_id, route_measure_m, COALESCE(route_physical_side, ''))
  WHERE side = 'R';

ALTER TABLE network_core_end_connections
  DROP CONSTRAINT network_core_end_connections_source_check,
  DROP CONSTRAINT network_core_end_connections_not_self_check,
  ADD CONSTRAINT network_core_end_connections_source_check
    CHECK (source IN ('Survei lapangan','Data operasional','Dokumen inventaris','Editor ruas core')),
  ADD CONSTRAINT network_core_end_connections_not_self_check
    CHECK (peer_core_id IS NULL OR peer_core_id <> core_id OR peer_side <> side OR
      (source='Editor ruas core' AND side='R' AND route_measure_m=peer_route_measure_m
        AND route_physical_side IS NOT NULL AND peer_route_physical_side IS NOT NULL
        AND route_physical_side<>peer_route_physical_side));
