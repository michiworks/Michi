import {
  AGENT_RUN_LIMITS,
  DELEGATION_SCOPES,
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunCompletionMode,
  AgentRunInvocationMode,
  AgentRunStatus,
  AgentRunWaitingReason,
  isDelegatedSubagentRun,
  type AgentDefinitionDtoV1,
  type AgentRunDtoV1,
  type AgentRunInputRequestV1,
  type AgentRunInteractionDtoV1,
  type AgentRunListQueryV1,
  type AgentRunWatchDtoV1,
  type DelegationPolicyProblem,
  type DelegationPolicyV1,
  type DelegationScope,
  type EffectiveCapabilitySnapshotV1,
  type ResultBundleV1,
  type RunPermissionDenial,
  type WatchConditionV1,
  isTerminalRunStatus as isTerminalUnifiedRunStatus,
  type RunSummaryV1,
  michiNodeLink,
} from 'michi-shared';
import { lastDeniedRunPermission, withPermissionDenial } from './runs/agentRunPermissionReview';
import { compactResultHandoff } from './runs/resultBundle';
import { describeGitHandoff, parentGitHandoff, type ResolveRunGitHandoff } from './runs/runGitHandoff';
import { DEFAULT_PLATFORM_POLICY } from './runs/effectivePermissionPolicy';
import { isGitWorkspaceSync } from './gitWorkspace';
import { spawnAgentRequest } from './spawnAgentRequest';
import { isTerminalRunStatus } from './runs/agentRunStateMachine';
import type { AgentRunInputResult } from './runs/agentRunCoordinator';
import { permissionAnswer } from './runs/agentRunInteractions';
import type { SpawnCoordinatedRunInput } from './runs/ports';
import {
  agentToolOperationId,
  type ActiveTurnResolver,
  type AgentRunCaller,
} from './agentRunInvocation';
import type { AgentRunToolCallMeta, AgentRunToolInvoker, BridgeSpawnBranchesArgs, BranchResult, SpawnedBranch } from 'michi-runtime/internal/contract/tools';
import type { proposeDelegationPolicy } from '../services/delegationPolicies';
import { callerWorkspaceCwd, resolveCaller } from '../services/runs/callerContext';
import { scheduledSubagentRefusal, scheduledTurnAgentRuns, type ScheduledTurnAgentRuns } from '../services/scheduledJobs/agentRuns';
import { chatBranchRunId } from '../services/runs/runSources';
import { startRunElsewhere } from '../services/crossMachine/crossMachineWrites';
import type { ReadyPickEntry } from '../services/multiModel/readyModels';
import { MAX_BRANCHES_PER_CALL } from './toolBridge';

// The Agent Run tool names and invoker live in michi-runtime
// (runtime/src/contract/tools.ts); re-exported so existing imports keep working.
export { AGENT_RUN_TOOL_NAMES } from 'michi-runtime/internal/contract/tools';
export type { AgentRunToolName, AgentRunToolInvoker } from 'michi-runtime/internal/contract/tools';

interface DefinitionServicePort {
  discoverEnabled(ownerUserId: string, workspaceId: string): AgentDefinitionDtoV1[];
  getSpawnable?(ownerUserId: string, id: string, workspaceId: string): Promise<AgentDefinitionDtoV1 | null>;
}

interface CoordinatorPort {
  readonly events: {
    subscribeAll(listener: (event: { runId: string }) => void): () => void;
  };
  spawn(input: SpawnCoordinatedRunInput): Promise<AgentRunDtoV1>;
  start(ownerUserId: string, runId: string): Promise<AgentRunDtoV1 | null>;
  check(ownerUserId: string, runId: string): AgentRunDtoV1 | null;
  wait(ownerUserId: string, runId: string, timeoutMs: number, untilTerminal?: boolean): Promise<{ run: AgentRunDtoV1 | null; resultBundle: ResultBundleV1 | null; stillRunning: boolean }>;
  inputResult(ownerUserId: string, runId: string, request: AgentRunInputRequestV1, operationId: string, answersPermission?: boolean): Promise<AgentRunInputResult>;
  cancel(ownerUserId: string, runId: string, reason: string | null, expectedAttemptId?: string | null, operationId?: string): Promise<boolean>;
}

interface RepositoryPort {
  listRuns(ownerUserId: string, query: AgentRunListQueryV1): AgentRunDtoV1[];
  latestPermissionDenial(ownerUserId: string, runId: string, throughSeq: number): RunPermissionDenial | null;
  listInteractions?(ownerUserId: string, runId: string): AgentRunInteractionDtoV1[];
  getWatch(ownerUserId: string, watchId: string): AgentRunWatchDtoV1 | null;
  /** A Parent chat's wake Watches that hold the Run and have not settled. */
  listWakeWatchesForRun?(ownerUserId: string, runId: string): AgentRunWatchDtoV1[];
  updateWatch?(ownerUserId: string, watchId: string, addRunIds: readonly string[], condition?: WatchConditionV1): AgentRunWatchDtoV1 | null;
  updateWatchCondition?(ownerUserId: string, watchId: string, condition: WatchConditionV1): boolean;
}

interface WatchCoordinatorPort {
  create(ownerUserId: string, workspaceId: string, runIds: readonly string[], condition: WatchConditionV1,
    completionMode: 'notify' | 'wake', parent: { parentRunId: string | null; parentNodeId: string | null; parentTurnId: string | null },
    operationId: string): AgentRunWatchDtoV1;
  addRuns(ownerUserId: string, watchId: string, runIds: readonly string[]): number;
  evaluate(ownerUserId: string, watchId: string, manual?: boolean): Promise<boolean>;
  watchSpawnedRun(run: AgentRunDtoV1): AgentRunWatchDtoV1 | null;
  spawnWatchHolding(ownerUserId: string, runIds: readonly string[],
    parent: { parentRunId: string | null; parentNodeId: string | null }): AgentRunWatchDtoV1 | null;
  /** wait_agent returned a fired wake Watch's result to the Parent turn it wakes: its wake is withdrawn. */
  consumed?(ownerUserId: string, watchId: string): void;
}

/**
 * The unified runs table's headers (services/runs/runFeedReads.ts) and their
 * committed changes (services/runs/runEvents.ts), for the thread Run ids
 * check_agent and wait_agent take. Reads are scoped by owner and workspace.
 */
