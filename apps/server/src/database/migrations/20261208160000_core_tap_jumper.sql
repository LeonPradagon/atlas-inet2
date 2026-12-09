ALTER TABLE network_core_end_connections
  DROP CONSTRAINT IF EXISTS network_core_end_connections_closure_action_check,
  ADD CONSTRAINT network_core_end_connections_closure_action_check
  CHECK (closure_action IN ('splice', 'pass-through', 'cut', 'divert', 'repair', 'tap', 'tap-cut', 'jumper'));
