import { randomUUID } from 'node:crypto';
import {
  AgentDefinitionStatus,
  ARCHIVE_GROUP_PREFIX,
  edgeRowId,
  isAgentRunTerminal,
  WORKFLOW_LIMITS,
  type AgentDefinitionDtoV1,
  type AgentRunAttemptDtoV1,
  type AgentRunDtoV1,
  type AgentRunEventV1,
  type CreateAgentDefinitionRequestV1,
  type RuntimeProfileV1,
  type WorkflowChangedFileDto,
  type WorkflowChangesDto,
  agentRunChatSource,
} from 'michi-shared';
import {
  GitWorktreeEnvironment,
  type WorktreeApplyResult,
  type WorktreeChangedFile,
  type WorktreeChangesInput,
} from '../agents/runs/gitWorktreeEnvironment';
import { runInTransaction, getDb } from './db';
import { withCommandReceipt } from './commandReceipts';
import { AgentRunsRepository } from './agentRunsRepository';
import { AgentDefinitionService } from './agentDefinitionService';
import { workspaceOwnerMatches } from './agentOwner';
import { getMichiDataDir } from './dataDir';
import { saveEdge, saveNode, saveTree } from './dbRepository';
import type { WorkflowApplyHook, WorkflowWritingRun } from './workflows/executors';
import type { AgentRunWorkspaceResolver } from '../agents/runs/ports';
import type { RunGitHandoff } from '../agents/runs/runGitHandoff';
import { log } from './logger';
import { writeNodeServiceTier } from './chatServiceTier';
import type { ChatHub } from '../agents/chatHub';
import type { AgentRunCoordinator } from '../agents/runs/agentRunCoordinator';
import { AgentRunChatSession } from '../agents/runs/agentRunChatSession';
import { agentRunChatTurnId } from './agentRunChatIdentity';
import { acquireSessionRestoreLock } from './nativeResume';
import { registerSession, peekLiveSession, dropSession } from '../agents/sessionRegistry';
import { getNode, getWorkspace, isTreeArchived } from './dbRepository';
import { structureEvents } from './structureEvents';

export interface OpenAgentRunChatRequestV1 { version: 1; workspaceId: string }
export interface OpenAgentRunChatResultV1 {
  version: 1; runId: string; workspaceId: string; nodeId: string; treeId: string;
  parentNodeId: string | null; created: boolean;
}

export interface SaveAgentRunAsDefinitionRequestV1 {
  version: 1;
  workspaceId: string;
  name?: string;
}

export interface SaveAgentRunAsDefinitionResultV1 {
  version: 1;
  runId: string;
  definition: AgentDefinitionDtoV1;
}

export interface AgentRunChangesRequestV1 {
  version: 1;
  workspaceId: string;
}

/** A finished worktree Run's changes and what became of them: agent_runs.apply_status and apply_json (U12). */
export interface AgentRunChangesV1 {
  version: 1;
  runId: string;
  /** pending until Apply or Discard; conflict when Apply left the Run's changes out. */
  status: 'pending' | 'applied' | 'discarded' | 'conflict';
  files: WorkflowChangedFileDto[];
  /** The files that did not apply, when status is conflict. */
  conflicts: string[];
  /** Why Apply could not run at all (workflow end only); the Run stays as it was. */
  error?: string;
}

/** What applying a workflow's Runs did: one entry per worktree Run in the order given, and the card's summary. */
export interface AgentRunChangesBatchV1 {
  runs: AgentRunChangesV1[];
  /** null when none of the Runs had a worktree. */
  changes: WorkflowChangesDto | null;
}

interface WorktreeChangesPort {
  listChanges(input: WorktreeChangesInput): Promise<WorktreeChangedFile[]>;
  applyChanges(input: WorktreeChangesInput): Promise<WorktreeApplyResult>;
  discardWorktree(worktreePath: string): Promise<{ removed: boolean }>;
}

export class AgentRunActionError extends Error {
  constructor(readonly code: 'not_found' | 'parent_unavailable' | 'invalid_action', message: string) {
    super(message);
    this.name = 'AgentRunActionError';
  }
}