export interface ThreadRunPort {
  get(ownerUserId: string, workspaceId: string, runId: string): RunSummaryV1 | null;
  subscribe(listener: (change: { ownerUserId: string; workspaceId: string; runId: string }) => void): () => void;
}

/** A chat's delegation policies (services/delegationPolicies.ts). */
export interface DelegationPolicyPort {
  /** The runtimes a profile may name: those that run Agent Runs here. */
  runtimeIds(): readonly string[];
  effective(ownerUserId: string, nodeId: string): DelegationPolicyV1 | null;
  propose: typeof proposeDelegationPolicy;
  /** Full catalogs behind list_ready_models, before its display limits. */
  modelCatalogs?(ownerUserId: string): Promise<readonly ReadyPickEntry[]>;
}

export interface AgentRunToolBridgeDeps {
  caller: AgentRunCaller;
  activeTurns: ActiveTurnResolver;
  definitions: DefinitionServicePort;
  coordinator: CoordinatorPort;
  repository: RepositoryPort;
  watches: WatchCoordinatorPort;
  gitHandoff?: ResolveRunGitHandoff;
  delegation?: DelegationPolicyPort;
  /** Resolve the same folder as the coordinator when the assembly supplies a custom workspace or default cwd. */
  workspaceCwd?(ownerUserId: string, workspaceId: string): string;
  /** The capability snapshot a spawned Run of this runtime gets when its definition names none; absent: none. */
  defaultCapabilities?(ownerUserId: string, workspaceId: string, runtimeId: string, writes: boolean): EffectiveCapabilitySnapshotV1;
  maxWaitMs?: number;
  /** Active Runs one conversation may have spawned at once; default the platform policy's. */
  maxConcurrentRuns?: number;
  /** Thread Run headers; absent, check_agent and wait_agent take Agent Run ids only. */
  threadRuns?: ThreadRunPort;
  /** Whether a scheduled job's turn may start this Run (services/scheduledJobs/agentRuns.ts); default that rule. */
  scheduledTurn?(nodeId: string, turnId: string): ScheduledTurnAgentRuns | null;
}

interface AgentRunToolState {
  armedWatches: Map<string, () => void>;
}

export function createAgentRunToolBridge(deps: AgentRunToolBridgeDeps): AgentRunToolInvoker {
  const maxWaitMs = Math.min(deps.maxWaitMs ?? AGENT_RUN_LIMITS.waitMs, AGENT_RUN_LIMITS.waitMs);
  const ownerUserId = deps.caller.ownerUserId;
  const workspaceId = deps.caller.workspaceId;
  const state: AgentRunToolState = { armedWatches: new Map() };

  return {
    async invoke(name, args, meta = {}) {
      switch (name) {
        case 'list_agents': return listAgents(deps, ownerUserId, workspaceId);
        case 'spawn_agent': return spawnAgent(deps, args, meta);
        case 'check_agent': return checkAgent(deps, requiredString(args.runId, 'runId'), meta.runtimeToolCallId ?? null);
        case 'wait_agent': return waitAgent(deps, args, boundedTimeout(args.timeoutMs, maxWaitMs), meta.runtimeToolCallId ?? null);
        case 'send_agent_input': return sendAgentInput(deps, args, meta.runtimeToolCallId ?? null);
        case 'cancel_agent': return cancelAgent(deps, args, meta.runtimeToolCallId ?? null);
        case 'watch_agent_runs': return createWatch(deps, state, args, meta.runtimeToolCallId ?? null);
        case 'update_agent_watch': return updateWatch(deps, args);
        case 'propose_delegation_policy': return proposeDelegation(deps, args);
      }
    },
  };
}

async function listAgents(deps: AgentRunToolBridgeDeps, ownerUserId: string, workspaceId: string) {
  const definitions = deps.definitions.discoverEnabled(ownerUserId, workspaceId);
  const activeRuns = deps.repository.listRuns(ownerUserId, { version: 1, workspaceId, limit: 100 });
  const agents = await Promise.all(definitions.map(async (definition) => {
    let readiness: 'ready' | 'unavailable' = 'ready';
    if (deps.definitions.getSpawnable) {
      try { if (!await deps.definitions.getSpawnable(ownerUserId, definition.id, workspaceId)) readiness = 'unavailable'; }
      catch { readiness = 'unavailable'; }
    }
    return {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      scope: definition.scope,
      runtimeProfile: publicRuntimeProfile(definition.runtimeProfile),
      readiness,
      activeRunCount: activeRuns.filter((run) => run.definitionId === definition.id && !isTerminalRunStatus(run.status)).length,
    };
  }));
  return { version: 1, agents };
}

