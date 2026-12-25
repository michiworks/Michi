-- The Bots' work is tasks and decisions (0149); what held it before goes:
-- tasks as rows of the Pages task database, their steps and approvals, the
-- ledger with its cursors, wakes and read scopes. A Bot's face is drawn from
-- seed and hue, and it reads Michi Memory as every conversation does.
DROP TRIGGER IF EXISTS bot_task_user_message;
DROP TABLE IF EXISTS bot_approval_reviews;
DROP TABLE IF EXISTS bot_step_writes;
DROP TABLE IF EXISTS task_steps;
DROP TABLE IF EXISTS bot_ledger_lines;
DROP TABLE IF EXISTS bot_ledger_cursors;
DROP TABLE IF EXISTS bot_wake_reasons;
DROP TABLE IF EXISTS bot_wake_batches;
DROP TABLE IF EXISTS bot_read_scopes;
DROP TABLE IF EXISTS bot_tasks;

ALTER TABLE bots DROP COLUMN shape;
ALTER TABLE bots DROP COLUMN color;
ALTER TABLE bots DROP COLUMN memory_mode;
ALTER TABLE bots DROP COLUMN memory;
ALTER TABLE bots DROP COLUMN read_exclusions;