interface RunSource {
  getRun(ownerUserId: string, runId: string): AgentRunDtoV1 | null;
  listAttempts(ownerUserId: string, runId: string): AgentRunAttemptDtoV1[];
  listEvents(ownerUserId: string, runId: string, afterSeq?: number, limit?: number): AgentRunEventV1[];
  getInteraction: AgentRunsRepository['getInteraction'];
}

interface DefinitionCreator {
  create(ownerUserId: string, request: CreateAgentDefinitionRequestV1, operationId?: string): Promise<AgentDefinitionDtoV1>;
}

export interface AgentRunActionsDeps {
  runs?: RunSource;
  chat?: { hub: Pick<ChatHub, 'startRequestedSelfTurn' | 'requestedTurnStatus' | 'onTurnFinalized'>; coordinator: AgentRunCoordinator };
  definitions?: DefinitionCreator;
  worktrees?: WorktreeChangesPort;
  now?: () => number;
  nextId?: (kind: 'node' | 'tree') => string;
}

export class AgentRunActionsService {
  private readonly runs: RunSource;
  private readonly definitions: DefinitionCreator;
  private readonly worktrees: WorktreeChangesPort;
  private readonly now: () => number;
  private readonly nextId: (kind: 'node' | 'tree') => string;

  constructor(private readonly deps: AgentRunActionsDeps = {}) {
    this.runs = deps.runs ?? new AgentRunsRepository();
    this.definitions = deps.definitions ?? new AgentDefinitionService();
    this.worktrees = deps.worktrees ?? new GitWorktreeEnvironment({ dataRoot: getMichiDataDir() });
    this.now = deps.now ?? Date.now;
    this.nextId = deps.nextId ?? ((kind) => `${kind[0]}-${randomUUID()}`);
  }