async function spawnAgent(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, meta: AgentRunToolCallMeta) {
  if (args.workspaceId !== undefined) {
    const caller = deps.caller;
    const result = await startRunElsewhere({ ownerUserId: caller.ownerUserId, workspaceId: caller.workspaceId,
      nodeId: caller.kind === 'conversation' ? caller.parentNodeId : null, isAgentRun: caller.kind === 'agent_run' }, args);
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const surface = args.surface ?? 'headless';
  if (surface === 'thread') return spawnThreads(deps, args, meta);
  if (surface !== 'headless') throw spawnRefusal('surface must be "headless" or "thread"', 'Leave surface out to start an Agent Run');
  if (args.topics !== undefined) throw spawnRefusal('topics are branch chats', 'Add surface "thread", or give one task for an Agent Run');
  const { ownerUserId, workspaceId, anchor } = await resolveCaller(deps.caller, deps.activeTurns, meta.runtimeToolCallId ?? null);
  const chat = anchor.parentNodeId;
  const scheduled = chat && anchor.parentTurnId ? (deps.scheduledTurn ?? scheduledTurnAgentRuns)(chat, anchor.parentTurnId) : null;
  if (scheduled?.decision === 'refuse') throw spawnRefusal(scheduledSubagentRefusal(scheduled), 'Do not retry; carry on without a Run');
  const policy = chat ? deps.delegation?.effective(ownerUserId, chat) ?? null : null;
  const needsWorkspace = (policy !== null && (args.taskClass !== undefined || args.profile !== undefined)) || args.baseRef !== undefined;
  const workspaceCwd = deps.workspaceCwd ?? callerWorkspaceCwd;
  const workspaceIsGit = needsWorkspace && isGitWorkspaceSync(workspaceCwd(ownerUserId, workspaceId) ?? process.cwd());
  const { request, delegation, note } = spawnAgentRequest({ ...args, completionMode: completionMode(args.completionMode) }, {
    workspaceId, anchor, chat: chat !== null, policy, workspaceIsGit,
    defaultCapabilities: (runtimeId, writes) => deps.defaultCapabilities?.(ownerUserId, workspaceId, runtimeId, writes) ?? { version: 1, entries: [] },
  });
  if (deps.caller.kind === 'agent_run') {
    assertRecursiveDelegation(deps, deps.caller.parentRunId, deps.caller.parentAttemptId);
  }
  const release = chat === null ? null : reserveChatSlot(deps, chat, delegation ? policy?.limits?.maxConcurrentPerChat : undefined);
  let run: AgentRunDtoV1;
  try {
    if (request.agentId && deps.definitions.getSpawnable && !await deps.definitions.getSpawnable(ownerUserId, request.agentId, workspaceId)) {
      throw new Error('enabled Agent Definition not found in this Workspace');
    }
    const { agentId, ephemeralDefinition, task, contextManifest } = request;
    const baseRef = request.environment.kind === 'git_worktree' ? request.environment.baseRef : undefined;
    const operationId = agentToolOperationId(anchor, { tool: 'spawn_agent', agentId, ephemeralDefinition, task, contextManifest, baseRef });
    run = await deps.coordinator.spawn({
      operationId,
      ownerUserId,
      workspaceId,
      definitionId: agentId,
      ephemeralDefinition,
      invocationMode: AgentRunInvocationMode.Delegated,
      completionMode: request.completionMode,
      ...anchor,
      task,
      contextManifest,
      permissionRestriction: request.permissionRestriction,
      environment: request.environment,
      expectedResult: request.expectedResult,
      runTtlMs: request.runTtlMs,
      delegation,
      ...(request.title ? { title: request.title } : {}),
    });
  } finally {
    release?.();
  }
  const watch = deps.watches.watchSpawnedRun(run);
  void deps.coordinator.start(ownerUserId, run.id).catch(() => undefined);
  return { version: 1, run: compactRun(run), ...(delegation ? { delegation } : {}), ...(note ? { note } : {}), ...(watch ? { watchId: watch.id } : {}) };
}

function spawnRefusal(message: string, fix: string): Error {
  return new Error(`spawn_agent: ${message}. Fix: ${fix}`);
}

type BranchTopic = BridgeSpawnBranchesArgs['topics'][number];

/** spawn_agent arguments that only an Agent Run takes. */
const HEADLESS_ONLY_ARGUMENTS = ['agentId', 'ephemeralDefinition', 'access', 'environment', 'baseRef', 'contextManifest',
  'permissionRestriction', 'expectedResult', 'completionMode', 'runTtlMs'] as const;

/** surface "thread"'s branches, as spawn_branches takes them: its topics, or one made of title and task. */
function threadTopics(args: Record<string, unknown>): unknown[] {
  const given = (keys: readonly string[]) => keys.filter((key) => args[key] !== undefined && args[key] !== null);
  const headless = given(HEADLESS_ONLY_ARGUMENTS);
  if (headless.length) {
    throw spawnRefusal(`surface "thread" does not take ${headless.join(', ')}`,
      `Leave ${headless.length === 1 ? 'it' : 'them'} out: a branch runs with this chat's permission setting and starts at once`);
  }
  if (args.topics !== undefined) {
    const single = given(['title', 'task', 'taskClass', 'profile']);
    if (single.length) throw spawnRefusal(`topics and ${single.join(', ')} were both given`, 'Give each branch its title, prompt and taskClass or profile in its topic');
    if (!Array.isArray(args.topics) || args.topics.length === 0) throw spawnRefusal('topics must be a list of {title, prompt}', 'Give at least one topic');
    return args.topics;
  }
  const title = optionalString(args.title);
  const task = optionalString(args.task);
  if (!title || !task) throw spawnRefusal('one branch needs a title and a task', 'Give title and task, or topics');
  const taskClass = optionalString(args.taskClass);
  const profile = optionalString(args.profile);
  return [{ title, prompt: task, ...(taskClass ? { taskClass } : {}), ...(profile ? { profile } : {}) }];
}

/** A topic the shared implementation opens: it leaves one without a title or a prompt out, as spawn_branches always did. */
function branchTopic(value: unknown): BranchTopic | null {
  const topic = objectOrNull(value);
  return topic && typeof topic.title === 'string' && topic.title && typeof topic.prompt === 'string' && topic.prompt
    ? topic as BranchTopic : null;
}

/** The shared implementation's refusals (spawnLimits.ts, spawnChild.ts) name spawn_branches; here they name the tool called. */
function asSpawnAgentError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = error.message.replace(/^spawn_branches(?= refused|:)/, 'spawn_agent');
  return message === error.message ? error : new Error(message);
}

/**
 * Branch chats by operation id (with owner and workspace), so a retried call
 * (the same parent turn, tool call and topic) gets its branch back instead of
 * a second one, also while the first call is still opening it. A topic that
 * opened no branch is forgotten, so a retry tries it again. The chat-branch
 * header keeps no operation id, so this lasts as long as the backend process;
 * the oldest entries go first.
 */
const threadSpawns = new Map<string, Promise<SpawnedBranch | null>>();
const THREAD_SPAWNS_KEPT = 500;

/** Pairs each topic with its branch: the shared implementation keeps the topics' order and leaves out those it did not open. */
function matchBranches(topics: readonly BranchTopic[], created: readonly BranchResult[]): Array<SpawnedBranch | null> {
  let next = 0;
  return topics.map((topic) => {
    const child = created[next];
    if (child && 'error' in child) { next++; return null; }
    if (!child || child.title !== topic.title || child.prompt !== topic.prompt) return null;
    next += 1;
    return child;
  });
}

const THREAD_NOTE = 'Each branch is a chat of its own whose first turn has started; nothing wakes this chat when it ends. '
  + 'check_agent or wait_agent with its id follows it, and read_pane_output with its nodeId reads its answer.';

/**
 * spawn_agent with surface "thread": spawn_branches' children, opened through
 * the calling session's own spawn_branches effect (AgentToolBridge.spawnBranches,
 * toolBridge.ts), so the same validation, branch limits, delegation profile
 * selection, partial results and backend-started first turn apply. Each topic
 * has an operation id from the parent turn's anchor, its place and itself.
 */
