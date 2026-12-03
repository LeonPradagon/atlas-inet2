CREATE INDEX IF NOT EXISTS audit_logs_network_import_created_idx
  ON audit_logs (created_at, id)
  WHERE action = 'NETWORK_IMPORTED'
    AND entity_type = 'NETWORK_IMPORT'
    AND details->>'source' = 'kml/kmz';
