/**
 * Storage for delegation policies and their drafts (migration 0102;
 * shared/src/delegationPolicy.ts has the model and the routes). Every read
 * and write names the owner, and a workspace or chat target must be the
 * owner's: anything else reads as not found. A stored row that no longer
 * validates is logged and read as absent.
 */
import { randomUUID } from 'node:crypto';
import {
  effectiveDelegationPolicy,
  DELEGATION_POLICY_LIMITS,
  validateDelegationPolicyBody,
  type DelegationPolicyBodyV1,
  type DelegationPolicyDraftV1,
  type DelegationPolicyDraftResponseV1,
  type DelegationPolicyInheritanceV1,
  type DelegationPolicyProblem,
  type DelegationPolicyProposalResultV1,
  type DelegationPolicyV1,
  type DelegationScope,
} from 'michi-shared';
import { isGitWorkspaceSync } from '../agents/gitWorkspace';
import { isAssistantWorkspace } from '../assistant/identity';
import { callerWorkspaceCwd } from './runs/callerContext';
import { workspaceOwnerMatches } from './agentOwner';
import { getDb, runInTransaction } from './db';
import { log } from './logger';

export type DelegationTarget =
  | { scope: 'user' }
  | { scope: 'workspace'; workspaceId: string }
  | { scope: 'chat'; nodeId: string };

export type WriteDelegationPolicyResult =
  | { ok: true; policy: DelegationPolicyV1 }
  | { ok: false; code: 'not_found' }
  | { ok: false; code: 'invalid_policy'; problems: DelegationPolicyProblem[] }
  | { ok: false; code: 'policy_changed'; current: DelegationPolicyV1 | null };

export type DeleteDelegationPolicyResult =
  | { ok: true }
  | { ok: false; code: 'not_found' }
  | { ok: false; code: 'policy_changed'; current: DelegationPolicyV1 | null };

export type ProposeDelegationPolicyResult =
  | { ok: true; result: Omit<DelegationPolicyProposalResultV1, 'note'> }
  | { ok: false; code: 'not_found' | 'assistant_chat' }
  | { ok: false; code: 'invalid_policy'; problems: DelegationPolicyProblem[] };

export type ResolveDelegationDraftResult =
  | { ok: true; draft: DelegationPolicyDraftV1; policy?: DelegationPolicyV1 }
  | { ok: false; code: 'not_found' }
  | { ok: false; code: 'draft_not_pending'; draft: DelegationPolicyDraftV1 }
  | { ok: false; code: 'policy_changed'; current: DelegationPolicyV1 | null };

interface PolicyRow {
  scope: DelegationScope;
  workspace_id: string | null;
  node_id: string | null;
  owner_user_id: string;
  json: string;
  revision: number;
  updated_at: number;
}

interface DraftRow {
  id: string;
  owner_user_id: string;
  node_id: string;
  workspace_id: string;
  scope: DelegationScope;
  json: string;
  base_revision: number | null;
  status: DelegationPolicyDraftV1['status'];
  created_at: number;
  resolved_at: number | null;
}

/** The row columns a target is keyed by, or null when it is not the owner's. */
function targetKey(ownerUserId: string, target: DelegationTarget): { workspaceId: string | null; nodeId: string | null; scopeId: string } | null {
  if (target.scope === 'user') return { workspaceId: null, nodeId: null, scopeId: ownerUserId };
  if (target.scope === 'workspace') {
    const row = getDb().prepare('SELECT owner_user_id FROM workspaces WHERE id = ?').get(target.workspaceId) as { owner_user_id: string | null } | undefined;
    return row && workspaceOwnerMatches(row.owner_user_id, ownerUserId) ? { workspaceId: target.workspaceId, nodeId: null, scopeId: target.workspaceId } : null;
  }
  const workspaceId = chatWorkspace(ownerUserId, target.nodeId);
  return workspaceId ? { workspaceId: null, nodeId: target.nodeId, scopeId: target.nodeId } : null;
}