async function spawnThreads(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, meta: AgentRunToolCallMeta) {
  if (deps.caller.kind !== 'conversation') {
    throw spawnRefusal('surface "thread" opens branch chats under a chat, and an Agent Run has none', 'Use surface "headless"');
  }
  const topics = threadTopics(args);
  const spawnBranches = meta.spawnBranches;
  if (!spawnBranches) throw spawnRefusal('this session cannot open branch chats', 'Use surface "headless", or do the work in this chat');
  const { ownerUserId, workspaceId, anchor } = await resolveCaller(deps.caller, deps.activeTurns, meta.runtimeToolCallId ?? null);
  const entries = topics.map((value, index) => {
    const operationId = agentToolOperationId(anchor, { tool: 'spawn_agent', surface: 'thread', index, topic: value });
    const title = objectOrNull(value)?.title;
    return {
      index, operationId, topic: branchTopic(value), key: `${ownerUserId}\0${workspaceId}\0${operationId}`,
      ...(typeof title === 'string' && title ? { title } : {}),
    };
  });
  // As spawn_branches: the first five topics, without those missing a title or a prompt.
  const opened = entries.filter((entry) => entry.topic && entry.index < MAX_BRANCHES_PER_CALL);
  const fresh = opened.filter((entry) => !threadSpawns.has(entry.key));
  if (fresh.length) {
    const batch = spawnBranches(fresh.map((entry) => entry.topic!)).then(results => {
      if (results.length && results.every(branch => 'error' in branch)) throw new Error(results[0].error.message);
      return results;
    });
    const matched = batch.then((created) => matchBranches(fresh.map((entry) => entry.topic!), created));
    fresh.forEach((entry, index) => {
      const child = matched.then((children) => children[index] ?? null);
      threadSpawns.set(entry.key, child);
      const forget = () => { if (threadSpawns.get(entry.key) === child) threadSpawns.delete(entry.key); };
      child.then((made) => { if (!made) forget(); }, forget);
    });
    for (const key of threadSpawns.keys()) {
      if (threadSpawns.size <= THREAD_SPAWNS_KEPT) break;
      threadSpawns.delete(key);
    }
    try {
      await batch;
    } catch (error) {
      throw asSpawnAgentError(error);
    }
  }
  let children: Array<SpawnedBranch | null>;
  try {
    children = await Promise.all(opened.map((entry) => threadSpawns.get(entry.key) ?? null));
  } catch (error) {
    throw asSpawnAgentError(error);
  }
  const runs = opened.flatMap((entry, index) => {
    const child = children[index];
    if (!child) return [];
    const id = chatBranchRunId(child.nodeId);
    const status = deps.threadRuns?.get(ownerUserId, workspaceId, id)?.status;
    return [{ id, operationId: entry.operationId, title: child.title, nodeId: child.nodeId, chatId: child.chatId,
      link: michiNodeLink(child.nodeId), ...(status ? { status } : {}) }];
  });
  const made = new Set(runs.map((run) => run.operationId));
  const notCreated = entries.filter((entry) => !made.has(entry.operationId)).map((entry) => ({
    index: entry.index,
    ...(entry.title ? { title: entry.title } : {}),
    reason: !entry.topic ? 'a topic needs a title and a prompt'
      : entry.index >= MAX_BRANCHES_PER_CALL ? `at most ${MAX_BRANCHES_PER_CALL} branches open per call`
        : 'it did not open: the branch limit was reached, or opening it failed',
  }));
  return { version: 1, surface: 'thread', runs, ...(notCreated.length ? { notCreated } : {}), note: THREAD_NOTE };
}

/** Each chat's spawns that took a slot of its concurrency limit and have no Run yet. */
const pendingChatSpawns = new Map<string, number>();

/**
 * Takes one of the chat's concurrency slots until its spawn settles: the
 * chat's active Runs and its spawns still preparing (a worktree, the context)
 * count, so parallel calls in one message cannot all pass. The limit is the
 * platform's, or the delegation policy's maxConcurrentPerChat when lower.
 */
function reserveChatSlot(deps: AgentRunToolBridgeDeps, nodeId: string, policyLimit: number | undefined): () => void {
  const platformLimit = deps.maxConcurrentRuns ?? DEFAULT_PLATFORM_POLICY.maxConcurrentRuns;
  const limit = Math.min(platformLimit, policyLimit ?? platformLimit);
  const key = `${deps.caller.ownerUserId}\0${deps.caller.workspaceId}\0${nodeId}`;
  const pending = pendingChatSpawns.get(key) ?? 0;
  const active = deps.repository.listRuns(deps.caller.ownerUserId, { version: 1, workspaceId: deps.caller.workspaceId, statuses: ACTIVE_STATUSES, limit: 100 })
    .filter((run) => run.parentNodeId === nodeId).length;
  if (active + pending >= limit) {
    const source = limit === policyLimit ? ", the delegation policy's" : '';
    throw new Error(`spawn_agent: this chat already has ${active + pending} active Agent Runs (limit ${limit}${source}). Fix: wait_agent for one to finish, or cancel_agent one`);
  }
  pendingChatSpawns.set(key, pending + 1);
  return () => {
    const left = (pendingChatSpawns.get(key) ?? 1) - 1;
    if (left > 0) pendingChatSpawns.set(key, left);
    else pendingChatSpawns.delete(key);
  };
}

async function parentRunView(deps: AgentRunToolBridgeDeps, run: AgentRunDtoV1) {
  const git = await parentGitHandoff(run, deps.caller, deps.gitHandoff);
  const denied = lastDeniedRunPermission(run, deps.repository);
  return { ...compactRun(run, denied), ...stopReason(run), ...pendingPermissionView(deps, run),
    ...(denied ? { lastDeniedPermission: denied } : {}),
    ...(git ? { gitHandoff: git.status === 'ready' ? { ...git, instructions: describeGitHandoff(git) } : git } : {}) };
}

async function checkAgent(deps: AgentRunToolBridgeDeps, runId: string, runtimeToolCallId: string | null) {
  const thread = ownedRunOrNull(deps, runId) ? null : threadRunFor(deps, runId);
  if (thread) return { version: 1, run: threadRunView(thread) };
  const run = ownedRun(deps, runId);
  // An ended Run's view carries its result, as wait_agent's does.
  if (isTerminalRunStatus(run.status)) await consumeRunWakes(deps, [runId, run.id], runtimeToolCallId);
  return { version: 1, run: await parentRunView(deps, run) };
}

