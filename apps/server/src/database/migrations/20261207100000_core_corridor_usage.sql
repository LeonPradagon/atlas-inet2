CREATE TABLE network_core_corridor_usage (
  core_id bigint NOT NULL REFERENCES network_cores(id) ON DELETE CASCADE,
  start_m double precision NOT NULL,
  end_m double precision NOT NULL,
  PRIMARY KEY (core_id, start_m, end_m),
  CHECK (start_m >= 0 AND end_m > start_m)
);

CREATE VIEW network_core_section_usage AS
SELECT core_id, start_m, end_m, status, booking_id FROM booking_core_sections
UNION ALL
SELECT core_id, start_m, end_m, 'Used', NULL::text FROM network_core_corridor_usage;

CREATE OR REPLACE VIEW network_core_booking_status AS
SELECT core.id, core.asset_id, core.core_number,
  CASE
    WHEN core.status = 'Used' OR EXISTS (
      SELECT 1 FROM network_core_section_usage section
      WHERE section.core_id = core.id AND section.status = 'Used'
    ) THEN 'Used'
    WHEN core.status = 'Booked' OR EXISTS (
      SELECT 1 FROM network_core_section_usage section
      WHERE section.core_id = core.id AND section.status = 'Booked'
    ) THEN 'Booked'
    ELSE core.status
  END AS status
FROM network_cores core;