  async openAsChat(ownerUserId: string, runId: string, request: OpenAgentRunChatRequestV1,
    operationId: string): Promise<OpenAgentRunChatResultV1> {
    const run = this.requireRun(ownerUserId, runId, request.workspaceId);
    const chat = this.deps.chat;
    if (!chat) throw new Error('Agent Run chat is unavailable.');
    const profile = this.continuationProfile(ownerUserId, run);
    const result = runInTransaction((): OpenAgentRunChatResultV1 => {
      const workspace = ownedWorkspace(ownerUserId, request.workspaceId);
      const now = this.now();
      // Receipts validate key reuse. The living node, not an old receipt, decides
      // the answer after deletion and whether this call created it.
      withCommandReceipt({ ledgerId: workspace.id, operationId: `agent-run-action:open:${operationId}`,
        request: { runId, request }, now }, () => true);
      const existing = getDb().prepare(`SELECT id, tree_id, parent_node_id FROM nodes
        WHERE workspace_id = ? AND origin_job_id = ? AND (deleted_at IS NULL OR deletion_group_id GLOB ?) AND purged_at IS NULL`)
        .get(workspace.id, agentRunChatSource(runId), `${ARCHIVE_GROUP_PREFIX}*`) as { id: string; tree_id: string; parent_node_id: string | null } | undefined;
      if (existing) return { version: 1, runId, workspaceId: workspace.id, nodeId: existing.id,
        treeId: existing.tree_id, parentNodeId: existing.parent_node_id, created: false };
      getDb().prepare('UPDATE nodes SET origin_job_id = NULL WHERE workspace_id = ? AND origin_job_id = ?').run(workspace.id, agentRunChatSource(runId));
      const parent = this.resolveParent(ownerUserId, run);
      const nodeId = this.nextId('node');
      const treeId = parent?.treeId ?? this.nextId('tree');
      if (!parent) saveTree({ id: treeId, workspace_id: workspace.id, root_node_id: nodeId, last_active_at: now, created_at: now });
      // The existing branch writer inherits restrictions and records the fork boundary.
      saveNode({
        id: nodeId, workspace_id: workspace.id, tree_id: treeId, parent_node_id: parent?.nodeId ?? null,
        kind: 'chat', title: run.title || run.effectiveDefinition.name, status: 'idle', minimized: 0,
        spawned_by_agent: 0, created_at: now,
        ...(profile ? { runtime_id: profile.runtimeId, provider_id: profile.providerId ?? null,
          model_id: profile.modelId ?? null, reasoning: profile.reasoning ?? null } : {}),
      });
      // Person-opened, so no scheduled/Michi origin or draft. No native Run binding is adopted.
      // Fresh: the agent knew its task, never the conversation that started it.
      getDb().prepare('UPDATE nodes SET origin_job_id = ?, fresh_context = 1 WHERE id = ?').run(agentRunChatSource(runId), nodeId);
      if (profile) writeNodeServiceTier(nodeId, profile.serviceTier ?? null, ownerUserId);
      if (parent) saveEdge({ id: edgeRowId('branch', parent.nodeId, nodeId), workspace_id: workspace.id,
        source_node_id: parent.nodeId, target_node_id: nodeId, kind: 'branch',
        anchor_message_id: run.parentMessageId, created_at: now });
      getDb().prepare('UPDATE trees SET last_active_at = ? WHERE id = ? AND workspace_id = ?').run(now, treeId, workspace.id);
      getDb().prepare('UPDATE workspaces SET active_tree_id = ?, persistence_version = 2 WHERE id = ?').run(treeId, workspace.id);
      return { version: 1, runId, workspaceId: workspace.id, nodeId, treeId, parentNodeId: parent?.nodeId ?? null, created: true };
    });
    const release = await acquireSessionRestoreLock(result.nodeId);
    try {
      const turnId = agentRunChatTurnId(result.nodeId);
      const node = getNode(result.nodeId);
      if (chat.hub.requestedTurnStatus(turnId) !== null || node?.deleted_at || node?.status === 'archived' || isTreeArchived(result.treeId)) return result;
      const session = new AgentRunChatSession(result.nodeId, run, this.runs, chat.coordinator.events, chat.coordinator,
        profile ?? run.effectiveDefinition.runtimeProfile);
      registerSession(session, ownerUserId, undefined, { onDrop: () => session.detach() });
      // Without an owner: on the desktop no change names one, and a frame is matched by its workspace here.
      const stopStructure = structureEvents.subscribe({ send: event => {
        if (!event.changes.some(change => change.workspaceId === result.workspaceId)) return;
        const node = getNode(result.nodeId);
        const workspace = getWorkspace(result.workspaceId);
        if (!node || node.deleted_at || node.purged_at || node.status === 'archived'
          || !workspace || workspace.deleted_at || workspace.archived_at || isTreeArchived(result.treeId)) session.detach();
      } });
      let stopFinalized = () => {};
      const releaseSession = () => {
        stopStructure();
        stopFinalized();
        session.detach();
        if (peekLiveSession(result.nodeId) === session) dropSession(result.nodeId);
      };
      // A forced Stop can finalize the turn before its iterator settles.
      stopFinalized = chat.hub.onTurnFinalized(turn => { if (turn.turnId === turnId) releaseSession(); });
      try {
        const started = await chat.hub.startRequestedSelfTurn({
          nodeId: result.nodeId, chatId: result.nodeId, ownerUserId, turnId, session,
          text: run.task, displayText: run.task,
          ...(result.parentNodeId ? { userMetadata: { startedFrom: { kind: 'thread' as const,
            fromNodeId: result.parentNodeId, fromTitle: getNode(result.parentNodeId)?.title ?? '', agentRun: true as const } } } : {}),
          shouldStart: () => { const current = getNode(result.nodeId); return !!current && !current.deleted_at && !current.purged_at && !isTreeArchived(result.treeId); },
        });
        void started.done.finally(releaseSession).catch(() => {});
      } catch (error) {
        releaseSession();
        throw error;
      }
    } finally { release(); }
    return result;
  }

