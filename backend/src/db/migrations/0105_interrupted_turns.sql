-- Let the reminder stop once it has found the newest eligible interruptions.
CREATE INDEX idx_turns_recent_errors ON turns(COALESCE(completed_at, updated_at) DESC, turn_id) WHERE status='error';
