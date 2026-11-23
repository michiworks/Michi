-- The speed tier of a Run's current Attempt, as its service_tier event records
-- it: {"requested": tier id, "actual": tier id or null for standard}. NULL
-- while no Attempt asked for a tier.
ALTER TABLE agent_runs ADD COLUMN service_tier TEXT CHECK (service_tier IS NULL OR json_valid(service_tier));
