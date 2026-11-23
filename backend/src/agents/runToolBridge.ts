import {
  AGENT_RUN_LIMITS,
  DELEGATION_SCOPES,
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunCompletionMode,
  AgentRunInvocationMode,
  AgentRunStatus,
  AgentRunWaitingReason,
  type AgentDefinitionDtoV1,
  type AgentRunAttemptDtoV1,
  type AgentRunDtoV1,
  type AgentRunInputRequestV1,
  type AgentRunInteractionDtoV1,
  type AgentRunListQueryV1,
  type JsonValue,
  type AgentRunWatchDtoV1,
  type DelegationPolicyProblem,
  type DelegationPolicyV1,
  type DelegationScope,
  type EffectiveCapabilitySnapshotV1,
  type ResultBundleV1,
  type WatchConditionV1,
  validateDelegationPolicyBody,
} from 'michi-shared';
import { compactResultHandoff } from './runs/resultBundle';
import { DEFAULT_PLATFORM_POLICY } from './runs/effectivePermissionPolicy';
import { spawnAgentRequest } from './spawnAgentRequest';
import { isTerminalRunStatus } from './runs/agentRunStateMachine';
import { permissionAnswer } from './runs/agentRunInteractions';
import type { SpawnCoordinatedRunInput } from './runs/ports';
import {
  resolveAgentRunInvocation,
  type ActiveTurnResolver,
  type AgentRunCaller,
} from './agentRunInvocation';
import type { AgentRunToolInvoker } from 'michi-runtime/internal/contract/tools';
import type { ProposeDelegationPolicyResult } from '../services/delegationPolicies';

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
  input(ownerUserId: string, runId: string, request: AgentRunInputRequestV1, operationId: string, answersPermission?: boolean): Promise<boolean>;
  respondInteraction(ownerUserId: string, runId: string, interactionId: string, response: JsonValue, operationId: string): Promise<AgentRunInteractionDtoV1 | null>;
  cancel(ownerUserId: string, runId: string, reason: string | null, expectedAttemptId?: string | null, operationId?: string): Promise<boolean>;
}

interface RepositoryPort {
  listRuns(ownerUserId: string, query: AgentRunListQueryV1): AgentRunDtoV1[];
  listAttempts?(ownerUserId: string, runId: string): AgentRunAttemptDtoV1[];
  listInteractions?(ownerUserId: string, runId: string): AgentRunInteractionDtoV1[];
  getWatch(ownerUserId: string, watchId: string): AgentRunWatchDtoV1 | null;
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
}

/** A chat's delegation policies (services/delegationPolicies.ts). */
export interface DelegationPolicyPort {
  /** The runtimes a profile may name: those that run Agent Runs here. */
  runtimeIds(): readonly string[];
  effective(ownerUserId: string, nodeId: string): DelegationPolicyV1 | null;
  propose(ownerUserId: string, nodeId: string, scope: DelegationScope, body: unknown): ProposeDelegationPolicyResult;
}