/** A thread Run header of the caller's owner and workspace, or null (an Agent Run's header is not one). */
function threadRunFor(deps: AgentRunToolBridgeDeps, runId: string): RunSummaryV1 | null {
  const run = deps.threadRuns?.get(deps.caller.ownerUserId, deps.caller.workspaceId, runId) ?? null;
  return run?.executor === 'thread' && run.workspaceId === deps.caller.workspaceId ? run : null;
}

/** A thread Run as check_agent and wait_agent show it; one that ended says how to read its answer. */
function threadRunView(run: RunSummaryV1) {
  const ended = isTerminalUnifiedRunStatus(run.status);
  return {
    id: run.id, surface: 'thread', skin: run.skin, title: run.title, status: run.status, waitingReason: run.waitingReason,
    runtime: run.runtime, nodeId: run.nodeId, ...(run.nodeId ? { link: michiNodeLink(run.nodeId) } : {}),
    createdAt: run.createdAt, startedAt: run.startedAt, endedAt: run.endedAt,
    ...(ended && run.nodeId ? { readResult: { tool: 'read_pane_output', arguments: {
      nodeId: run.nodeId, selection: run.status === 'completed' ? 'last_completed' : 'latest',
    } } } : {}),
  };
}

/**
 * wait_agent on a thread Run, bounded as for an Agent Run: until its header
 * next changes, or with untilTerminal until it ends or waits (for the user,
 * or idle until its round), or the timeout. Its header's committed changes
 * wake it; it subscribes before it reads, so none is missed.
 */
async function waitThreadRun(deps: AgentRunToolBridgeDeps, runId: string, timeoutMs: number, untilTerminal: boolean) {
  const { ownerUserId, workspaceId } = deps.caller;
  const settled = (run: RunSummaryV1 | null) => !run || isTerminalUnifiedRunStatus(run.status)
    || (untilTerminal && (run.status === 'waiting' || run.status === 'idle'));
  let changed = false;
  let wake = () => {};
  const stop = deps.threadRuns!.subscribe((change) => {
    if (change.runId !== runId || change.ownerUserId !== ownerUserId || change.workspaceId !== workspaceId) return;
    changed = true;
    wake();
  });
  const deadline = Date.now() + timeoutMs;
  let run = threadRunFor(deps, runId);
  try {
    while (!settled(run)) {
      if (!changed) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, remaining);
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = () => {};
      }
      const sawChange = changed;
      changed = false;
      run = threadRunFor(deps, runId);
      if (!sawChange || !untilTerminal) break;
    }
  } finally {
    stop();
  }
  return { version: 1, run: run ? threadRunView(run) : null, resultBundle: null, stillRunning: !!run && !isTerminalUnifiedRunStatus(run.status) };
}

async function waitAgent(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, timeoutMs: number,
  runtimeToolCallId: string | null) {
  const runId = optionalString(args.runId);
  const watchId = optionalString(args.watchId);
  if ((runId === null) === (watchId === null)) throw new Error('wait_agent requires exactly one runId or watchId');
  if (runId) {
    const current = deps.coordinator.check(deps.caller.ownerUserId, runId);
    if (!current || current.workspaceId !== deps.caller.workspaceId) {
      if (threadRunFor(deps, runId)) return waitThreadRun(deps, runId, timeoutMs, args.untilTerminal === true);
      throw new Error('Run not found');
    }
    const result = await deps.coordinator.wait(deps.caller.ownerUserId, runId, timeoutMs, args.untilTerminal === true);
    if (result.run && isTerminalRunStatus(result.run.status)) await consumeRunWakes(deps, [runId, result.run.id], runtimeToolCallId);
    return { version: 1, run: result.run ? await parentRunView(deps, result.run) : null,
      resultBundle: compactBundle(result.resultBundle), stillRunning: result.stillRunning };
  }
  return waitForWatch(deps, watchId!, timeoutMs, runtimeToolCallId);
}

/**
 * A fired wake Watch whose result wait_agent returns to the very turn the
 * Watch wakes (its parentTurnId): that turn has the result, so the wake
 * that would bring it again after the turn is withdrawn. Another turn's
 * wait leaves the wake owed. Never throws.
 */
async function consumeWatchWake(deps: AgentRunToolBridgeDeps, watch: AgentRunWatchDtoV1, runtimeToolCallId: string | null): Promise<void> {
  if (!deps.watches.consumed || watch.status !== 'fired' || watch.completionMode !== 'wake') return;
  if (!watch.parentNodeId || !watch.parentTurnId || deps.caller.kind === 'agent_run') return;
  try {
    const { anchor } = await resolveCaller(deps.caller, deps.activeTurns, runtimeToolCallId);
    if (anchor.parentNodeId === watch.parentNodeId && anchor.parentTurnId === watch.parentTurnId) {
      deps.watches.consumed(deps.caller.ownerUserId, watch.id);
    }
  } catch {
    // No durably anchored turn: the wake stays owed.
  }
}

/**
 * wait_agent or check_agent returned an ended Run's result to the turn a wake Watch would
 * wake with it: when that Watch holds only this Run, it fires now and its
 * wake is withdrawn, as for a wait on the Watch. A Watch that also holds
 * Runs this wait did not return still wakes. Never throws.
 */
async function consumeRunWakes(deps: AgentRunToolBridgeDeps, waited: readonly string[], runtimeToolCallId: string | null): Promise<void> {
  if (!deps.repository.listWakeWatchesForRun || !deps.watches.consumed) return;
  const { ownerUserId } = deps.caller;
  try {
    for (const held of deps.repository.listWakeWatchesForRun(ownerUserId, waited.at(-1)!)) {
      if (!held.runIds.every((id) => waited.includes(id))) continue;
      if (held.status === 'active') await deps.watches.evaluate(ownerUserId, held.id);
      const watch = deps.repository.getWatch(ownerUserId, held.id);
      if (watch) await consumeWatchWake(deps, watch, runtimeToolCallId);
    }
  } catch {
    // The wake stays owed.
  }
}

