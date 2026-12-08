ALTER TABLE booking_cable_plans
  ALTER COLUMN id SET DEFAULT gen_random_uuid();

-- Rollback: ALTER TABLE booking_cable_plans ALTER COLUMN id DROP DEFAULT;