  async saveAsAgent(ownerUserId: string, runId: string, request: SaveAgentRunAsDefinitionRequestV1,
    operationId: string): Promise<SaveAgentRunAsDefinitionResultV1> {
    const run = this.requireRun(ownerUserId, runId, request.workspaceId);
    if (run.definitionId !== null) {
      throw new AgentRunActionError('invalid_action', 'Only an ephemeral Run can be saved as a new Custom Agent Draft.');
    }
    const snapshot = structuredClone(run.effectiveDefinition);
    const refs = snapshot.capabilitySnapshot.entries;
    const createRequest: CreateAgentDefinitionRequestV1 = {
      version: 1,
      scope: 'workspace',
      workspaceId: request.workspaceId,
      name: request.name?.trim() || snapshot.name,
      description: snapshot.description,
      instructions: snapshot.instructions,
      runtimeProfile: snapshot.runtimeProfile,
      fallbackChain: snapshot.fallbackChain,
      toolRefs: refs.filter((entry) => entry.kind === 'tool').map((entry) => entry.id),
      skillRefs: refs.filter((entry) => entry.kind === 'skill').map((entry) => entry.id),
      mcpServerRefs: refs.filter((entry) => entry.kind === 'mcp_server').map((entry) => entry.id),
      permissionPolicy: snapshot.permissionPolicy,
      contextPolicy: snapshot.contextPolicy,
      defaultRunTtlMs: null,
    };
    const definition = await this.definitions.create(ownerUserId, createRequest,
      `agent-run-action:save:${runId}:${operationId}`);
    if (definition.status !== AgentDefinitionStatus.Draft) {
      throw new Error('Save-as-Agent must create a Draft Definition');
    }
    return { version: 1, runId, definition };
  }

  /** The files a finished worktree Run changed, and whether they were applied or discarded. */
  async changes(ownerUserId: string, runId: string, request: AgentRunChangesRequestV1): Promise<AgentRunChangesV1> {
    const run = this.requireWorktreeRun(ownerUserId, runId, request.workspaceId);
    const record = readApplyRecord(ownerUserId, runId);
    if (record.status === 'applied' || record.status === 'discarded') return record;
    const files = await this.worktrees.listChanges(worktreeTarget(run, workspaceFolder(request.workspaceId)));
    return { ...record, files };
  }

  /**
   * Applies a finished worktree Run's changes into its workspace's checkout and
   * removes the worktree. On a conflict nothing is applied: the Run is marked
   * conflict with the files that did not apply, and keeps its worktree.
   */
  async apply(ownerUserId: string, runId: string, request: AgentRunChangesRequestV1): Promise<AgentRunChangesV1> {
    const run = this.requireWorktreeRun(ownerUserId, runId, request.workspaceId);
    const target = worktreeTarget(run, workspaceFolder(request.workspaceId));
    return serializePerWorkspace(request.workspaceId, async () => {
      const current = readApplyRecord(ownerUserId, runId);
      if (current.status === 'applied') return current;
      if (current.status === 'discarded') throw new AgentRunActionError('invalid_action', 'This Run\'s changes were discarded.');
      const result = await this.worktrees.applyChanges(target);
      return writeApplyRecord(ownerUserId, runId, {
        status: result.status, files: result.files, conflicts: result.status === 'conflict' ? result.conflicts : [],
      }, this.now());
    });
  }

  /** Removes a finished Run's worktree without applying its changes. */
  async discard(ownerUserId: string, runId: string, request: AgentRunChangesRequestV1): Promise<AgentRunChangesV1> {
    const run = this.requireWorktreeRun(ownerUserId, runId, request.workspaceId);
    return serializePerWorkspace(request.workspaceId, async () => {
      const current = readApplyRecord(ownerUserId, runId);
      if (current.status === 'discarded') return current;
      if (current.status === 'applied') throw new AgentRunActionError('invalid_action', 'This Run\'s changes were already applied.');
      await this.worktrees.discardWorktree(run.executionEnvironment.cwd);
      return writeApplyRecord(ownerUserId, runId, { status: 'discarded', files: current.files, conflicts: [] }, this.now());
    });
  }