export interface AgentRunToolBridgeDeps {
  caller: AgentRunCaller;
  activeTurns: ActiveTurnResolver;
  definitions: DefinitionServicePort;
  coordinator: CoordinatorPort;
  repository: RepositoryPort;
  watches: WatchCoordinatorPort;
  delegation?: DelegationPolicyPort;
  /** The capability snapshot a spawned Run of this runtime gets when its definition names none; absent: none. */
  defaultCapabilities?(ownerUserId: string, workspaceId: string, runtimeId: string, writes: boolean): EffectiveCapabilitySnapshotV1;
  maxWaitMs?: number;
  /** Active Runs one conversation may have spawned at once; default the platform policy's. */
  maxConcurrentRuns?: number;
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
        case 'spawn_agent': return spawnAgent(deps, args, meta.runtimeToolCallId ?? null);
        case 'check_agent': return checkAgent(deps, requiredString(args.runId, 'runId'));
        case 'wait_agent': return waitAgent(deps, args, boundedTimeout(args.timeoutMs, maxWaitMs));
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

async function spawnAgent(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, runtimeToolCallId: string | null) {
  const invocation = await resolveAgentRunInvocation(deps.caller, deps.activeTurns, runtimeToolCallId);
  const { ownerUserId, workspaceId } = deps.caller;
  const chat = deps.caller.kind === 'conversation' ? deps.caller.parentNodeId : null;
  const policy = chat ? deps.delegation?.effective(ownerUserId, chat) ?? null : null;
  const { request, delegation } = spawnAgentRequest({ ...args, completionMode: completionMode(args.completionMode) }, {
    workspaceId, anchor: invocation.anchor, chat: chat !== null, policy,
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
    const operationId = invocation.operationId({ tool: 'spawn_agent', agentId, ephemeralDefinition, task, contextManifest });
    run = await deps.coordinator.spawn({
      operationId,
      ownerUserId,
      workspaceId,
      definitionId: agentId,
      ephemeralDefinition,
      invocationMode: AgentRunInvocationMode.Delegated,
      completionMode: request.completionMode,
      ...invocation.anchor,
      task,
      contextManifest,
      permissionRestriction: request.permissionRestriction,
      environment: request.environment,
      expectedResult: request.expectedResult,
      runTtlMs: request.runTtlMs,
      delegation,
    });
  } finally {
    release?.();
  }
  const watch = deps.watches.watchSpawnedRun(run);
  void deps.coordinator.start(ownerUserId, run.id).catch(() => undefined);
  return { version: 1, run: compactRun(run), ...(delegation ? { delegation } : {}), ...(watch ? { watchId: watch.id } : {}) };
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

function checkAgent(deps: AgentRunToolBridgeDeps, runId: string) {
  const run = deps.coordinator.check(deps.caller.ownerUserId, runId);
  if (!run || run.workspaceId !== deps.caller.workspaceId) throw new Error('Run not found');
  return { version: 1, run: { ...compactRun(run), ...stopReason(deps, run), ...pendingPermissionView(deps, run) } };
}

async function waitAgent(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, timeoutMs: number) {
  const runId = optionalString(args.runId);
  const watchId = optionalString(args.watchId);
  if ((runId === null) === (watchId === null)) throw new Error('wait_agent requires exactly one runId or watchId');
  if (runId) {
    const current = deps.coordinator.check(deps.caller.ownerUserId, runId);
    if (!current || current.workspaceId !== deps.caller.workspaceId) throw new Error('Run not found');
    const result = await deps.coordinator.wait(deps.caller.ownerUserId, runId, timeoutMs, args.untilTerminal === true);
    return { version: 1, run: result.run ? { ...compactRun(result.run), ...stopReason(deps, result.run), ...pendingPermissionView(deps, result.run) } : null,
      resultBundle: compactBundle(result.resultBundle), stillRunning: result.stillRunning };
  }
  return waitForWatch(deps, watchId!, timeoutMs);
}

async function waitForWatch(deps: AgentRunToolBridgeDeps, watchId: string, timeoutMs: number) {
  let watch = deps.repository.getWatch(deps.caller.ownerUserId, watchId);
  if (!watch || watch.workspaceId !== deps.caller.workspaceId) throw new Error('Watch not found');
  // Historical Watches may outlive deleted Runs. Empty membership is inert and
  // must not accidentally satisfy all/any or create a continuation.
  if (watch.runIds.length === 0) return { version: 1, watch, runs: [], stillRunning: false };
  await deps.watches.evaluate(deps.caller.ownerUserId, watchId);
  watch = deps.repository.getWatch(deps.caller.ownerUserId, watchId) ?? watch;
  if (watch.status !== 'active') return watchResult(deps, watch, false);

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
  const runs = watch.runIds.map((id) => deps.coordinator.check(deps.caller.ownerUserId, id)).filter((run): run is AgentRunDtoV1 => !!run);
  const failed = runs.some((run) => run.status === AgentRunStatus.Failed || run.status === AgentRunStatus.Cancelled);
  return { version: 1, watch, runs: runs.map(compactRun), stillRunning: watch.status === 'active' && !failed };
}

async function sendAgentInput(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, runtimeToolCallId: string | null) {
  const runId = requiredString(args.runId, 'runId');
  const run = ownedRun(deps, runId);
  const invocation = await resolveAgentRunInvocation(deps.caller, deps.activeTurns, runtimeToolCallId);
  const mode = args.mode === 'immediate' ? 'immediate' : 'queued';
  const text = requiredString(args.text, 'text');
  const pending = pendingPermission(deps, run);
  const answer = pending ? permissionAnswer(text) : null;
  if (pending && answer) {
    assertAnswersPermission(deps.caller, run, pending, optionalString(args.interactionId));
    const answered = await deps.coordinator.respondInteraction(deps.caller.ownerUserId, runId, pending.id, {
      version: 1, text, decision: answer === 'deny' ? 'deny' : 'allow', answeredBy: answeredBy(deps.caller),
    }, invocation.operationId({ tool: 'send_agent_input', runId, text: args.text, interactionId: pending.id }));
    return { version: 1, runId, accepted: answered !== null, mode, delivery: 'answer', interactionId: pending.id };
  }
  // Only an answer naming the permission it answers (above) answers one: any other text is steering.
  const accepted = await deps.coordinator.input(deps.caller.ownerUserId, runId, {
    version: 1, text, mode, expectedAttemptId: optionalString(args.expectedAttemptId) ?? run.activeAttemptId,
  }, invocation.operationId({ tool: 'send_agent_input', runId, text: args.text, mode }), false);
  const delivery = run.status !== AgentRunStatus.Waiting ? 'steering'
    : run.waitingReason === AgentRunWaitingReason.Permission ? 'held_until_permission_answered' : 'answer';
  return { version: 1, runId, accepted, mode, delivery };
}

/** The permission the Run waits for an answer to, if it waits for one. */
function pendingPermission(deps: AgentRunToolBridgeDeps, run: AgentRunDtoV1): AgentRunInteractionDtoV1 | null {
  if (run.status !== AgentRunStatus.Waiting || run.waitingReason !== AgentRunWaitingReason.Permission) return null;
  return deps.repository.listInteractions?.(deps.caller.ownerUserId, run.id)
    .filter((interaction) => interaction.kind === 'permission' && interaction.status === 'pending').at(-1) ?? null;
}

/** What a pending permission asks, as its parent answers it with send_agent_input. */
function pendingPermissionView(deps: AgentRunToolBridgeDeps, run: AgentRunDtoV1) {
  const pending = pendingPermission(deps, run);
  if (!pending) return {};
  const request = objectOrNull(pending.request) ?? {};
  return { pendingPermission: { interactionId: pending.id, title: optionalString(request.title), detail: optionalString(request.detail) } };
}

/**
 * A permission answer comes from the chat or Run that spawned the Run, and
 * names the permission it answers, so it cannot approve a request raised
 * after the parent read the one it meant. The user answers in the Run pane.
 */
function assertAnswersPermission(caller: AgentRunCaller, run: AgentRunDtoV1, pending: AgentRunInteractionDtoV1, interactionId: string | null): void {
  const parent = caller.kind === 'conversation' ? run.parentRunId === null && run.parentNodeId === caller.parentNodeId
    : run.parentRunId === caller.parentRunId;
  if (!parent) throw new Error('send_agent_input: only the chat or Run that spawned this Run answers its permission requests; the user answers them in its Run pane');
  if (interactionId === pending.id) return;
  const request = objectOrNull(pending.request) ?? {};
  const asked = [optionalString(request.title), optionalString(request.detail)].filter(Boolean).join('\n');
  throw new Error(`send_agent_input: Run ${run.id} waits for permission ${pending.id}${asked ? `:\n${asked}\n` : '. '}Fix: read what it asks, then pass interactionId "${pending.id}" with your answer`);
}

function answeredBy(caller: AgentRunCaller): JsonValue {
  return caller.kind === 'conversation' ? { kind: 'parent_agent', nodeId: caller.parentNodeId } : { kind: 'parent_agent', runId: caller.parentRunId };
}

async function cancelAgent(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>, runtimeToolCallId: string | null) {
  const runId = requiredString(args.runId, 'runId');
  const run = ownedRun(deps, runId);
  const invocation = await resolveAgentRunInvocation(deps.caller, deps.activeTurns, runtimeToolCallId);
  const accepted = await deps.coordinator.cancel(deps.caller.ownerUserId, runId, optionalString(args.reason),
    optionalString(args.expectedAttemptId) ?? run.activeAttemptId,
    invocation.operationId({ tool: 'cancel_agent', runId, reason: args.reason }));
  return { version: 1, runId, accepted };
}

async function createWatch(deps: AgentRunToolBridgeDeps, state: AgentRunToolState,
  args: Record<string, unknown>, runtimeToolCallId: string | null) {
  const runIds = stringArray(args.runIds, 'runIds');
  if (!runIds.length) throw new Error('watch_agent_runs requires at least one Run');
  runIds.forEach((id) => ownedRun(deps, id));
  const invocation = await resolveAgentRunInvocation(deps.caller, deps.activeTurns, runtimeToolCallId);
  const completionMode = args.completionMode === 'wake' ? 'wake' : 'notify';
  const condition = watchCondition(args.condition);
  // Runs spawned with wake are already watched; a second wake Watch would wake the Parent twice.
  const spawnWatch = completionMode === 'wake' && condition.kind === 'all'
    ? deps.watches.spawnWatchHolding(deps.caller.ownerUserId, runIds, invocation.anchor) : null;
  if (spawnWatch) return { version: 1, watch: spawnWatch };
  const watch = deps.watches.create(deps.caller.ownerUserId, deps.caller.workspaceId, runIds,
    condition, completionMode, {
      parentRunId: invocation.anchor.parentRunId,
      parentNodeId: invocation.anchor.parentNodeId,
      parentTurnId: invocation.anchor.parentTurnId,
    }, invocation.operationId({ tool: 'watch_agent_runs', runIds, condition: args.condition, completionMode }));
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
  addRunIds.forEach((id) => ownedRun(deps, id));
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

const PROPOSAL_NOTE = 'The user confirms or discards this policy on its card; nothing applies until they confirm. End your turn now.';

function policyProblems(problems: readonly DelegationPolicyProblem[]): Error {
  return new Error(`The policy was not proposed:\n${problems.map((problem) => `- ${problem.path || 'policy'}: ${problem.message}. Fix: ${problem.fix}`).join('\n')}`);
}

/** Stores the chat's proposal as a draft for the user's card; it writes no policy. */
function proposeDelegation(deps: AgentRunToolBridgeDeps, args: Record<string, unknown>) {
  if (deps.caller.kind !== 'conversation' || !deps.delegation) throw new Error('propose_delegation_policy is for a chat, whose user confirms the policy');
  const scope = (args.scope ?? 'workspace') as DelegationScope;
  if (!DELEGATION_SCOPES.includes(scope)) throw new Error(`scope must be one of: ${DELEGATION_SCOPES.join(', ')}`);
  const validated = validateDelegationPolicyBody(args.policy);
  if (!validated.ok) throw policyProblems(validated.problems);
  const runtimeIds = deps.delegation.runtimeIds();
  const unknown = Object.entries(validated.policy.profiles).filter(([, profile]) => !runtimeIds.includes(profile.runtimeId));
  if (unknown.length) {
    throw policyProblems(unknown.map(([name, profile]) => ({
      path: `profiles.${name}.runtimeId`, message: `Runtime "${profile.runtimeId}" cannot run Agent Runs here`, fix: `Use one of: ${runtimeIds.join(', ')}`,
    })));
  }
  const proposed = deps.delegation.propose(deps.caller.ownerUserId, deps.caller.parentNodeId, scope, validated.policy);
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

function ownedRun(deps: AgentRunToolBridgeDeps, runId: string): AgentRunDtoV1 {
  const run = deps.coordinator.check(deps.caller.ownerUserId, runId);
  if (!run || run.workspaceId !== deps.caller.workspaceId) throw new Error('Run not found');
  return run;
}

function compactRun(run: AgentRunDtoV1) {
  return {
    id: run.id,
    agent: { name: run.effectiveDefinition.name, definitionId: run.definitionId, definitionRevision: run.definitionRevision },
    task: run.task,
    status: run.status,
    waitingReason: run.waitingReason,
    activeAttemptId: run.activeAttemptId,
    serviceTier: runServiceTier(run),
    compactHandoff: run.resultBundle ? compactResultHandoff(run.resultBundle) : null,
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

/** Why a cancelled or failed Run stopped, its last Attempt's error: a limit reads apart from a user's cancel. */
function stopReason(deps: AgentRunToolBridgeDeps, run: AgentRunDtoV1): { stopReason?: { code: string; message: string } } {
  if (run.status !== AgentRunStatus.Cancelled && run.status !== AgentRunStatus.Failed) return {};
  const error = deps.repository.listAttempts?.(deps.caller.ownerUserId, run.id).at(-1)?.error;
  return error ? { stopReason: { code: error.code, message: error.message } } : {};
}

function compactBundle(bundle: ResultBundleV1 | null) {
  return bundle ? { status: bundle.status, handoff: bundle.handoff, changeSet: bundle.changeSet ?? null } : null;
}

function watchResult(deps: AgentRunToolBridgeDeps, watch: AgentRunWatchDtoV1, stillRunning: boolean) {
  return {
    version: 1,
    watch,
    runs: watch.runIds.map((id) => deps.coordinator.check(deps.caller.ownerUserId, id)).filter((run): run is AgentRunDtoV1 => !!run).map(compactRun),
    stillRunning,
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