async function waitForWatch(deps: AgentRunToolBridgeDeps, watchId: string, timeoutMs: number, runtimeToolCallId: string | null) {
  let watch = deps.repository.getWatch(deps.caller.ownerUserId, watchId);
  if (!watch || watch.workspaceId !== deps.caller.workspaceId) throw new Error('Watch not found');
  // Historical Watches may outlive deleted Runs. Empty membership is inert and
  // must not accidentally satisfy all/any or create a continuation.
  if (watch.runIds.length === 0) return { version: 1, watch, runs: [], stillRunning: false };
  await deps.watches.evaluate(deps.caller.ownerUserId, watchId);
  watch = deps.repository.getWatch(deps.caller.ownerUserId, watchId) ?? watch;
  if (watch.status !== 'active') {
    await consumeWatchWake(deps, watch, runtimeToolCallId);
    return watchResult(deps, watch, false);
  }

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; stop(); clearTimeout(timer); resolve(); };
    const stop = deps.coordinator.events.subscribeAll((event) => {
      if (!watch!.runIds.includes(event.runId)) return;
      const changed = deps.coordinator.check(deps.caller.ownerUserId, event.runId);
      if (changed?.status === AgentRunStatus.Failed || changed?.status === AgentRunStatus.Cancelled) { finish(); return; }
      void deps.watches.evaluate(deps.caller.ownerUserId, watchId).then((fired) => { if (fired) finish(); });
    });
    const timer = setTimeout(finish, timeoutMs);
  });
  watch = deps.repository.getWatch(deps.caller.ownerUserId, watchId) ?? watch;
  await consumeWatchWake(deps, watch, runtimeToolCallId);
  return watchResult(deps, watch, watch.status === 'active');
}

async function sendAgentInput(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, runtimeToolCallId: string | null) {
  const runId = optionalString(args.runId);
  if (!runId) return { version: 1, accepted: false, reason: 'INVALID_ARGUMENT',
    message: `Invalid runId ${JSON.stringify(args.runId)}. Fix: supply the Run ID returned by spawn_agent.` };
  const run = headlessRunForTool(deps, runId, 'Use send_to_thread to message this chat.');
  if (!run) return { version: 1, runId, accepted: false, reason: 'NOT_FOUND',
    message: `Run ${runId} was not found. Fix: use a Run ID returned by spawn_agent.` };
  if ('unsupported' in run) return { ...run, reason: 'UNSUPPORTED', message: `Run ${runId} is a thread. Fix: use send_to_thread to message this chat.` };
  const { anchor } = await resolveCaller(deps.caller, deps.activeTurns, runtimeToolCallId);
  const mode = args.mode === 'immediate' ? 'immediate' : 'queued';
  const text = optionalString(args.text);
  if (!text) return { version: 1, runId, accepted: false, reason: 'INVALID_ARGUMENT',
    message: `Invalid text ${JSON.stringify(args.text)} for Run ${runId}. Fix: supply a nonempty message.` };
  const pending = pendingPermission(deps, run);
  // Old addressed approvals must never become steering or answer a later task question.
  if (Object.hasOwn(args, 'interactionId') || (pending && permissionAnswer(text))) {
    const message = `Run ${runId} cannot answer tool permission requests through send_agent_input (received ${JSON.stringify(text)}). Fix: send task guidance without interactionId.`;
    return { version: 1, runId, accepted: false, reason: 'NOT_ALLOWED', message };
  }
  const result = await deps.coordinator.inputResult(deps.caller.ownerUserId, runId, {
    version: 1, text, mode, expectedAttemptId: optionalString(args.expectedAttemptId) ?? run.activeAttemptId,
  }, agentToolOperationId(anchor, { tool: 'send_agent_input', runId, text: args.text, mode }), false);
  if (!result.accepted) return { version: 1, runId, ...result };
  const delivery = run.status !== AgentRunStatus.Waiting ? 'steering'
    : pending ? 'held_until_permission_answered' : 'answer';
  return { version: 1, runId, accepted: true, mode, delivery };
}

/** The permission the Run waits for an answer to, if it waits for one. */
function pendingPermission(deps: AgentRunToolBridgeDeps, run: AgentRunDtoV1): AgentRunInteractionDtoV1 | null {
  if (run.status !== AgentRunStatus.Waiting || (run.waitingReason !== AgentRunWaitingReason.Permission
    && run.waitingReason !== AgentRunWaitingReason.ParentInput)) return null;
  if (!run.activeAttemptId) return null;
  return deps.repository.listInteractions?.(deps.caller.ownerUserId, run.id)
    .filter((interaction) => interaction.attemptId === run.activeAttemptId && interaction.kind === 'permission' && interaction.status === 'pending').at(-1) ?? null;
}

/** Manual and workflow permissions remain visible to the user who can answer them. */
function pendingPermissionView(deps: AgentRunToolBridgeDeps, run: AgentRunDtoV1) {
  if (isDelegatedSubagentRun(run)) return {};
  const pending = pendingPermission(deps, run);
  if (!pending) return {};
  const request = objectOrNull(pending.request) ?? {};
  return { pendingPermission: { approver: 'user', interactionId: pending.id, title: optionalString(request.title), detail: optionalString(request.detail) } };
}

async function cancelAgent(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, runtimeToolCallId: string | null) {
  const runId = requiredString(args.runId, 'runId');
  const run = headlessRunForTool(deps, runId, 'cancel_agent stops only headless Agent Runs. A thread Run is a chat: open it to stop its turn there.');
  if (!run) throw new Error('Run not found');
  if ('unsupported' in run) return run;
  const { anchor } = await resolveCaller(deps.caller, deps.activeTurns, runtimeToolCallId);
  const accepted = await deps.coordinator.cancel(deps.caller.ownerUserId, runId, optionalString(args.reason),
    optionalString(args.expectedAttemptId) ?? run.activeAttemptId,
    agentToolOperationId(anchor, { tool: 'cancel_agent', runId, reason: args.reason }));
  return { version: 1, runId, accepted };
}

/** Only an accessible thread gets a redirect. Unknown and out-of-workspace IDs keep the usual lookup error. */
function headlessRunForTool(deps: AgentRunToolBridgeDeps, runId: string, message: string) {
  const run = ownedRunOrNull(deps, runId);
  if (run) return run;
  const thread = threadRunFor(deps, runId);
  if (!thread) return null;
  return { version: 1, runId, accepted: false, unsupported: {
    code: 'unsupported_for_thread_runs', message,
    nodeId: thread.nodeId, ...(thread.nodeId ? { link: michiNodeLink(thread.nodeId) } : {}),
  } } as const;
}

