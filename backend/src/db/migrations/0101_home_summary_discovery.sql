-- A durable, owner-scoped invalidation counter. The derived input contains only
-- fingerprints and timing metadata, never page blocks. Trigger writes share the
-- content transaction, including raw imports, undo and another DB connection.
CREATE TABLE home_summary_discovery (
  owner_user_id TEXT PRIMARY KEY REFERENCES meta_agent_home_state(owner_user_id) ON DELETE CASCADE,
  input_version INTEGER NOT NULL DEFAULT 1,
  checked_version INTEGER NOT NULL DEFAULT 0,
  input_json TEXT CHECK(input_json IS NULL OR json_valid(input_json)),
  audience TEXT,
  validated_at INTEGER,
  next_check_at INTEGER
);
INSERT INTO home_summary_discovery(owner_user_id)
  SELECT owner_user_id FROM meta_agent_home_state;

CREATE TRIGGER home_summary_owner_insert AFTER INSERT ON meta_agent_home_state BEGIN
  INSERT OR IGNORE INTO home_summary_discovery(owner_user_id) VALUES(NEW.owner_user_id);
END;

CREATE TRIGGER home_summary_page_insert AFTER INSERT ON pages
WHEN NEW.role='workspace-home' BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1 WHERE owner_user_id=NEW.owner_user_id;
END;
CREATE TRIGGER home_summary_page_delete AFTER DELETE ON pages
WHEN OLD.role='workspace-home' BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1 WHERE owner_user_id=OLD.owner_user_id;
END;
CREATE TRIGGER home_summary_page_update
AFTER UPDATE OF blocks,updated_at,hidden_at,deleted_at,role,workspace_id,owner_user_id ON pages
WHEN OLD.role='workspace-home' OR NEW.role='workspace-home' BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (OLD.owner_user_id,NEW.owner_user_id);
END;

-- On desktop local-user can see workspaces whose legacy owner is NULL or a
-- cloud id. Invalidating its row as well is harmless in cloud mode.
CREATE TRIGGER home_summary_workspace_insert AFTER INSERT ON workspaces BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (NEW.owner_user_id,'local-user');
END;
CREATE TRIGGER home_summary_workspace_delete AFTER DELETE ON workspaces BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (OLD.owner_user_id,'local-user');
END;
CREATE TRIGGER home_summary_workspace_update
AFTER UPDATE OF name,settings,deleted_at,archived_at,purged_at,owner_user_id,created_at ON workspaces
WHEN OLD.name IS NOT NEW.name OR OLD.settings IS NOT NEW.settings
  OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.archived_at IS NOT NEW.archived_at
  OR OLD.purged_at IS NOT NEW.purged_at OR OLD.owner_user_id IS NOT NEW.owner_user_id
  OR OLD.created_at IS NOT NEW.created_at BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (OLD.owner_user_id,NEW.owner_user_id,'local-user');
END;

CREATE TRIGGER home_summary_first_run_insert AFTER INSERT ON page_first_runs BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1 WHERE owner_user_id=NEW.owner_user_id;
END;
CREATE TRIGGER home_summary_first_run_delete AFTER DELETE ON page_first_runs BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1 WHERE owner_user_id=OLD.owner_user_id;
END;
CREATE TRIGGER home_summary_first_run_update
AFTER UPDATE OF state,error,updated_at,workspace_id,owner_user_id ON page_first_runs BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (OLD.owner_user_id,NEW.owner_user_id);
END;

CREATE TRIGGER home_summary_manual_insert AFTER INSERT ON scheduled_job_runs
WHEN NEW.trigger='manual' BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (SELECT owner_user_id FROM page_maintenance_configs WHERE job_id=NEW.job_id);
END;
CREATE TRIGGER home_summary_manual_delete AFTER DELETE ON scheduled_job_runs
WHEN OLD.trigger='manual' BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (SELECT owner_user_id FROM page_maintenance_configs WHERE job_id=OLD.job_id);
END;
CREATE TRIGGER home_summary_manual_update
AFTER UPDATE OF trigger,started_at,job_id ON scheduled_job_runs
WHEN OLD.trigger='manual' OR NEW.trigger='manual' BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (SELECT owner_user_id FROM page_maintenance_configs WHERE job_id IN (OLD.job_id,NEW.job_id));
END;
CREATE TRIGGER home_summary_config_insert AFTER INSERT ON page_maintenance_configs BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1 WHERE owner_user_id=NEW.owner_user_id;
END;
CREATE TRIGGER home_summary_config_delete AFTER DELETE ON page_maintenance_configs BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1 WHERE owner_user_id=OLD.owner_user_id;
END;
CREATE TRIGGER home_summary_config_update AFTER UPDATE OF job_id,owner_user_id ON page_maintenance_configs BEGIN
  UPDATE home_summary_discovery SET input_version=input_version+1
    WHERE owner_user_id IN (OLD.owner_user_id,NEW.owner_user_id);
END;
