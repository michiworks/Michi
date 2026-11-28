-- A few words naming an Agent Run's work (spawn_agent's title): its name in the conversation that started it.
ALTER TABLE agent_runs ADD COLUMN title TEXT CHECK (title IS NULL OR length(title) <= 120);