function validateWatchMembers(deps: AgentRunToolBridgeDeps, runIds: readonly string[]) {
  for (const id of runIds) {
    const run = headlessRunForTool(deps, id, 'Use check_agent or wait_agent to follow this chat.');
    if (!run) throw new Error('Run not found');
    if ('unsupported' in run) return run;
  }
}

async function createWatch(deps: AgentRunToolBridgeDeps, state: AgentRunToolState,
  args: Record<string, unknown>, runtimeToolCallId: string | null) {
  const runIds = stringArray(args.runIds, 'runIds');
  if (!runIds.length) throw new Error('watch_agent_runs requires at least one Run');
  const unsupported = validateWatchMembers(deps, runIds);
  if (unsupported) return unsupported;
  const { anchor } = await resolveCaller(deps.caller, deps.activeTurns, runtimeToolCallId);
  const completionMode = args.completionMode === 'wake' ? 'wake' : 'notify';
  const condition = watchCondition(args.condition);
  // Runs spawned with wake are already watched; a second wake Watch would wake the Parent twice.
  const spawnWatch = completionMode === 'wake' && condition.kind === 'all'
    ? deps.watches.spawnWatchHolding(deps.caller.ownerUserId, runIds, anchor) : null;
  if (spawnWatch) return { version: 1, watch: spawnWatch };
  const watch = deps.watches.create(deps.caller.ownerUserId, deps.caller.workspaceId, runIds,
    condition, completionMode, {
      parentRunId: anchor.parentRunId,
      parentNodeId: anchor.parentNodeId,
      parentTurnId: anchor.parentTurnId,
    }, agentToolOperationId(anchor, { tool: 'watch_agent_runs', runIds, condition: args.condition, completionMode }));
  armWatch(deps, state, watch.id);
  return { version: 1, watch };
}

function armWatch(deps: AgentRunToolBridgeDeps, state: AgentRunToolState, watchId: string): void {
  if (state.armedWatches.has(watchId)) return;
  const stop = deps.coordinator.events.subscribeAll((event) => {
    const watch = deps.repository.getWatch(deps.caller.ownerUserId, watchId);
    if (!watch || watch.status !== 'active' || watch.runIds.length === 0) {
      stop();
      state.armedWatches.delete(watchId);
      return;
    }
    if (!watch.runIds.includes(event.runId)) return;
    void deps.watches.evaluate(deps.caller.ownerUserId, watchId).then((fired) => {
      if (!fired) return;
      stop();
      state.armedWatches.delete(watchId);
    });
  });
  state.armedWatches.set(watchId, stop);
}

async function updateWatch(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>) {
  const watchId = requiredString(args.watchId, 'watchId');
  const current = deps.repository.getWatch(deps.caller.ownerUserId, watchId);
  if (!current || current.workspaceId !== deps.caller.workspaceId) throw new Error('Watch not found');
  const addRunIds = args.addRunIds === undefined ? [] : stringArray(args.addRunIds, 'addRunIds');
  const unsupported = validateWatchMembers(deps, addRunIds);
  if (unsupported) return unsupported;
  const condition = args.condition === undefined ? undefined : watchCondition(args.condition);
  if (deps.repository.updateWatch) {
    const watch = deps.repository.updateWatch(deps.caller.ownerUserId, watchId, addRunIds, condition);
    if (!watch) throw new Error('active Watch not found');
    return { version: 1, watch };
  }
  if (addRunIds.length) deps.watches.addRuns(deps.caller.ownerUserId, watchId, addRunIds);
  if (condition) {
    const memberCount = new Set([...current.runIds, ...addRunIds]).size;
    if (condition.kind === 'quorum' && condition.count > memberCount) throw new Error('Watch quorum exceeds member count');
    if (!deps.repository.updateWatchCondition?.(deps.caller.ownerUserId, watchId, condition)) {
      throw new Error('active Watch not found');
    }
  }
  return { version: 1, watch: deps.repository.getWatch(deps.caller.ownerUserId, watchId) };
}

const PROPOSAL_NOTE = 'The user confirms or discards this one-rule change on its card; other rules stay and nothing applies until they confirm. End your turn now.';

function policyProblems(problems: readonly DelegationPolicyProblem[]): Error {
  return new Error(`The policy was not proposed:\n${problems.map((problem) => `- ${problem.path || 'policy'}: ${problem.message}. Fix: ${problem.fix}`).join('\n')}`);
}

/** Stores the chat's proposal as a draft for the user's card; it writes no policy. */
async function proposeDelegation(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>) {
  if (deps.caller.kind !== 'conversation' || !deps.delegation) throw new Error('propose_delegation_policy is for a chat, whose user confirms the rule change');
  const scope = args.scope as DelegationScope | undefined;
  if (scope !== undefined && !DELEGATION_SCOPES.includes(scope)) throw new Error(`scope must be one of: ${DELEGATION_SCOPES.join(', ')}`);
  const runtimeIds = deps.delegation.runtimeIds();
  const catalogs = await deps.delegation.modelCatalogs?.(deps.caller.ownerUserId) ?? [];
  const proposed = deps.delegation.propose(deps.caller.ownerUserId, deps.caller.parentNodeId, scope, args.change, undefined, (body) => {
    const problems: DelegationPolicyProblem[] = [];
    for (const [name, profile] of Object.entries(body.profiles)) {
      if (!runtimeIds.includes(profile.runtimeId)) {
        problems.push({ path: `profiles.${name}.runtimeId`, message: `Runtime "${profile.runtimeId}" cannot run Agent Runs here`, fix: `Use one of: ${runtimeIds.join(', ')}` });
        continue;
      }
      const entry = catalogs.find(candidate => candidate.option.runtimeId === profile.runtimeId);
      const models = entry ? [...entry.catalogs.values()].flat() : [];
      if (profile.modelId && models.length && !models.some(model => model.modelId === profile.modelId)) {
        problems.push({ path: `profiles.${name}.modelId`, message: `Model "${profile.modelId}" is not available on ${profile.runtimeId}`, fix: `Use one of: ${models.slice(0, 6).map(model => model.modelId).join(', ')}` });
      }
    }
    return problems;
  });
  if (proposed.ok) return { ...proposed.result, note: PROPOSAL_NOTE };
  if (proposed.code === 'invalid_policy') throw policyProblems(proposed.problems);
  throw new Error(proposed.code === 'assistant_chat'
    ? 'Michi\'s own conversations follow no delegation policy; the user sets one from a chat of theirs' : 'This chat was not found');
}

