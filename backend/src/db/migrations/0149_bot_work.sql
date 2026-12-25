-- The work model of Bots (docs/features/bots.md): a task is a thing with an
-- end, a step is a task inside a task, a decision is a question only a person
-- can answer. Only open or closed is stored (outcome); every other state is
-- computed from these rows and from what runs now (shared botWork.ts).
CREATE TABLE IF NOT EXISTS tasks (
  id              TEXT PRIMARY KEY NOT NULL,
  owner_user_id   TEXT NOT NULL,
  workspace_id    TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  -- The one Bot that answers for it.
  bot_id          TEXT NOT NULL REFERENCES bots(id) ON DELETE RESTRICT,
  parent_id       TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  after_id        TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  position        INTEGER NOT NULL DEFAULT 0,
  title           TEXT NOT NULL,
  -- The task as it stands now, rewritten when the person says something.
  detail          TEXT NOT NULL DEFAULT '',
  detail_was      TEXT,
  -- Kept apart from node_id: a purged conversation does not turn a task into a step.
  place           TEXT NOT NULL CHECK (place IN ('inline', 'own')),
  node_id         TEXT REFERENCES nodes(id) ON DELETE SET NULL,
  turn_id         TEXT,
  outcome         TEXT CHECK (outcome IS NULL OR outcome IN ('done', 'failed', 'dropped')),
  result          TEXT,
  did             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(did)),
  why             TEXT,
  -- What was said about it, in the speaker's words: [{id,text,at,by,turnId,decisionId?}].
  words           TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(words)),
  waits_for       TEXT,
  check_at        INTEGER,
  routine_id      TEXT REFERENCES scheduled_jobs(id) ON DELETE SET NULL,
  from_node_id    TEXT,
  from_message_id TEXT,
  operation_id    TEXT,
  halted_at       INTEGER,
  closed_at       INTEGER,
  seen_at         INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK ((outcome IS NULL) = (closed_at IS NULL)),
  CHECK (place = 'inline' OR turn_id IS NULL),
  CHECK (place = 'own' OR parent_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_tasks_bot ON tasks (owner_user_id, bot_id, closed_at);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks (parent_id, position) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_after ON tasks (after_id) WHERE after_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_check ON tasks (check_at) WHERE check_at IS NOT NULL AND closed_at IS NULL;
-- One conversation works on one task.
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_node ON tasks (node_id) WHERE place = 'own' AND node_id IS NOT NULL;
-- A tool call that is sent again opens nothing new.
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_operation ON tasks (owner_user_id, operation_id) WHERE operation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS decisions (
  id            TEXT PRIMARY KEY NOT NULL,
  owner_user_id TEXT NOT NULL,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id        TEXT NOT NULL REFERENCES bots(id) ON DELETE RESTRICT,
  node_id       TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  task_id       TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  source        TEXT NOT NULL CHECK (source IN ('question', 'card', 'approval', 'run')),
  -- card, approval, run: the live request, answered where it is answered today.
  -- question: the cause several failures share, so it is asked once.
  ref           TEXT,
  question      TEXT NOT NULL,
  why           TEXT,
  options       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(options)),
  pick          INTEGER,
  act           TEXT,
  stakes        TEXT NOT NULL DEFAULT 'none' CHECK (stakes IN ('none', 'pays', 'sends', 'deletes', 'publishes')),
  answer        TEXT,
  answered_by   TEXT CHECK (answered_by IS NULL OR answered_by IN ('user', 'bot')),
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'expired', 'withdrawn')),
  asked_at      INTEGER NOT NULL,
  answered_at   INTEGER,
  due_at        INTEGER,
  seen_at       INTEGER,
  CHECK ((status = 'answered') = (answered_by IS NOT NULL)),
  -- What cannot be taken back is never a Bot's to answer.
  CHECK (answered_by IS NOT 'bot' OR stakes = 'none')
);
CREATE INDEX IF NOT EXISTS idx_decisions_open ON decisions (owner_user_id, asked_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_decisions_task ON decisions (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_decisions_node ON decisions (node_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_decisions_ref ON decisions (owner_user_id, source, ref) WHERE ref IS NOT NULL AND status = 'open';

-- A Bot's face and where it works. seed NULL: drawn from its name until it is saved.
ALTER TABLE bots ADD COLUMN seed TEXT;
ALTER TABLE bots ADD COLUMN hue INTEGER;
ALTER TABLE bots ADD COLUMN scope TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(scope) AND json_type(scope) = 'array');
