CREATE INDEX IF NOT EXISTS bookings_recent_idx
  ON bookings (requested_at DESC, id DESC);