/** The workspace of the owner's chat node, or null when it is not the owner's. */
function chatWorkspace(ownerUserId: string, nodeId: string): string | null {
  const row = getDb().prepare(`SELECT n.workspace_id, w.owner_user_id FROM nodes n JOIN workspaces w ON w.id = n.workspace_id
    WHERE n.id = ?`).get(nodeId) as { workspace_id: string; owner_user_id: string | null } | undefined;
  return row && workspaceOwnerMatches(row.owner_user_id, ownerUserId) ? row.workspace_id : null;
}

function bodyJson(body: DelegationPolicyBodyV1): string {
  return JSON.stringify({ version: 1, ...body });
}

/** A stored body, or null (logged) when it no longer validates. */
function storedBody(json: string, what: Record<string, string>): DelegationPolicyBodyV1 | null {
  let validated: ReturnType<typeof validateDelegationPolicyBody> | null = null;
  try {
    const { version: _version, ...body } = JSON.parse(json) as Record<string, unknown>;
    validated = validateDelegationPolicyBody(body);
  } catch { /* logged below */ }
  if (validated?.ok) return validated.policy;
  log.warn('chat', 'delegation policy is unreadable; skipped', what);
  return null;
}

function toPolicy(row: PolicyRow): DelegationPolicyV1 | null {
  const scopeId = row.scope === 'user' ? row.owner_user_id : row.scope === 'workspace' ? row.workspace_id! : row.node_id!;
  const body = storedBody(row.json, { scope: row.scope, scopeId });
  return body && { version: 1, scope: row.scope, scopeId, ...body, revision: row.revision, updatedAt: row.updated_at };
}

function readRow(ownerUserId: string, scope: DelegationScope, key: { workspaceId: string | null; nodeId: string | null }): DelegationPolicyV1 | null {
  const row = getDb().prepare(`SELECT * FROM delegation_policies
    WHERE owner_user_id = ? AND scope = ? AND IFNULL(workspace_id, '') = IFNULL(?, '') AND IFNULL(node_id, '') = IFNULL(?, '')`)
    .get(ownerUserId, scope, key.workspaceId, key.nodeId) as PolicyRow | undefined;
  return row ? toPolicy(row) : null;
}

/** The target's policy, null without one, undefined when the target is not the owner's. */
export function readDelegationPolicy(ownerUserId: string, target: DelegationTarget): DelegationPolicyV1 | null | undefined {
  const key = targetKey(ownerUserId, target);
  return key ? readRow(ownerUserId, target.scope, key) : undefined;
}

/** Counts Runs by the policy and task class recorded at spawn, across all revisions. */
export function readDelegationUsage(ownerUserId: string, target: DelegationTarget, now = Date.now()) {
  const key = targetKey(ownerUserId, target);
  if (!key) return undefined;

  const days = 7;
  const dayMs = 24 * 60 * 60 * 1000;
  const start = now - days * dayMs;
  const rows = getDb().prepare(`
    SELECT json_extract(delegation, '$.taskClass') AS taskClass,
           CAST((created_at - :start) / :dayMs AS INTEGER) AS bucket, COUNT(*) AS count
      FROM agent_runs
     WHERE owner_user_id = :ownerUserId AND created_at >= :start AND created_at < :now
       AND json_extract(delegation, '$.scope') = :scope
       AND json_extract(delegation, '$.scopeId') = :scopeId
       AND json_type(delegation, '$.taskClass') = 'text'
     GROUP BY taskClass, bucket
  `).all({ ownerUserId, scope: target.scope, scopeId: key.scopeId, start, now, dayMs }) as Array<{
    taskClass: string; bucket: number; count: number;
  }>;
  const byTaskClass: Record<string, number[]> = Object.create(null);
  for (const { taskClass, bucket, count } of rows) {
    const buckets = byTaskClass[taskClass] ??= Array<number>(days).fill(0);
    buckets[bucket] = count;
  }
  return { version: 1, days, byTaskClass };
}

/**
 * What Settings › Agents shows for a target, in one read: its policy and
 * Runs, and while it has no policy the nearest one above it that it follows
 * (a chat's workspace's, else the user's) with that one's Runs. Undefined
 * when the target is not the owner's.
 */
