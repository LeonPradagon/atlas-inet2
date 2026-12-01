ALTER TABLE network_assets ADD COLUMN IF NOT EXISTS core_revision integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS network_core_inspections (
  core_id bigint PRIMARY KEY REFERENCES network_cores(id) ON DELETE CASCADE,
  checked_by text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION bump_cable_core_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cable_id text;
BEGIN
  IF TG_TABLE_NAME = 'network_segment_endpoints' THEN
    cable_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.segment_id ELSE NEW.segment_id END;
  ELSIF TG_TABLE_NAME = 'network_cores' THEN
    cable_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.asset_id ELSE NEW.asset_id END;
  ELSE
    SELECT asset_id INTO cable_id FROM network_cores
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.core_id ELSE NEW.core_id END;
  END IF;
  UPDATE network_assets SET core_revision = core_revision + 1 WHERE id = cable_id;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS cable_revision ON network_core_end_connections;
CREATE TRIGGER cable_revision AFTER INSERT OR UPDATE OR DELETE ON network_core_end_connections
FOR EACH ROW EXECUTE FUNCTION bump_cable_core_revision();
DROP TRIGGER IF EXISTS cable_revision ON network_segment_endpoints;
CREATE TRIGGER cable_revision AFTER INSERT OR UPDATE OR DELETE ON network_segment_endpoints
FOR EACH ROW EXECUTE FUNCTION bump_cable_core_revision();
DROP TRIGGER IF EXISTS cable_revision ON network_cores;
CREATE TRIGGER cable_revision AFTER INSERT OR UPDATE OR DELETE ON network_cores
FOR EACH ROW EXECUTE FUNCTION bump_cable_core_revision();
DROP TRIGGER IF EXISTS cable_revision ON booking_core_sections;
CREATE TRIGGER cable_revision AFTER INSERT OR UPDATE OR DELETE ON booking_core_sections
FOR EACH ROW EXECUTE FUNCTION bump_cable_core_revision();
