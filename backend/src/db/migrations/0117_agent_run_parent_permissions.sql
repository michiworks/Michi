-- Local authorization captured from the actual parent when a delegated Run is created.
-- Older and imported Runs have no snapshot and resume with restricted permissions.
ALTER TABLE agent_runs ADD COLUMN inherited_permissions TEXT
  CHECK (inherited_permissions IS NULL OR json_valid(inherited_permissions));