export function readDelegationPolicyView(ownerUserId: string, target: DelegationTarget, now = Date.now()) {
  const policy = readDelegationPolicy(ownerUserId, target);
  const usage = readDelegationUsage(ownerUserId, target, now);
  if (policy === undefined || usage === undefined) return undefined;
  let inherited: { scope: DelegationScope; policy: DelegationPolicyV1; usage: typeof usage } | null = null;
  const workspaceId = target.scope === 'workspace' ? target.workspaceId : target.scope === 'chat' ? chatWorkspace(ownerUserId, target.nodeId) : null;
  if (!policy) {
    const parents: DelegationTarget[] = target.scope === 'user' ? []
      : [...(target.scope === 'chat' && workspaceId ? [{ scope: 'workspace' as const, workspaceId }] : []), { scope: 'user' as const }];
    for (const parent of parents) {
      const found = readDelegationPolicy(ownerUserId, parent);
      if (found) { inherited = { scope: parent.scope, policy: found, usage: readDelegationUsage(ownerUserId, parent, now)! }; break; }
    }
  }
  // Whether a Git worktree route can run here (defaultDelegationAccess); unknown at user scope and for a workspace without a folder.
  const cwd = workspaceId ? callerWorkspaceCwd(ownerUserId, workspaceId) : null;
  return { version: 1, policy, usage, inherited, ...(cwd ? { workspaceIsGit: isGitWorkspaceSync(cwd) } : {}) };
}

/**
 * The policy a chat follows: its own, else its workspace's, else the user's;
 * null while that one is turned off (enabled: false), as for no policy. Null for a chat that is not the owner's, and in the assistant's workspace,
 * whose conversations are not offered the Agent Run tools on every runtime.
 */
export function effectiveDelegationPolicyForChat(ownerUserId: string, nodeId: string): DelegationPolicyV1 | null {
  const workspaceId = chatWorkspace(ownerUserId, nodeId);
  if (!workspaceId || isAssistantWorkspace(workspaceId)) return null;
  return effectiveDelegationPolicy({
    chat: readRow(ownerUserId, 'chat', { workspaceId: null, nodeId }),
    workspace: readRow(ownerUserId, 'workspace', { workspaceId, nodeId: null }),
    user: readRow(ownerUserId, 'user', { workspaceId: null, nodeId: null }),
  });
}

/** The target workspace's policy, else the user's; none for another owner's workspace, the assistant, or a disabled policy. */
export function effectiveDelegationPolicyForWorkspace(ownerUserId: string, workspaceId: string): DelegationPolicyV1 | null {
  if (isAssistantWorkspace(workspaceId) || !targetKey(ownerUserId, { scope: 'workspace', workspaceId })) return null;
  return effectiveDelegationPolicy({
    workspace: readRow(ownerUserId, 'workspace', { workspaceId, nodeId: null }),
    user: readRow(ownerUserId, 'user', { workspaceId: null, nodeId: null }),
  });
}

function writeValidated(ownerUserId: string, scope: DelegationScope, key: { workspaceId: string | null; nodeId: string | null },
  body: DelegationPolicyBodyV1, expectedRevision: number | null, now: number): WriteDelegationPolicyResult {
  const db = getDb();
  const changes = expectedRevision === null
    ? db.prepare(`INSERT INTO delegation_policies (id, owner_user_id, scope, workspace_id, node_id, json, revision, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING`)
      .run(randomUUID(), ownerUserId, scope, key.workspaceId, key.nodeId, bodyJson(body), now).changes
    : db.prepare(`UPDATE delegation_policies SET json = ?, revision = revision + 1, updated_at = ?
        WHERE owner_user_id = ? AND scope = ? AND IFNULL(workspace_id, '') = IFNULL(?, '') AND IFNULL(node_id, '') = IFNULL(?, '')
          AND revision = ?`)
      .run(bodyJson(body), now, ownerUserId, scope, key.workspaceId, key.nodeId, expectedRevision).changes;
  const current = readRow(ownerUserId, scope, key);
  return changes === 1 && current ? { ok: true, policy: current } : { ok: false, code: 'policy_changed', current };
}