function assertRecursiveDelegation(deps: AgentRunToolBridgeDeps, parentRunId: string, parentAttemptId: string): void {
  const parent = ownedRun(deps, parentRunId);
  if (parent.activeAttemptId !== parentAttemptId) throw new Error('Parent Attempt is not the active Attempt');
  const policy = parent.effectiveDefinition.permissionPolicy;
  if (policy.categories[AgentPolicyCategory.SpawnAgent] !== AgentPolicyDecision.Allow) {
    throw new Error('recursive spawn_agent permission denied');
  }
  let depth = 1;
  let cursor = parent;
  const seen = new Set<string>();
  while (cursor.parentRunId) {
    if (seen.has(cursor.id)) throw new Error('invalid recursive delegation cycle');
    seen.add(cursor.id);
    depth += 1;
    const next = deps.coordinator.check(deps.caller.ownerUserId, cursor.parentRunId);
    if (!next) break;
    cursor = next;
  }
  if (depth >= policy.maxDelegationDepth) throw new Error('recursive delegation depth budget exhausted');
  const activeChildren = deps.repository.listRuns(deps.caller.ownerUserId, {
    version: 1, workspaceId: deps.caller.workspaceId, limit: 100,
  }).filter((run) => run.parentRunId === parentRunId && !isTerminalRunStatus(run.status));
  if (activeChildren.length >= policy.maxConcurrentRuns) throw new Error('recursive delegation concurrency budget exhausted');
}

const ACTIVE_STATUSES = Object.values(AgentRunStatus).filter((status) => !isTerminalRunStatus(status));

function ownedRunOrNull(deps: AgentRunToolBridgeDeps, runId: string): AgentRunDtoV1 | null {
  const run = deps.coordinator.check(deps.caller.ownerUserId, runId);
  return run && run.ownerUserId === deps.caller.ownerUserId && run.workspaceId === deps.caller.workspaceId ? run : null;
}

function ownedRun(deps: AgentRunToolBridgeDeps, runId: string): AgentRunDtoV1 {
  const run = ownedRunOrNull(deps, runId);
  if (!run) throw new Error('Run not found');
  return run;
}

function compactRun(run: AgentRunDtoV1, denial?: RunPermissionDenial | null) {
  return {
    id: run.id,
    agent: { name: run.effectiveDefinition.name, definitionId: run.definitionId, definitionRevision: run.definitionRevision },
    task: run.task,
    status: run.status,
    waitingReason: run.waitingReason,
    activeAttemptId: run.activeAttemptId,
    serviceTier: runServiceTier(run),
    compactHandoff: withPermissionDenial(run.resultBundle ? compactResultHandoff(run.resultBundle) : '', denial) || null,
    createdAt: run.createdAt,
    completedAt: run.completedAt,
  };
}

/** The tier the Run asked for and, once an Attempt started, the one it runs at (null: standard); null without a request. */
function runServiceTier(run: AgentRunDtoV1): { requested: string; actual?: string | null } | null {
  if (run.serviceTier) return run.serviceTier;
  const requested = run.effectiveDefinition.runtimeProfile.serviceTier;
  return requested ? { requested } : null;
}

/** Why a cancelled or failed Run stopped (the Run's stopReason): a limit reads apart from a user's cancel. */
function stopReason(run: AgentRunDtoV1): { stopReason?: { code: string; message: string } } {
  return run.stopReason ? { stopReason: run.stopReason } : {};
}

function compactBundle(bundle: ResultBundleV1 | null) {
  return bundle ? { status: bundle.status, handoff: bundle.handoff, changeSet: bundle.changeSet ?? null, ...(bundle.permissionDenial ? { permissionDenial: bundle.permissionDenial } : {}) } : null;
}

async function watchResult(deps: AgentRunToolBridgeDeps, watch: AgentRunWatchDtoV1, active: boolean) {
  const runs = watch.runIds.map((id) => deps.coordinator.check(deps.caller.ownerUserId, id))
    .filter((run): run is AgentRunDtoV1 => !!run && run.workspaceId === deps.caller.workspaceId);
  return {
    version: 1,
    watch,
    runs: await Promise.all(runs.map((run) => parentRunView(deps, run))),
    stillRunning: active && !runs.some((run) => run.status === AgentRunStatus.Failed || run.status === AgentRunStatus.Cancelled),
  };
}

function publicRuntimeProfile(profile: AgentDefinitionDtoV1['runtimeProfile']) {
  return { version: 1, runtimeId: profile.runtimeId, providerId: profile.providerId ?? null, modelId: profile.modelId ?? null, reasoning: profile.reasoning ?? null, serviceTier: profile.serviceTier ?? null, modeId: profile.modeId ?? null };
}

function completionMode(value: unknown): AgentRunCompletionMode {
  if (value === 'notify') return AgentRunCompletionMode.Notify;
  if (value === 'wake') return AgentRunCompletionMode.Wake;
  if (value === 'detach') return AgentRunCompletionMode.Detach;
  return AgentRunCompletionMode.Wait;
}

function watchCondition(value: unknown): WatchConditionV1 {
  const raw = objectOrNull(value) ?? { kind: 'all' };
  const kind = raw.kind;
  if (kind === 'quorum') return { version: 1, kind, count: requiredInteger(raw.count, 'condition.count', 1) };
  if (kind === 'deadline') return { version: 1, kind, at: requiredInteger(raw.at, 'condition.at', 0) };
  if (kind === 'all' || kind === 'any' || kind === 'manual') return { version: 1, kind };
  throw new Error('unsupported Watch condition');
}

function boundedTimeout(value: unknown, max: number): number {
  if (value === undefined) return Math.min(30_000, max);
  return Math.min(requiredInteger(value, 'timeoutMs', 0), max);
}

function requiredInteger(value: unknown, name: string, min: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < min) throw new Error(`${name} must be an integer >= ${min}`);
  return value as number;
}

function requiredString(value: unknown, name: string): string {
  const result = optionalString(value);
  if (!result) throw new Error(`${name} is required`);
  return result;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function objectOrNull(value: unknown): Record<string, any> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : null;
}

function stringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) throw new Error(`${name} must be an array of strings`);
  return [...new Set(value.map((item) => item.trim()))];
}