  /** Discards each worktree Run's changes that were not applied, in the order given; an applied one stays as it is. */
  async discardInOrder(ownerUserId: string, workspaceId: string, runIds: readonly string[]): Promise<AgentRunChangesV1[]> {
    const runs: AgentRunChangesV1[] = [];
    for (const runId of runIds) {
      const run = this.runs.getRun(ownerUserId, runId);
      if (!run || run.workspaceId !== workspaceId || run.executionEnvironment.kind !== 'git_worktree') continue;
      const current = readApplyRecord(ownerUserId, runId);
      if (current.status === 'applied' || current.status === 'discarded') { runs.push(current); continue; }
      try {
        runs.push(await this.discard(ownerUserId, runId, { version: 1, workspaceId }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        runs.push({ ...readApplyRecord(ownerUserId, runId), error: message.slice(0, WORKFLOW_LIMITS.error) });
      }
    }
    return runs;
  }

  /** See applyAgentRunChangesInOrder. */
  async applyInOrder(ownerUserId: string, workspaceId: string, runIds: readonly string[]): Promise<AgentRunChangesBatchV1> {
    const runs: AgentRunChangesV1[] = [];
    for (const runId of runIds) {
      const run = this.runs.getRun(ownerUserId, runId);
      if (!run || run.workspaceId !== workspaceId || run.executionEnvironment.kind !== 'git_worktree') continue;
      const current = readApplyRecord(ownerUserId, runId);
      if (current.status === 'discarded') { runs.push(current); continue; }
      try {
        runs.push(await this.apply(ownerUserId, runId, { version: 1, workspaceId }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        runs.push({ ...readApplyRecord(ownerUserId, runId), error: message.slice(0, WORKFLOW_LIMITS.error) });
      }
    }
    return { runs, changes: summarizeChanges(runs) };
  }

  private requireWorktreeRun(ownerUserId: string, runId: string, workspaceId: string): AgentRunDtoV1 {
    const run = this.requireRun(ownerUserId, runId, workspaceId);
    if (run.executionEnvironment.kind !== 'git_worktree') {
      throw new AgentRunActionError('invalid_action', 'This Run worked in the workspace itself; it has no worktree changes.');
    }
    if (!isAgentRunTerminal(run.status)) throw new AgentRunActionError('invalid_action', 'This Run is still working; its changes can be applied once it ends.');
    return run;
  }

  private requireRun(ownerUserId: string, runId: string, workspaceId: string): AgentRunDtoV1 {
    const run = this.runs.getRun(ownerUserId, runId);
    if (!run || run.workspaceId !== workspaceId || !ownedWorkspaceOrNull(ownerUserId, workspaceId)) {
      throw new AgentRunActionError('not_found', 'Agent Run not found.');
    }
    return run;
  }

  private continuationProfile(ownerUserId: string, run: AgentRunDtoV1): RuntimeProfileV1 {
    // Preserve the last actual attempt even if its runtime is temporarily unavailable.
    return this.runs.listAttempts(ownerUserId, run.id).at(-1)?.runtimeProfile ?? run.effectiveDefinition.runtimeProfile;
  }

  private resolveParent(ownerUserId: string, initial: AgentRunDtoV1): { nodeId: string; treeId: string } | null {
    let run: AgentRunDtoV1 | null = initial;
    const seen = new Set<string>();
    while (run && !seen.has(run.id)) {
      seen.add(run.id);
      let parentNodeId = run.parentNodeId;
      if (!parentNodeId && run.workflowRunId) {
        const workflow = getDb().prepare(`SELECT caller_node_id AS node_id FROM multi_model_runs
          WHERE id = ? AND owner_user_id = ? AND workspace_id = ?
          UNION ALL SELECT node_id FROM workflow_runs WHERE id = ? AND owner_user_id = ? AND workspace_id = ? LIMIT 1`)
          .get(run.workflowRunId, ownerUserId, initial.workspaceId, run.workflowRunId, ownerUserId, initial.workspaceId) as { node_id: string | null } | undefined;
        parentNodeId = workflow?.node_id ?? null;
      }
      if (parentNodeId) {
        const row = getDb().prepare(`SELECT n.id, n.tree_id, w.owner_user_id FROM nodes n
          JOIN workspaces w ON w.id = n.workspace_id
          JOIN trees t ON t.id = n.tree_id AND t.workspace_id = n.workspace_id
          WHERE n.id = ? AND n.workspace_id = ? AND n.deleted_at IS NULL
            AND n.purged_at IS NULL AND w.deleted_at IS NULL AND w.purged_at IS NULL
            AND t.archived_at IS NULL`).get(
          parentNodeId, initial.workspaceId,
        ) as { id: string; tree_id: string | null; owner_user_id: string | null } | undefined;
        if (row?.tree_id && workspaceOwnerMatches(row.owner_user_id, ownerUserId)) {
          return { nodeId: row.id, treeId: row.tree_id };
        }
        return null;
      }
      run = run.parentRunId ? this.runs.getRun(ownerUserId, run.parentRunId) : null;
    }
    return null;
  }
}

function ownedWorkspaceOrNull(ownerUserId: string, workspaceId: string): { id: string } | null {
  const row = getDb().prepare('SELECT id, owner_user_id FROM workspaces WHERE id = ? AND deleted_at IS NULL AND purged_at IS NULL')
    .get(workspaceId) as { id: string; owner_user_id: string | null } | undefined;
  if (!row) return null;
  if (!workspaceOwnerMatches(row.owner_user_id, ownerUserId)) return null;
  return { id: row.id };
}

function ownedWorkspace(ownerUserId: string, workspaceId: string): { id: string } {
  const workspace = ownedWorkspaceOrNull(ownerUserId, workspaceId);
  if (!workspace) throw new AgentRunActionError('not_found', 'Workspace not found.');
  return workspace;
}

/**
 * Workflow end (A7, decided 11-24): applies the Runs' worktree changes into the
 * workspace's checkout one at a time, in the order given (the workflow's effect
 * order). A Run that conflicts is left out and listed, and the Runs after it
 * still apply. Runs without a worktree are skipped.
 */
export function applyAgentRunChangesInOrder(
  input: { ownerUserId: string; workspaceId: string; agentRunIds: readonly string[] },
  actions: AgentRunActionsService = new AgentRunActionsService(),
): Promise<AgentRunChangesBatchV1> {
  return actions.applyInOrder(input.ownerUserId, input.workspaceId, input.agentRunIds);
}

/**
 * The script workflow's end-of-run hook (services/workflows/service.ts):
 * applies its writing steps' worktrees in effect order, and the summary
 * becomes the card's Changes (U12). Null when no step wrote in a worktree.
 */
export function workflowApplyHook(actions: AgentRunActionsService = new AgentRunActionsService()): WorkflowApplyHook {
  return async (run) => {
    if (run.writingRuns.length === 0) return null;
    const batch = await applyAgentRunChangesInOrder({
      ownerUserId: run.ownerUserId,
      workspaceId: run.workspaceId,
      agentRunIds: run.writingRuns.map((writing) => writing.agentRunId),
    }, actions);
    return withStepNodes(batch.changes, run.writingRuns);
  };
}

/**
 * The script workflow card's Discard (U12): removes the writing steps'
 * worktrees that were not applied, one at a time; the summary becomes the
 * card's Changes. Null when no step wrote in a worktree.
 */
export function workflowDiscardHook(actions: AgentRunActionsService = new AgentRunActionsService()): WorkflowApplyHook {
  return async (run) => {
    if (run.writingRuns.length === 0) return null;
    const runs = await actions.discardInOrder(run.ownerUserId, run.workspaceId, run.writingRuns.map((writing) => writing.agentRunId));
    return withStepNodes(summarizeChanges(runs), run.writingRuns);
  };
}

/** A conflict named by its step's node on the card, so the card lists it by the step's name. */
function withStepNodes(changes: WorkflowChangesDto | null, writingRuns: readonly WorkflowWritingRun[]): WorkflowChangesDto | null {
  if (!changes?.conflicts) return changes;
  const nodeOf = new Map(writingRuns.map((writing) => [writing.agentRunId, writing.nodeId]));
  return { ...changes, conflicts: changes.conflicts.map((conflict) => {
    const nodeId = conflict.nodeId ?? nodeOf.get(conflict.agentRunId);
    return nodeId ? { ...conflict, nodeId } : conflict;
  }) };
}

interface ApplyRecordJsonV1 { version: 1; files: WorkflowChangedFileDto[]; conflicts: string[]; at: number; noChanges?: true }

export function readApplyRecord(ownerUserId: string, runId: string): AgentRunChangesV1 {
  const row = getDb().prepare('SELECT apply_status, apply_json FROM agent_runs WHERE id = ? AND owner_user_id = ?')
    .get(runId, ownerUserId) as { apply_status: AgentRunChangesV1['status'] | null; apply_json: string | null } | undefined;
  const json = (row?.apply_json ? JSON.parse(row.apply_json) : {}) as Partial<ApplyRecordJsonV1>;
  return { version: 1, runId, status: row?.apply_status ?? 'pending', files: json.files ?? [], conflicts: json.conflicts ?? [] };
}

function writeApplyRecord(ownerUserId: string, runId: string,
  record: Pick<AgentRunChangesV1, 'status' | 'files' | 'conflicts'>, now: number, noChanges = false): AgentRunChangesV1 {
  const json: ApplyRecordJsonV1 = { version: 1, files: record.files, conflicts: record.conflicts, at: now, ...(noChanges && { noChanges: true }) };
  getDb().prepare('UPDATE agent_runs SET apply_status = ?, apply_json = ? WHERE id = ? AND owner_user_id = ?')
    .run(record.status, JSON.stringify(json), runId, ownerUserId);
  return { version: 1, runId, ...record };
}

/** The workspace's folder as the database has it: the one checkout its Runs' changes go into. */
function workspaceFolder(workspaceId: string): string {
  const row = getDb().prepare('SELECT cwd FROM workspaces WHERE id = ?').get(workspaceId) as { cwd: string | null } | undefined;
  if (!row?.cwd) throw new AgentRunActionError('invalid_action', 'This workspace has no folder to apply the changes into.');
  return row.cwd;
}

function worktreeTarget(run: AgentRunDtoV1, targetCwd: string): WorktreeChangesInput {
  return { worktreePath: run.executionEnvironment.cwd, baseCommit: run.executionEnvironment.baseCommit ?? '', targetCwd };
}

function settledGitHandoff(run: AgentRunDtoV1): RunGitHandoff | null {
  const row = getDb().prepare(`SELECT apply_status, json_extract(apply_json, '$.noChanges') AS no_changes
    FROM agent_runs WHERE id = ? AND owner_user_id = ? AND workspace_id = ?`)
    .get(run.id, run.ownerUserId, run.workspaceId) as { apply_status: string | null; no_changes: number | null } | undefined;
  if (!row) return { status: 'unavailable', reason: 'The Run record has been removed.' };
  if (row.no_changes === 1) return { status: 'no_changes' };
  if (row.apply_status === 'applied' || row.apply_status === 'discarded') return { status: row.apply_status };
  return null;
}

/** The coordinator releases empty worktrees on settlement. Workflow hooks own any changes in script steps. */
export function createRunGitHandoffResolver(worktrees: Pick<GitWorktreeEnvironment, 'gitHandoff' | 'discardWorktree'>,
  workspaces: AgentRunWorkspaceResolver) {
  return async (run: AgentRunDtoV1, releaseEmpty = false): Promise<RunGitHandoff | null> => {
    if ((run.workflowRunId && !releaseEmpty) || run.executionEnvironment.kind !== 'git_worktree' || !isAgentRunTerminal(run.status)) return null;
    return serializePerWorkspace<RunGitHandoff>(run.workspaceId, async () => {
      if (run.executionEnvironment.sourceWorkspaceId !== run.workspaceId || !ownedWorkspaceOrNull(run.ownerUserId, run.workspaceId)) {
        return { status: 'unavailable', reason: 'The Run workspace is unavailable.' };
      }
      const settled = settledGitHandoff(run);
      if (settled) return settled;
      const outcome = run.status === 'completed' ? run.resultBundle?.status ?? 'missing' : run.status;
      const reason = run.workflowRunId ? 'The workflow handles this step’s changes.'
        : outcome === 'completed' ? null : `Run result: ${outcome}. Review the worktree before integrating partial changes.`;
      const workspace = workspaces.resolve(run.ownerUserId, run.workspaceId);
      const handoff = await worktrees.gitHandoff(worktreeTarget(run, workspace.cwd), run.id, reason);
      // A second backend may have settled the worktree while Git was reading it.
      if (!releaseEmpty || handoff.status !== 'no_changes') return settledGitHandoff(run) ?? handoff;
      // The lease receipt goes away with RELEASING. Commit the verified outcome before starting removal.
      const concurrent = runInTransaction(() => {
        const existing = settledGitHandoff(run);
        if (existing) return existing;
        writeApplyRecord(run.ownerUserId, run.id, { status: 'applied', files: [], conflicts: [] }, Date.now(), true);
        return null;
      });
      if (concurrent) return concurrent;
      try {
        await worktrees.discardWorktree(run.executionEnvironment.cwd);
        log.info('chat', 'Released empty Agent Run worktree', { runId: run.id });
      } catch (error) {
        log.warn('chat', 'Empty Agent Run worktree cleanup failed', { runId: run.id, error: String(error) });
      }
      return handoff;
    }).catch((): RunGitHandoff => ({ status: 'unavailable', reason: 'The Run workspace or its Git state could not be read.' }));
  };
}

/**
 * Pins a finished Run's result and removes its checkout, as retention does a day after the Run ends:
 * Changes, Apply and the Parent's handoff then read the pinned commit. A partial result is never
 * pinned and keeps its checkout for review; an empty one is released as settlement releases it.
 */
export function createRunCheckoutRelease(worktrees: Pick<GitWorktreeEnvironment, 'releaseCheckout'>,
  workspaces: AgentRunWorkspaceResolver, gitHandoff: (run: AgentRunDtoV1, releaseEmpty: boolean) => Promise<RunGitHandoff | null>) {
  return async (run: AgentRunDtoV1): Promise<boolean> => {
    if (run.workflowRunId || run.executionEnvironment.kind !== 'git_worktree' || !isAgentRunTerminal(run.status)) return false;
    if ((await gitHandoff(run, true))?.status !== 'ready') return false;
    return serializePerWorkspace(run.workspaceId, async () => {
      // Apply or Discard may have settled it since; either already removed its worktree.
      if (settledGitHandoff(run)) return false;
      const released = await worktrees.releaseCheckout(worktreeTarget(run, workspaces.resolve(run.ownerUserId, run.workspaceId).cwd));
      if (released) log.info('chat', 'Released finished Agent Run checkout', { runId: run.id });
      return released;
    });
  };
}

const applyQueues = new Map<string, Promise<void>>();

/** One Apply or Discard at a time per workspace, since its Runs all apply into its one checkout. */
function serializePerWorkspace<T>(workspaceId: string, task: () => Promise<T>): Promise<T> {
  const result = (applyQueues.get(workspaceId) ?? Promise.resolve()).then(task);
  const settled = result.then(() => undefined, () => undefined);
  applyQueues.set(workspaceId, settled);
  void settled.then(() => { if (applyQueues.get(workspaceId) === settled) applyQueues.delete(workspaceId); });
  return result;
}

/** The card's U12 summary: files across the Runs, and each Run that was left out with its files. */
function summarizeChanges(runs: readonly AgentRunChangesV1[]): WorkflowChangesDto | null {
  if (runs.length === 0) return null;
  const totals = new Map<string, WorkflowChangedFileDto>();
  for (const file of runs.flatMap((run) => run.files)) {
    const seen = totals.get(file.path);
    totals.set(file.path, { path: file.path, added: (seen?.added ?? 0) + file.added, removed: (seen?.removed ?? 0) + file.removed });
  }
  const all = [...totals.values()];
  const rest = all.slice(WORKFLOW_LIMITS.changedFiles);
  const left = runs.filter((run) => run.status === 'conflict' || run.error !== undefined);
  const settled = runs.every((run) => run.status === 'applied' || run.status === 'discarded');
  const status = left.length > 0 ? 'conflict'
    : runs.every((run) => run.status === 'discarded') ? 'discarded'
      : settled ? 'applied' : 'pending';
  return {
    status,
    worktrees: runs.length,
    files: all.slice(0, WORKFLOW_LIMITS.changedFiles),
    ...(rest.length > 0 ? { moreFiles: {
      count: rest.length,
      added: rest.reduce((sum, file) => sum + file.added, 0),
      removed: rest.reduce((sum, file) => sum + file.removed, 0),
    } } : {}),
    ...(left.length > 0 ? { conflicts: left.slice(0, WORKFLOW_LIMITS.conflicts).map((run) => ({
      agentRunId: run.runId,
      files: (run.conflicts.length > 0 ? run.conflicts : run.files.map((file) => file.path)).slice(0, WORKFLOW_LIMITS.changedFiles),
    })) } : {}),
  };
}