/** Creates the target's policy (expectedRevision null) or overwrites the revision given. */
export function writeDelegationPolicy(ownerUserId: string, target: DelegationTarget, body: unknown,
  expectedRevision: number | null, now = Date.now()): WriteDelegationPolicyResult {
  const validated = validateDelegationPolicyBody(body);
  if (!validated.ok) return { ok: false, code: 'invalid_policy', problems: validated.problems };
  return runInTransaction(() => {
    const key = targetKey(ownerUserId, target);
    return key ? writeValidated(ownerUserId, target.scope, key, validated.policy, expectedRevision, now) : { ok: false, code: 'not_found' };
  });
}

/** Deletes the target's policy, at expectedRevision when one is given. */
export function deleteDelegationPolicy(ownerUserId: string, target: DelegationTarget, expectedRevision?: number): DeleteDelegationPolicyResult {
  return runInTransaction(() => {
    const key = targetKey(ownerUserId, target);
    const current = key ? readRow(ownerUserId, target.scope, key) : null;
    if (!key || !current) return { ok: false, code: 'not_found' };
    if (expectedRevision !== undefined && current.revision !== expectedRevision) return { ok: false, code: 'policy_changed', current };
    getDb().prepare(`DELETE FROM delegation_policies
      WHERE owner_user_id = ? AND scope = ? AND IFNULL(workspace_id, '') = IFNULL(?, '') AND IFNULL(node_id, '') = IFNULL(?, '')`)
      .run(ownerUserId, target.scope, key.workspaceId, key.nodeId);
    return { ok: true };
  });
}

/** The target of a draft: the user, the proposing chat's workspace, or the chat itself. */
function draftTarget(row: Pick<DraftRow, 'scope' | 'workspace_id' | 'node_id'>): DelegationTarget {
  if (row.scope === 'user') return { scope: 'user' };
  return row.scope === 'workspace' ? { scope: 'workspace', workspaceId: row.workspace_id } : { scope: 'chat', nodeId: row.node_id };
}

function toDraft(row: DraftRow): DelegationPolicyDraftV1 | null {
  const target = draftTarget(row);
  const scopeId = target.scope === 'user' ? row.owner_user_id : target.scope === 'workspace' ? target.workspaceId : target.nodeId;
  const policy = storedBody(row.json, { draftId: row.id });
  return policy && {
    version: 1, id: row.id, nodeId: row.node_id, scope: row.scope, scopeId, policy, baseRevision: row.base_revision,
    status: row.status, createdAt: row.created_at, resolvedAt: row.resolved_at,
  };
}

