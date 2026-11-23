-- Delegation policies (services/delegationPolicies.ts, shared/src/delegationPolicy.ts):
-- which work a chat agent hands to an Agent Run, on which profile and with what
-- access. One policy per owner and scope: the user (no workspace or node), a
-- workspace, or one chat node. json is the policy body; the row keeps its scope
-- and revision. Overwriting a policy raises its revision.
CREATE TABLE IF NOT EXISTS delegation_policies (
  id            TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  scope         TEXT NOT NULL CHECK (scope IN ('user', 'workspace', 'chat')),
  workspace_id  TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  node_id       TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  json          TEXT NOT NULL CHECK (json_valid(json) AND json_extract(json, '$.version') = 1),
  revision      INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at    INTEGER NOT NULL,
  CHECK ((scope = 'user' AND workspace_id IS NULL AND node_id IS NULL)
    OR (scope = 'workspace' AND workspace_id IS NOT NULL AND node_id IS NULL)
    OR (scope = 'chat' AND workspace_id IS NULL AND node_id IS NOT NULL))
);
-- A unique index treats NULLs as distinct, so the absent target of a scope is keyed by ''.
CREATE UNIQUE INDEX IF NOT EXISTS idx_delegation_policies_scope
  ON delegation_policies (owner_user_id, scope, IFNULL(workspace_id, ''), IFNULL(node_id, ''));

-- A policy an agent proposed (propose_delegation_policy): it applies only when
-- the user confirms its card in the proposing chat (node_id). workspace_id is
-- that chat's workspace when proposed, the target of a workspace policy.
-- base_revision is the scope's policy revision then (NULL: it had none); a
-- confirm after the policy changed is refused.
CREATE TABLE IF NOT EXISTS delegation_policy_drafts (
  id            TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  node_id       TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope         TEXT NOT NULL CHECK (scope IN ('user', 'workspace', 'chat')),
  json          TEXT NOT NULL CHECK (json_valid(json) AND json_extract(json, '$.version') = 1),
  base_revision INTEGER CHECK (base_revision IS NULL OR base_revision >= 1),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'discarded', 'superseded')),
  created_at    INTEGER NOT NULL,
  resolved_at   INTEGER,
  CHECK ((status = 'pending') = (resolved_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_delegation_policy_drafts_pending
  ON delegation_policy_drafts (node_id) WHERE status = 'pending';

-- What an Agent Run resolved from a delegation policy at spawn (AgentRunDelegationV1):
-- the scope, revision, rule and profile. NULL for a Run spawned without one.
ALTER TABLE agent_runs ADD COLUMN delegation TEXT
  CHECK (delegation IS NULL OR (json_valid(delegation) AND json_extract(delegation, '$.version') = 1));
