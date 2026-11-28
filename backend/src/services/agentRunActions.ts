import { randomUUID } from 'node:crypto';
import {
  AgentDefinitionStatus,
  edgeRowId,
  isAgentRunTerminal,
  WORKFLOW_LIMITS,
  type AgentDefinitionDtoV1,
  type AgentRunDtoV1,
  type AgentRunEventV1,
  type CreateAgentDefinitionRequestV1,
  type WorkflowChangedFileDto,
  type WorkflowChangesDto,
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

export type AgentRunContinueFallback = 'error' | 'new_thread';

export interface ContinueAgentRunRequestV1 {
  version: 1;
  workspaceId: string;
  includeTask: boolean;
  includeResult: boolean;
  includeTranscript: boolean;
  fallback: AgentRunContinueFallback;
}

export interface ContinueAgentRunResultV1 {
  version: 1;
  runId: string;
  workspaceId: string;
  nodeId: string;
  treeId: string;
  parentNodeId: string | null;
  mode: 'branch' | 'new_thread';
  imported: { task: boolean; result: boolean; transcript: boolean };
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
  listEvents(ownerUserId: string, runId: string, afterSeq?: number, limit?: number): AgentRunEventV1[];
}

interface DefinitionCreator {
  create(ownerUserId: string, request: CreateAgentDefinitionRequestV1, operationId?: string): Promise<AgentDefinitionDtoV1>;
}

export interface AgentRunActionsDeps {
  runs?: RunSource;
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

  constructor(deps: AgentRunActionsDeps = {}) {
    this.runs = deps.runs ?? new AgentRunsRepository();
    this.definitions = deps.definitions ?? new AgentDefinitionService();
    this.worktrees = deps.worktrees ?? new GitWorktreeEnvironment({ dataRoot: getMichiDataDir() });
    this.now = deps.now ?? Date.now;
    this.nextId = deps.nextId ?? ((kind) => `${kind[0]}-${randomUUID()}`);
  }

  continueAsBranch(ownerUserId: string, runId: string, request: ContinueAgentRunRequestV1,
    operationId: string): ContinueAgentRunResultV1 {
    const run = this.requireRun(ownerUserId, runId, request.workspaceId);
    if (!request.includeTask && !request.includeResult && !request.includeTranscript) {
      throw new AgentRunActionError('invalid_action', 'Select at least one Run context item to import.');
    }
    const parent = this.resolveParent(ownerUserId, run);
    if (!parent && request.fallback === 'error') {
      throw new AgentRunActionError('parent_unavailable',
        'The Parent conversation is unavailable. Continue as a new thread instead.');
    }
    const events = request.includeTranscript ? this.runs.listEvents(ownerUserId, runId, -1, 1_000) : [];
    const prompt = buildContinuationPrompt(run, events, request);
    return runInTransaction(() => {
      const workspace = ownedWorkspace(ownerUserId, request.workspaceId);
      const now = this.now();
      return withCommandReceipt({
        ledgerId: workspace.id, operationId: `agent-run-action:continue:${operationId}`, request: { runId, request }, now,
      }, (): ContinueAgentRunResultV1 => {
        const nodeId = this.nextId('node');
        const treeId = parent?.treeId ?? this.nextId('tree');
        const edgeId = parent ? edgeRowId('branch', parent.nodeId, nodeId) : null;
        if (!parent) saveTree({ id: treeId, workspace_id: workspace.id, root_node_id: nodeId, last_active_at: now, created_at: now });
        // saveNode and saveEdge give the branch what every branch inherits: its parent's
        // Scheduled-only and maintenance markers and the fork boundary.
        saveNode({
          id: nodeId, workspace_id: workspace.id, tree_id: treeId, parent_node_id: parent?.nodeId ?? null, kind: 'chat',
          // A new thread's name is its root's title.
          title: `${parent ? 'Continue' : 'Run'} · ${run.effectiveDefinition.name}`,
          status: 'idle', minimized: 0, spawned_by_agent: 0,
          composer_draft: JSON.stringify({ value: prompt, mentions: [] }), created_at: now,
        });
        if (parent && edgeId) {
          saveEdge({ id: edgeId, workspace_id: workspace.id, source_node_id: parent.nodeId, target_node_id: nodeId,
            kind: 'branch', anchor_message_id: run.parentMessageId, created_at: now });
        }
        getDb().prepare('UPDATE trees SET last_active_at = ? WHERE id = ? AND workspace_id = ?')
          .run(now, treeId, workspace.id);
        getDb().prepare('UPDATE workspaces SET active_tree_id = ?, persistence_version = 2 WHERE id = ?')
          .run(treeId, workspace.id);
        const result: ContinueAgentRunResultV1 = {
          version: 1, runId, workspaceId: workspace.id, nodeId, treeId,
          parentNodeId: parent?.nodeId ?? null, mode: parent ? 'branch' : 'new_thread',
          imported: { task: request.includeTask, result: request.includeResult, transcript: request.includeTranscript },
        };
        return result;
      });
    });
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

  private resolveParent(ownerUserId: string, initial: AgentRunDtoV1): { nodeId: string; treeId: string } | null {
    let run: AgentRunDtoV1 | null = initial;
    const seen = new Set<string>();
    while (run && !seen.has(run.id)) {
      seen.add(run.id);
      if (run.parentNodeId) {
        const row = getDb().prepare(`SELECT n.id, n.tree_id, w.owner_user_id FROM nodes n
          JOIN workspaces w ON w.id = n.workspace_id
          JOIN trees t ON t.id = n.tree_id AND t.workspace_id = n.workspace_id
          WHERE n.id = ? AND n.workspace_id = ? AND n.deleted_at IS NULL
            AND n.purged_at IS NULL AND w.deleted_at IS NULL AND w.purged_at IS NULL
            AND t.archived_at IS NULL`).get(
          run.parentNodeId, initial.workspaceId,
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

function readApplyRecord(ownerUserId: string, runId: string): AgentRunChangesV1 {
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

function buildContinuationPrompt(run: AgentRunDtoV1, events: AgentRunEventV1[], request: ContinueAgentRunRequestV1): string {
  const sections = [
    `Continue from durable Agent Run ${run.id} (${run.effectiveDefinition.name}).`,
    'This is a separate ordinary conversation branch. Use the selected material below as reference; do not imply that the Run transcript became Branch history.',
  ];
  if (request.includeTask) sections.push(`## Selected Run task\n${run.task}`);
  if (request.includeResult) sections.push(`## Selected Result Bundle\n${run.resultBundle ? JSON.stringify(run.resultBundle) : `No Result Bundle was recorded. Run status: ${run.status}.`}`);
  if (request.includeTranscript) {
    const transcript = events.map((event) => `[${event.seq} ${event.type}] ${JSON.stringify(event.payload)}`).join('\n').slice(0, 32_000);
    sections.push(`## Selected Run transcript\n${transcript || 'No transcript events were recorded.'}`);
  }
  return sections.join('\n\n');
}