/** Patch validation stays here, so every proposal stores the same complete layer snapshot. */
function applyRuleChange(current: DelegationPolicyV1 | null, change: unknown): ReturnType<typeof validateDelegationPolicyBody> {
  const problem = (path: string, message: string, fix: string) => ({ ok: false as const, problems: [{ path, message, fix }] });
  const record = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const raw = record(change);
  if (!raw || Object.keys(raw).length !== 1 || !('upsert' in raw || 'remove' in raw)) {
    return problem('change', 'Expected exactly one rule change', 'Pass {upsert: {taskClass, profile, access}} or {remove: taskClass}');
  }
  const body: DelegationPolicyBodyV1 = current
    ? (({ version, scope, scopeId, revision, updatedAt, ...body }) => body)(current)
    : { nativeSubagents: 'prompt', profiles: {}, rules: [] };
  body.profiles = { ...body.profiles };
  body.rules = [...body.rules];
  if ('remove' in raw) {
    if (typeof raw.remove !== 'string' || !body.rules.some(rule => rule.taskClass === raw.remove)) {
      return problem('change.remove', 'No rule has that taskClass', 'Name an existing taskClass in the target layer');
    }
    if (body.rules.length === 1) return problem('change.remove', 'The last rule cannot be removed from a chat', 'Ask the user to delete the policy in Settings › Agents');
    body.rules = body.rules.filter(rule => rule.taskClass !== raw.remove);
  } else {
    const rule = record(raw.upsert);
    if (!rule || Object.keys(rule).some(key => !['taskClass', 'profile', 'access', 'when', 'writable', 'worktreeBase'].includes(key))) {
      return problem('change.upsert', 'Expected a rule', 'Set taskClass, profile and access, with optional when, writable and worktreeBase; change other settings in Settings › Agents');
    }
    let profileName: string;
    if (typeof rule.profile === 'string') {
      profileName = rule.profile;
    } else {
      const inline = record(rule.profile);
      if (!inline || Object.keys(inline).some(key => !['runtimeId', 'modelId', 'reasoning', 'serviceTier'].includes(key)) || typeof inline.modelId !== 'string' || !inline.modelId.trim()) {
        return problem('change.upsert.profile', 'Expected a profile name or an inline profile with modelId', 'Name a profile in the target layer, or give runtimeId and modelId from list_ready_models');
      }
      const checked = validateDelegationPolicyBody({ nativeSubagents: 'prompt', profiles: { inline }, rules: [{ ...rule, profile: 'inline' }] });
      if (!checked.ok) return checked;
      const profile = checked.policy.profiles.inline;
      const existing = Object.keys(body.profiles).find(name => {
        const saved = body.profiles[name];
        return ['runtimeId', 'modelId', 'providerId', 'reasoning', 'serviceTier'].every(key => saved[key as keyof typeof saved] === profile[key as keyof typeof profile]);
      });
      if (existing) {
        profileName = existing;
      } else {
        const stem = `${profile.runtimeId}-${profile.modelId!.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'model'}`;
        profileName = stem.slice(0, DELEGATION_POLICY_LIMITS.name);
        for (let index = 2; Object.hasOwn(body.profiles, profileName); index++) {
          const suffix = `-${index}`;
          profileName = stem.slice(0, DELEGATION_POLICY_LIMITS.name - suffix.length) + suffix;
        }
        body.profiles[profileName] = profile;
      }
    }
    const replacement = { ...rule, profile: profileName } as unknown as DelegationPolicyBodyV1['rules'][number];
    const index = body.rules.findIndex(saved => saved.taskClass === rule.taskClass);
    if (index < 0) body.rules.push(replacement);
    else body.rules[index] = replacement;
  }
  return validateDelegationPolicyBody(body);
}

function draftInheritance(ownerUserId: string, target: DelegationTarget, body: DelegationPolicyBodyV1): DelegationPolicyInheritanceV1 {
  const followed = readDelegationPolicyView(ownerUserId, target)?.inherited;
  const inherited = followed ? { scope: followed.scope, policy: followed.policy } : null;
  const taskClasses = new Set(body.rules.map(rule => rule.taskClass));
  return { inherited, hiddenRules: inherited?.policy.rules.filter(rule => !taskClasses.has(rule.taskClass)).map(rule => rule.taskClass) ?? [] };
}

/**
 * Stores what the agent of a chat proposed for a scope as a pending draft,
 * superseding the chat's earlier pending ones, and returns the card's
 * result. Writes no policy: only confirmDelegationDraft does.
 */
