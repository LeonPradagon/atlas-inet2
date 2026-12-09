ALTER TABLE network_core_end_connections
  ADD COLUMN closure_action text CHECK (closure_action IN ('splice', 'pass-through', 'cut', 'divert', 'repair'));