export function proposeDelegationPolicy(ownerUserId: string, nodeId: string, scope: DelegationScope | undefined, change: unknown,
  now = Date.now(), validateProfiles?: (body: DelegationPolicyBodyV1) => DelegationPolicyProblem[]): ProposeDelegationPolicyResult {
  return runInTransaction(() => {
    const workspaceId = chatWorkspace(ownerUserId, nodeId);
    if (!workspaceId) return { ok: false, code: 'not_found' };
    // The assistant's conversations follow no policy, and may not show the card.
    if (isAssistantWorkspace(workspaceId)) return { ok: false, code: 'assistant_chat' };
    const targetScope = scope ?? effectiveDelegationPolicyForChat(ownerUserId, nodeId)?.scope ?? 'workspace';
    const target = draftTarget({ scope: targetScope, workspace_id: workspaceId, node_id: nodeId });
    const current = readDelegationPolicy(ownerUserId, target) ?? null;
    const validated = applyRuleChange(current, change);
    if (!validated.ok) return { ok: false, code: 'invalid_policy', problems: validated.problems };
    const problems = validateProfiles?.(validated.policy) ?? [];
    if (problems.length) return { ok: false, code: 'invalid_policy', problems };
    const inheritance = draftInheritance(ownerUserId, target, validated.policy);
    const db = getDb();
    db.prepare(`UPDATE delegation_policy_drafts SET status = 'superseded', resolved_at = ?
      WHERE node_id = ? AND owner_user_id = ? AND status = 'pending'`).run(now, nodeId, ownerUserId);
    const draftId = `dpd_${randomUUID()}`;
    db.prepare(`INSERT INTO delegation_policy_drafts (id, owner_user_id, node_id, workspace_id, scope, json, base_revision, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(draftId, ownerUserId, nodeId, workspaceId, targetScope, bodyJson(validated.policy), current?.revision ?? null, now);
    const scopeId = targetScope === 'user' ? ownerUserId : targetScope === 'workspace' ? workspaceId : nodeId;
    return { ok: true, result: { version: 1, status: 'delegation_policy_proposed', draftId, scope: targetScope, scopeId, policy: validated.policy, current, ...inheritance } };
  });
}

function readDraftRow(ownerUserId: string, draftId: string): DraftRow | null {
  const row = getDb().prepare('SELECT * FROM delegation_policy_drafts WHERE id = ? AND owner_user_id = ?')
    .get(draftId, ownerUserId) as DraftRow | undefined;
  return row && chatWorkspace(ownerUserId, row.node_id) ? row : null;
}

/** A draft and what its scope holds now, or null. */
export function readDelegationDraft(ownerUserId: string, draftId: string): DelegationPolicyDraftResponseV1 | null {
  const row = readDraftRow(ownerUserId, draftId);
  const draft = row && toDraft(row);
  return draft ? { draft, current: readDelegationPolicy(ownerUserId, draftTarget(row)) ?? null, ...draftInheritance(ownerUserId, draftTarget(row), draft.policy) } : null;
}

function resolveDraft(row: DraftRow, status: 'confirmed' | 'discarded', now: number): DelegationPolicyDraftV1 {
  getDb().prepare('UPDATE delegation_policy_drafts SET status = ?, resolved_at = ? WHERE id = ?').run(status, now, row.id);
  return toDraft({ ...row, status, resolved_at: now })!;
}

/** The user confirmed the draft's card: its policy replaces the scope's, unless that changed since the proposal. */
export function confirmDelegationDraft(ownerUserId: string, draftId: string, now = Date.now()): ResolveDelegationDraftResult {
  return runInTransaction(() => {
    const row = readDraftRow(ownerUserId, draftId);
    const draft = row && toDraft(row);
    if (!row || !draft) return { ok: false, code: 'not_found' };
    if (draft.status !== 'pending') return { ok: false, code: 'draft_not_pending', draft };
    const written = writeDelegationPolicy(ownerUserId, draftTarget(row), draft.policy, draft.baseRevision, now);
    if (!written.ok) return written.code === 'policy_changed' ? written : { ok: false, code: 'not_found' };
    return { ok: true, draft: resolveDraft(row, 'confirmed', now), policy: written.policy };
  });
}

/** The user discarded the draft's card. */
export function discardDelegationDraft(ownerUserId: string, draftId: string, now = Date.now()): ResolveDelegationDraftResult {
  return runInTransaction(() => {
    const row = readDraftRow(ownerUserId, draftId);
    const draft = row && toDraft(row);
    if (!row || !draft) return { ok: false, code: 'not_found' };
    if (draft.status !== 'pending') return { ok: false, code: 'draft_not_pending', draft };
    return { ok: true, draft: resolveDraft(row, 'discarded', now) };
  });
}
