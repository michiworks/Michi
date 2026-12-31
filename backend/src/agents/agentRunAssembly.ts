import { RUN_EXTERNAL_TOOL_NAMES } from 'michi-runtime/internal/contract/tools';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import {
  AgentRunEventType,
  AgentRunStatus,
  isDelegatedSubagentRun,
  MAX_RUN_TTL_MS,
  type AgentRunEventV1,
  type AgentPermissionPolicyV1,
  type AgentRunDtoV1,
} from 'michi-shared';
import { AgentDefinitionService } from '../services/agentDefinitionService';
import { AgentDefinitionsRepository } from '../services/agentDefinitionsRepository';
import {
  AgentCapabilityCatalog,
  AgentRunToolCapabilitySource,
  BuiltinAgentCapabilitySource,
} from '../services/agentCapabilityCatalog';
import { AgentRunsRepository } from '../services/agentRunsRepository';
import { callerPermissionPort } from '../services/runs/callerContext';
import { subscribeRunChanges } from '../services/runs/runEvents';
import { readRunFeedHeader } from '../services/runs/runFeedReads';
import { AgentRunActionsService, createRunCheckoutRelease, createRunGitHandoffResolver } from '../services/agentRunActions';
import { effectiveDelegationPolicyForChat, proposeDelegationPolicy } from '../services/delegationPolicies';
import { getDb, runInTransaction } from '../services/db';
import { getMichiDataDir } from '../services/dataDir';
import { getWorkspace, listWorkspaces } from '../services/dbRepository';
import { workspaceOwnerMatches } from '../services/agentOwner';
import { AgentRunApiService, type AgentRunRouteService } from '../routes/agentRuns';
import type { AgentRunSseDeps } from '../routes/agentRunSse';
import { AgentRunCoordinator } from './runs/agentRunCoordinator';
import { AgentRunWatchCoordinator } from './runs/agentRunWatchCoordinator';
import { AgentRunRetention } from './runs/agentRunRetention';
import { DefaultExecutionEnvironmentProvider } from './runs/executionEnvironment';
import { GitWorktreeEnvironment } from './runs/gitWorktreeEnvironment';
import type { ResolveRunGitHandoff } from './runs/runGitHandoff';
import { isWithinRoot } from './tools/pathSandbox';
import { FileRunContextSnapshotStore } from './runs/runContextSnapshotStore';
import { RuntimeRunExecutor } from './runs/runtimeRunExecutor';
import { RuntimeRunAdapterRegistry } from './runs/runtimeRunAdapterRegistry';
import { PiRunAdapter } from './runs/piRunAdapter';
import { ClaudeRunAdapter } from './runs/claudeRunAdapter';
import { KiroRunAdapter } from './runs/kiroRunAdapter';
import { CodexRunAdapter } from './runs/codexRunAdapter';
import { DEFAULT_PLATFORM_POLICY } from './runs/effectivePermissionPolicy';
import {
  systemAgentRunClock,
  type AgentRunClock,
  type AgentRunCleanupResources,
  type AgentRunExecutor,
  type AgentRunNotifier,
  type AgentRunResourceCleaner,
  type AgentRunWorkspaceResolver,
  type ParentContinuationSink,
  type RunContextSnapshotStore,
  type WatchWakePort,
} from './runs/ports';
import { createAgentRunWakeSources, parentContinuationPrompt, type AgentRunWakeSource } from './runs/agentRunWakeSources';
import { getRuntime } from './registry';
import { createAgentRunToolBridge, type AgentRunToolBridgeDeps, type AgentRunToolInvoker, type DelegationPolicyPort } from './runToolBridge';
import type { ActiveTurnResolver, AgentRunCaller } from './agentRunInvocation';
import {
  AgentRunParentDelivery,
  type ParentContinuationDeliveryInput,
  type ParentDeliveryRecord,
  type ParentDeliveryRecordStore,
} from './agentRunParentDelivery';
import type { ChatManager } from '../services/chatManager';
import { chatHub as defaultChatHub, type ChatHub, type TurnFinalizedEvent } from './chatHub';
import type { WorkflowAgentRunsPort } from '../services/workflows/executors/runExecutor';
import { log } from '../services/logger';
import { externalToolReadOnly } from '../services/externalToolGateway';

/** The builtin tools a spawned Run gets when its definition names none: reads and the web, and edits and commands when it writes.
 * A Claude Run's allowlist maps web_search and fetch_content to its WebSearch and WebFetch. */
const RUN_READ_TOOLS = [...RUN_EXTERNAL_TOOL_NAMES, 'read', 'ls', 'grep', 'find', 'web_search', 'fetch_content'];
const RUN_WRITE_TOOLS = ['write', 'edit', 'bash'];

const DEFAULT_HEARTBEAT_MS = 10_000;
const DEFAULT_MAINTENANCE_MS = 60_000;

export interface RecoveryRunRecord {
  run: AgentRunDtoV1;
  leaseExpiresAt: number | null;
}

export interface AgentRunRecoverySource {
  list(afterId: string | null, limit: number): RecoveryRunRecord[];
  reclaimExpired(record: RecoveryRunRecord, now: number, instanceId: string): boolean;
}

export interface AgentRunRecoverySummary {
  launched: number;
  reclaimed: number;
  waiting: number;
  watchesEvaluated: number;
  deliveriesRetried: number;
  failures: Array<{ id: string; message: string }>;
}

export interface AgentRunAssemblyDeps {
  enabled?: boolean;
  isEnabled?: () => boolean;
  instanceId?: string;
  clock?: AgentRunClock;
  dataDir?: string;
  defaultCwd?: string;
  heartbeatIntervalMs?: number;
  maintenanceIntervalMs?: number;
  shutdownDrainTimeoutMs?: number;
  repository?: AgentRunsRepository;
  definitionService?: AgentDefinitionService;
  coordinator?: AgentRunCoordinator;
  watches?: AgentRunWatchCoordinator;
  retention?: AgentRunRetention;
  executor?: AgentRunExecutor;
  registry?: RuntimeRunAdapterRegistry;
  modelCatalogs?: DelegationPolicyPort['modelCatalogs'];
  contexts?: RunContextSnapshotStore;
  notifier?: AgentRunNotifier;
  parentSink?: ParentContinuationSink;
  /**
   * The wakes owed Parent chats (server.ts: wakeStore and the wake
   * dispatcher): a fired chat Watch's run_end wake and a waiting Run's
   * run_question wake. Absent: nothing schedules them in this process.
   */
  wakes?: WatchWakePort;
  resourceCleaner?: AgentRunResourceCleaner;
  workspaces?: AgentRunWorkspaceResolver;
  activeTurns?: ActiveTurnResolver;
  recoverySource?: AgentRunRecoverySource;
  chatManager?: ChatManager;
  chatHub?: ChatHub;
  platformPermissionPolicy?: AgentPermissionPolicyV1;
}

class SqliteRecoverySource implements AgentRunRecoverySource {
  constructor(private readonly repository: AgentRunsRepository) {}

  list(afterId: string | null, limit: number): RecoveryRunRecord[] {
    const params: Array<string | number> = [];
    const cursor = afterId ? 'AND id > ?' : '';
    if (afterId) params.push(afterId);
    params.push(Math.max(1, Math.min(limit, 100)));
    const rows = getDb().prepare(`SELECT id, owner_user_id, lease_expires_at FROM agent_runs
      WHERE status IN ('queued','preparing','running','waiting','recovering') ${cursor}
      ORDER BY id LIMIT ?`).all(...params) as Array<{
        id: string;
        owner_user_id: string;
        lease_expires_at: number | null;
      }>;
    return rows.flatMap((row) => {
      const run = this.repository.getRun(row.owner_user_id, row.id);
      return run ? [{ run, leaseExpiresAt: row.lease_expires_at }] : [];
    });
  }

  reclaimExpired(record: RecoveryRunRecord, now: number, instanceId: string): boolean {
    const run = record.run;
    if (run.status !== AgentRunStatus.Preparing && run.status !== AgentRunStatus.Running) return false;
    return runInTransaction(() => {
      const nextSeq = run.latestEventSeq + 1;
      const changed = getDb().prepare(`UPDATE agent_runs SET
        status = 'recovering', waiting_reason = NULL,
        lease_token = NULL, lease_owner = NULL, lease_expires_at = NULL,
        latest_event_seq = ?, updated_at = ?
        WHERE id = ? AND owner_user_id = ? AND latest_event_seq = ?
          AND status IN ('preparing','running') AND lease_expires_at <= ?`).run(
        nextSeq, now, run.id, run.ownerUserId, run.latestEventSeq, now,
      );
      if (Number(changed.changes) !== 1) return false;
      if (run.activeAttemptId) {
        const error = JSON.stringify({
          version: 1,
          code: 'backend_restart',
          category: 'transient',
          message: `Attempt lease expired before recovery by ${instanceId}`,
          retryable: true,
        });
        getDb().prepare(`UPDATE agent_run_attempts SET status = 'failed', completed_at = ?, error = ?
          WHERE id = ? AND run_id = ? AND status NOT IN ('completed','failed','cancelled')`)
          .run(now, error, run.activeAttemptId, run.id);
      }
      getDb().prepare(`INSERT INTO agent_run_events
        (run_id, seq, attempt_id, type, payload, created_at) VALUES (?, ?, ?, 'recovery_started', ?, ?)`)
        .run(run.id, nextSeq, run.activeAttemptId, JSON.stringify({
          version: 1,
          reason: 'expired_lease',
          previousStatus: run.status,
          recoveryInstanceId: instanceId,
        }), now);
      return true;
    });
  }
}

class WatchDeliveryRecordStore implements ParentDeliveryRecordStore {
  get(deliveryId: string): ParentDeliveryRecord | null {
    const row = getDb().prepare(`SELECT delivery_id, requested_turn_id, delivery_status
      FROM agent_run_watches WHERE delivery_id = ?`).get(deliveryId) as {
        delivery_id: string;
        requested_turn_id: string;
        delivery_status: 'pending' | 'delivered' | 'undeliverable';
      } | undefined;
    if (!row) return null;
    return {
      deliveryId: row.delivery_id,
      requestedTurnId: row.requested_turn_id,
      state: row.delivery_status,
    };
  }

  createPending(input: ParentContinuationDeliveryInput): ParentDeliveryRecord {
    const existing = this.get(input.deliveryId);
    if (!existing) throw new Error('Parent delivery record was not committed by its Watch');
    if (existing.requestedTurnId !== input.requestedTurnId) throw new Error('Parent delivery requested turn mismatch');
    return existing;
  }

  markDelivering(deliveryId: string): ParentDeliveryRecord {
    const record = this.get(deliveryId);
    if (!record) throw new Error('Parent delivery record not found');
    return record.state === 'pending' ? { ...record, state: 'delivering' } : record;
  }

  markTerminal(deliveryId: string, state: 'delivered' | 'undeliverable'): ParentDeliveryRecord {
    const now = Date.now();
    getDb().prepare(`UPDATE agent_run_watches SET delivery_status = ?, delivered_at = ?, updated_at = ?
      WHERE delivery_id = ? AND delivery_status = 'pending'`).run(state, now, now, deliveryId);
    return this.get(deliveryId) ?? { deliveryId, requestedTurnId: '', state };
  }
}

/**
 * Continues a Parent Run when a wake Watch of it fires: the handoff goes in
 * as the Parent's queued input. A Parent chat's wake is a run_end wake the
 * wake dispatcher delivers (agents/runs/agentRunWakeSources.ts), never this.
 */
class ProductionParentTarget {
  constructor(private readonly coordinator: AgentRunCoordinator) {}

  async continueParent(input: ParentContinuationDeliveryInput): Promise<'delivered' | 'undeliverable'> {
    if (input.parentNodeId || !input.parentRunId) return 'undeliverable';
    const parent = this.coordinator.check(input.ownerUserId, input.parentRunId);
    if (!parent?.activeAttemptId) return 'undeliverable';
    try {
      const accepted = await this.coordinator.input(input.ownerUserId, parent.id, {
        version: 1,
        text: parentContinuationPrompt(input.runIds, input.handoff),
        mode: 'queued',
        expectedAttemptId: parent.activeAttemptId,
      }, input.deliveryId);
      return accepted ? 'delivered' : 'undeliverable';
    } catch {
      return 'undeliverable';
    }
  }
}

class DefaultWorkspaceResolver implements AgentRunWorkspaceResolver {
  constructor(
    private readonly defaultCwd: string,
    private readonly policy: AgentPermissionPolicyV1,
  ) {}

  resolve(ownerUserId: string, workspaceId: string) {
    const workspace = getWorkspace(workspaceId);
    if (!workspace || !workspaceOwnerMatches(workspace.owner_user_id ?? null, ownerUserId)) {
      throw new Error('workspace not found');
    }
    return { cwd: workspace.cwd ?? this.defaultCwd, permissionPolicy: this.policy };
  }
}

export class FileSystemRunCleaner implements AgentRunResourceCleaner {
  private readonly contextsRoot: string;
  private readonly worktrees: GitWorktreeEnvironment;

  constructor(dataDir: string, private readonly contexts: RunContextSnapshotStore) {
    this.contextsRoot = path.resolve(dataDir, 'agent-runs', 'context-snapshots');
    this.worktrees = new GitWorktreeEnvironment({ dataRoot: dataDir });
  }

  async cleanup(runId: string): Promise<void> {
    const row = getDb().prepare('SELECT context_manifest, execution_environment FROM agent_runs WHERE id = ?')
      .get(runId) as { context_manifest: string; execution_environment: string } | undefined;
    if (!row) return;
    await this.cleanupResources(runId, {
      contextManifest: JSON.parse(row.context_manifest),
      executionEnvironment: JSON.parse(row.execution_environment),
    });
  }

  async cleanupResources(runId: string, resources: AgentRunCleanupResources): Promise<void> {
    const manifest = resources.contextManifest as { entries?: Array<{ snapshotPath?: string }> };
    const snapshotRoots = new Set<string>();
    for (const entry of manifest.entries ?? []) {
      if (!entry.snapshotPath) continue;
      const candidate = path.resolve(entry.snapshotPath, '..', '..');
      if (isWithinRoot(candidate, this.contextsRoot)) snapshotRoots.add(candidate);
    }
    for (const root of snapshotRoots) await rm(root, { recursive: true, force: true });
    await this.contexts.cleanup(runId);

    const environment = resources.executionEnvironment as { kind?: string; cwd?: string };
    if (environment.kind !== 'git_worktree' || !environment.cwd) return;
    // The worktree was created under the data directory's real path, which a
    // symlinked data directory does not spell the same way: discardWorktree
    // checks it against that real path and removes only the lease's worktree.
    await this.worktrees.discardWorktree(environment.cwd);
  }
}

const AGENT_RUNS_OFF = 'Agent Runs are off. Turn them on in Settings › Experimental.';

export class AgentRunAssembly {
  readonly repository: AgentRunsRepository;
  readonly definitionService: AgentDefinitionService;
  readonly coordinator: AgentRunCoordinator;
  readonly watches: AgentRunWatchCoordinator;
  readonly routeService: AgentRunRouteService;
  readonly sse: AgentRunSseDeps;
  readonly actions: AgentRunActionsService;
  readonly resourceCleaner: AgentRunResourceCleaner;

  private readonly clock: AgentRunClock;
  private readonly isFeatureEnabled: () => boolean;
  private readonly instanceId: string;
  private readonly recoverySource: AgentRunRecoverySource;
  private readonly retention: AgentRunRetention;
  private readonly heartbeatIntervalMs: number;
  private readonly maintenanceIntervalMs: number;
  private readonly shutdownDrainTimeoutMs: number;
  private readonly timerHandles = new Set<unknown>();
  private readonly background = new Set<Promise<unknown>>();
  private readonly activeTurns: ActiveTurnResolver;
  private readonly hub: ChatHub;
  private readonly gitHandoff: ResolveRunGitHandoff;
  private readonly platformPolicy: AgentPermissionPolicyV1;
  private readonly delegation: DelegationPolicyPort;
  private readonly defaultCapabilities: NonNullable<AgentRunToolBridgeDeps['defaultCapabilities']>;
  /** The folder a Run of this workspace starts from, as the coordinator resolves it: spawn_agent asks whether it is Git. */
  private readonly workspaceCwd: NonNullable<AgentRunToolBridgeDeps['workspaceCwd']>;
  private watchSubscription: (() => void) | null = null;
  private startPromise: Promise<AgentRunRecoverySummary> | null = null;
  private started = false;
  private stopping = false;
  private accepting = true;
  private admissionOpen: boolean;

  constructor(deps: AgentRunAssemblyDeps) {
    const initialEnabled = deps.enabled ?? false;
    this.isFeatureEnabled = deps.isEnabled ?? (() => initialEnabled);
    this.admissionOpen = deps.isEnabled ? false : this.enabled;
    this.clock = deps.clock ?? systemAgentRunClock;
    this.instanceId = deps.instanceId ?? `agent-run-${process.pid}`;
    this.heartbeatIntervalMs = deps.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
    this.maintenanceIntervalMs = deps.maintenanceIntervalMs ?? DEFAULT_MAINTENANCE_MS;
    this.shutdownDrainTimeoutMs = deps.shutdownDrainTimeoutMs ?? 5_000;
    const dataDir = deps.dataDir ?? getMichiDataDir();
    const defaultCwd = deps.defaultCwd ?? process.cwd();
    const platformPolicy = deps.platformPermissionPolicy ?? DEFAULT_PLATFORM_POLICY;
    this.platformPolicy = platformPolicy;
    const catalog = deps.definitionService?.capabilityCatalog ?? new AgentCapabilityCatalog(
      deps.isEnabled || this.enabled
        ? [new BuiltinAgentCapabilitySource(), new AgentRunToolCapabilitySource()]
        : [new BuiltinAgentCapabilitySource()],
    );
    const registry = deps.registry ?? new RuntimeRunAdapterRegistry([
      new PiRunAdapter(),
      new ClaudeRunAdapter(),
      new KiroRunAdapter(),
      new CodexRunAdapter(),
    ]);
    this.delegation = {
      runtimeIds: () => registry.supportedRuntimeIds().filter((id) => !!getRuntime(id)),
      effective: effectiveDelegationPolicyForChat,
      propose: proposeDelegationPolicy,
      modelCatalogs: deps.modelCatalogs,
    };
    // An allowlist runtime (Claude, Pi) runs only the tools a definition names; the others keep their own.
    this.defaultCapabilities = (ownerUserId, workspaceId, runtimeId, writes) => {
      const adapter = registry.get(runtimeId);
      if (!adapter) return { version: 1, entries: [] };
      const defaults = adapter.nativeToolMode === 'allowlist'
        ? [...RUN_READ_TOOLS, ...(writes ? RUN_WRITE_TOOLS : [])] : RUN_EXTERNAL_TOOL_NAMES;
      const available = new Set(catalog.list(ownerUserId, workspaceId).map((entry) => entry.id));
      const toolRefs = defaults.filter((id) => available.has(id));
      return catalog.resolve({ ownerUserId, workspaceId, definitionScope: 'workspace', toolRefs, skillRefs: [], mcpServerRefs: [] });
    };
    this.definitionService = deps.definitionService ?? new AgentDefinitionService({
      capabilityCatalog: catalog,
      repository: new AgentDefinitionsRepository({ capabilityCatalog: catalog }),
      adapterRegistry: registry,
    });
    this.repository = deps.repository ?? new AgentRunsRepository({ now: () => this.clock.now() });
    const workspaces = deps.workspaces ?? new DefaultWorkspaceResolver(defaultCwd, platformPolicy);
    this.workspaceCwd = (ownerUserId, workspaceId) => workspaces.resolve(ownerUserId, workspaceId).cwd;
    const allowedRoots = [dataDir, ...listWorkspaces().flatMap((workspace) => workspace.cwd ? [workspace.cwd] : [])];
    const contexts = deps.contexts ?? new FileRunContextSnapshotStore({ dataDir, allowedSourceRoots: allowedRoots });
    const cleaner = deps.resourceCleaner ?? new FileSystemRunCleaner(dataDir, contexts);
    this.resourceCleaner = cleaner;
    const worktrees = new GitWorktreeEnvironment({ dataRoot: dataDir, now: () => this.clock.now() });
    const gitHandoff = createRunGitHandoffResolver(worktrees, workspaces);
    this.gitHandoff = gitHandoff;
    const environments = new DefaultExecutionEnvironmentProvider({
      worktrees,
      now: () => this.clock.now(),
    });
    const notifier = deps.notifier ?? { notify: async () => {} };
    const placeholderSink: ParentContinuationSink = { deliver: async () => 'undeliverable' };
    this.coordinator = deps.coordinator ?? new AgentRunCoordinator({
      repository: this.repository,
      definitions: this.definitionService.repository,
      capabilities: catalog,
      contexts,
      environments,
      settleWorktree: (run) => gitHandoff(run, true),
      executor: deps.executor ?? new RuntimeRunExecutor({ registry, externalToolReadOnly }),
      workspaces,
      notifier,
      parentPermissions: callerPermissionPort(this.repository),
      parentSink: placeholderSink,
      resourceCleaner: cleaner,
      clock: this.clock,
      instanceId: this.instanceId,
      platformPermissionPolicy: platformPolicy,
      maxRunTtlMs: MAX_RUN_TTL_MS,
    });
    const hub = deps.chatHub ?? defaultChatHub;
    this.hub = hub;
    const productionParentSink = deps.parentSink ?? (deps.chatManager
      ? new AgentRunParentDelivery(new WatchDeliveryRecordStore(), new ProductionParentTarget(this.coordinator))
      : placeholderSink);
    this.watches = deps.watches ?? new AgentRunWatchCoordinator(this.repository, notifier, productionParentSink, this.clock,
      this.gitHandoff, deps.wakes ?? null);
    const api = new AgentRunApiService(this.coordinator, this.repository, this.watches);
    this.routeService = this.guardedRouteService(api);
    this.actions = new AgentRunActionsService({ runs: this.repository, worktrees, definitions: this.definitionService, chat: { hub, coordinator: this.coordinator } });
    this.sse = { source: this.repository, events: this.coordinator.events, now: () => this.clock.now() };
    this.retention = deps.retention ?? new AgentRunRetention(this.repository, cleaner,
      new AgentRunActionsService({ runs: this.repository, worktrees, definitions: this.definitionService }),
      createRunCheckoutRelease(worktrees, workspaces, gitHandoff));
    this.recoverySource = deps.recoverySource ?? new SqliteRecoverySource(this.repository);
    this.activeTurns = deps.activeTurns ?? {
      resolve: (input) => hub.resolveActiveInvocationAnchor({
        runtimeSessionId: input.runtimeSessionId,
        nodeId: input.parentNodeId,
        ownerUserId: input.ownerUserId,
        runtimeToolCallId: input.runtimeToolCallId,
      }),
    };
  }

  get enabled(): boolean {
    return this.isFeatureEnabled();
  }

  /** Opens spawn admission once startup recovery has finished. */
  completeFeatureEnable(): void {
    if (this.enabled && !this.stopping) this.admissionOpen = true;
  }

  /**
   * Settings › Experimental changed the switch. On: start as at boot (recover
   * the Runs left queued), then admit spawns. Off: admit nothing new; the
   * tools refuse every call (toolInvokerForSession, createToolInvoker), and
   * Runs already going finish or can be cancelled from their pane.
   */
  async featureSwitched(): Promise<void> {
    if (!this.enabled) {
      this.admissionOpen = false;
      return;
    }
    if (!this.started) await this.start();
    this.completeFeatureEnable();
  }

  /** Agent Run tools for a runtime session, or null while the feature is off —
   *  so the tools are not even advertised to the model, rather than listed and
   *  then refused when called. */
  toolInvokerForSession(caller: AgentRunCaller): AgentRunToolInvoker | null {
    return this.enabled ? this.createToolInvoker(caller) : null;
  }

  /**
   * What a script workflow's agent() steps start their Runs through
   * (services/workflows/executors/runExecutor.ts): spawns behind the same
   * admission as spawn_agent, the coordinator's events, and the
   * capabilities a Run gets by default. Null while Agent Runs are off.
   */
  workflowRuns(): WorkflowAgentRunsPort | null {
    if (!this.enabled) return null;
    return {
      spawn: (input) => this.withSpawnAdmission(() => this.coordinator.spawn(input)),
      start: (ownerUserId, runId) => { this.trackBackground(this.coordinator.start(ownerUserId, runId).catch(() => null)); },
      get: (ownerUserId, runId) => this.coordinator.check(ownerUserId, runId),
      cancel: (ownerUserId, runId, reason) => this.coordinator.cancel(ownerUserId, runId, reason),
      subscribe: (runId, listener) => this.coordinator.events.subscribe(runId, listener),
      stopReason: (ownerUserId, runId) => this.repository.listAttempts(ownerUserId, runId).at(-1)?.error?.message ?? null,
      defaultCapabilities: (ownerUserId, workspaceId, runtimeId, writes) => this.defaultCapabilities(ownerUserId, workspaceId, runtimeId, writes),
    };
  }

  /**
   * The run_end and run_question wake sources (agents/runs/agentRunWakeSources.ts)
   * server.ts registers with the wake dispatcher: they park while Agent Runs are off.
   */
  wakeSources(): AgentRunWakeSource[] {
    return createAgentRunWakeSources({ enabled: () => this.enabled, repository: this.repository, gitHandoff: this.gitHandoff });
  }

  /** The runtimes an Agent Run can run on here: those with a Run adapter that are registered. */
  runRuntimeIds(): readonly string[] {
    return this.delegation.runtimeIds();
  }

  createToolInvoker(caller: AgentRunCaller): AgentRunToolInvoker {
    const invoker = createAgentRunToolBridge({
      caller,
      activeTurns: this.activeTurns,
      definitions: this.definitionService,
      coordinator: this.coordinator,
      repository: this.repository,
      watches: this.watches,
      gitHandoff: this.gitHandoff,
      maxConcurrentRuns: this.platformPolicy.maxConcurrentRuns,
      delegation: this.delegation,
      defaultCapabilities: this.defaultCapabilities,
      workspaceCwd: this.workspaceCwd,
      threadRuns: { get: readRunFeedHeader, subscribe: subscribeRunChanges },
    });
    return {
      invoke: (name, args, meta) => {
        if (!this.enabled) return Promise.reject(new Error(AGENT_RUNS_OFF));
        if (!this.accepting) return Promise.reject(new Error('Agent Runs are shutting down'));
        if (name === 'spawn_agent') {
          return this.withSpawnAdmission(() => invoker.invoke(name, args, meta));
        }
        return invoker.invoke(name, args, meta);
      },
    };
  }

  async recoverStartup(): Promise<AgentRunRecoverySummary> {
    const summary: AgentRunRecoverySummary = {
      launched: 0,
      reclaimed: 0,
      waiting: 0,
      watchesEvaluated: 0,
      deliveriesRetried: 0,
      failures: [],
    };
    if (!this.enabled) return summary;
    this.promoteWaitRunsLeftBehind(summary);
    await this.recoverRunnableRuns(summary, true);
    const watchRecovery = await this.watches.recoverStartupWatches();
    summary.watchesEvaluated = watchRecovery.activeEvaluated;
    summary.deliveriesRetried = watchRecovery.deliveriesRetried;
    summary.failures.push(...watchRecovery.failures.map((failure) => ({ id: failure.watchId, message: failure.message })));
    // Boot does not wait for the wakes: each waits until its Parent chat can take the turn.
    this.logWatchDeliveryFailures(watchRecovery.deliveries);
    return summary;
  }

  private logWatchDeliveryFailures(deliveries: Promise<Array<{ watchId: string; message: string }>> | undefined): void {
    if (!deliveries) return;
    this.trackBackground(deliveries.then((failures) => {
      for (const failure of failures) log.warn('boot', 'Agent Run watch delivery failed; will retry', failure);
    }));
  }

  private async recoverRunnableRuns(summary: AgentRunRecoverySummary, atStartup = false): Promise<void> {
    let afterId: string | null = null;
    while (true) {
      const page = this.recoverySource.list(afterId, 100);
      if (!page.length) break;
      for (const record of page) {
        const run = record.run;
        if (run.status === AgentRunStatus.Waiting || run.status === AgentRunStatus.Recovering) {
          const recovered = await this.coordinator.recoverWaitingRun(run, atStartup);
          if (recovered !== 'skipped') summary.reclaimed += 1;
          if (recovered === 'failed') continue;
          if (run.status === AgentRunStatus.Waiting && recovered === 'skipped') {
            summary.waiting += 1;
            continue;
          }
        }
        if (run.status === AgentRunStatus.Preparing || run.status === AgentRunStatus.Running) {
          if (record.leaseExpiresAt === null || record.leaseExpiresAt > this.clock.now()) continue;
          if (!this.recoverySource.reclaimExpired(record, this.clock.now(), this.instanceId)) continue;
          summary.reclaimed += 1;
        }
        summary.launched += 1;
        this.trackBackground(this.coordinator.start(run.ownerUserId, run.id).catch((error) => {
          summary.failures.push({ id: run.id, message: error instanceof Error ? error.message : String(error) });
          return null;
        }));
      }
      afterId = page.at(-1)!.run.id;
      if (page.length < 100) break;
    }
  }

  async runMaintenance(): Promise<void> {
    if (!this.enabled || this.stopping) return;
    const watchRecovery = this.trackBackground(this.watches.recoverStartupWatches());
    const recovery: AgentRunRecoverySummary = {
      launched: 0, reclaimed: 0, waiting: 0, watchesEvaluated: 0,
      deliveriesRetried: 0, failures: [],
    };
    this.promoteWaitRunsLeftBehind(recovery);
    await this.recoverRunnableRuns(recovery);
    for (const failure of recovery.failures) {
      log.warn('boot', 'Agent Run lease recovery failed; will retry', failure);
    }
    // A chat purged after its Watch fired leaves that Watch with no Parent: nothing can deliver it.
    const orphaned = this.repository.settleOrphanedWakeWatches();
    if (orphaned > 0) log.info('boot', 'Agent Run watches without a Parent settled', { count: orphaned });
    const scopes = getDb().prepare('SELECT DISTINCT owner_user_id, workspace_id FROM agent_runs')
      .all() as Array<{ owner_user_id: string; workspace_id: string }>;
    for (const scope of scopes) {
      await this.retention.releaseFinishedCheckouts(scope.owner_user_id, scope.workspace_id, this.clock.now());
      await this.retention.cleanupExpired(scope.owner_user_id, scope.workspace_id, this.clock.now());
    }
    const swept = await watchRecovery;
    for (const failure of swept.failures) {
      log.warn('boot', 'Agent Run watch recovery failed; will retry', failure);
    }
    this.logWatchDeliveryFailures(swept.deliveries);
  }

  async start(): Promise<AgentRunRecoverySummary> {
    if (!this.enabled) return this.recoverStartup();
    if (this.started) return this.recoverStartup();
    if (this.startPromise) return this.startPromise;

    const startPromise = (async () => {
      this.accepting = true;
      const stopEvents = this.coordinator.events.subscribeAll((event) => this.scheduleWatchEvaluation(event));
      const stopTurns = this.hub.onTurnFinalized((turn) => {
        this.watches.turnFinalized({ turnId: turn.turnId, completed: turn.outcome === 'completed' });
        this.wakeWaitRunsAfter(turn);
      });
      const unsubscribe = () => { stopEvents(); stopTurns(); };
      try {
        const summary = await this.recoverStartup();
        if (!this.enabled || this.stopping) {
          unsubscribe();
          return summary;
        }
        this.watchSubscription = unsubscribe;
        this.scheduleRecurring(() => {
          const coordinator = this.coordinator as AgentRunCoordinator & { heartbeatAll?: () => number };
          coordinator.heartbeatAll?.();
        }, this.heartbeatIntervalMs);
        this.scheduleRecurring(() => { void this.runMaintenance().catch((error) => {
          log.warn('boot', 'Agent Run maintenance failed; will retry', { error: error instanceof Error ? error.message : String(error) });
        }); }, this.maintenanceIntervalMs);
        this.started = true;
        return summary;
      } catch (error) {
        unsubscribe();
        this.watchSubscription = null;
        this.started = false;
        throw error;
      }
    })();
    this.startPromise = startPromise;
    try {
      return await startPromise;
    } finally {
      if (this.startPromise === startPromise) this.startPromise = null;
    }
  }

  async shutdown(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.accepting = false;
    for (const handle of this.timerHandles) this.clock.clearTimeout(handle);
    this.timerHandles.clear();
    this.watchSubscription?.();
    this.watchSubscription = null;
    const coordinator = this.coordinator as AgentRunCoordinator & { shutdown?: () => Promise<void> };
    await coordinator.shutdown?.();
    await this.drainBackground();
    this.background.clear();
    this.started = false;
  }

  private scheduleRecurring(callback: () => void, intervalMs: number): void {
    if (intervalMs <= 0 || this.stopping) return;
    const tick = () => {
      this.timerHandles.delete(handle);
      if (this.stopping) return;
      callback();
      this.scheduleRecurring(callback, intervalMs);
    };
    const handle = this.clock.setTimeout(tick, intervalMs);
    this.timerHandles.add(handle);
  }

  private trackBackground<T>(promise: Promise<T>): Promise<T> {
    if (this.background.has(promise)) return promise;
    this.background.add(promise);
    void promise.then(
      () => this.background.delete(promise),
      (error) => {
        this.background.delete(promise);
        log.warn('boot', 'Agent Run background task failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return promise;
  }

  private async drainBackground(): Promise<void> {
    if (this.background.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      // Deliberately NOT unref'ed: when a detached Run promise never settles,
      // this timer is what guarantees shutdown() resolves within the bound.
      // An unref'ed timer lets the event loop drain first, leaving shutdown()
      // pending forever. The race clears it immediately after, so it never
      // outlives the drain window.
      timer = setTimeout(resolve, Math.max(0, this.shutdownDrainTimeoutMs));
    });
    await Promise.race([Promise.allSettled([...this.background]).then(() => undefined), timeout]);
    if (timer) clearTimeout(timer);
  }

  private scheduleWatchEvaluation(event: AgentRunEventV1): void {
    const { runId, type, payload } = event;
    if (this.stopping) return;
    for (const watch of this.enabled ? this.repository.listActiveWatchesForRun(runId) : []) {
      this.trackBackground(this.watches.evaluate(watch.ownerUserId, watch.id));
    }
    if (type === AgentRunEventType.InteractionResolved && payload && typeof payload === 'object' && !Array.isArray(payload)
      && typeof payload.interactionId === 'string') {
      // The question's wake is no longer owed; one already starting runs (its shouldStart re-checks).
      this.watches.questionAnswered(payload.interactionId);
      return;
    }
    if (type !== AgentRunEventType.InteractionRequested || !payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    if (payload.kind === 'permission') {
      // An old or external producer can still have committed a pending permission. Reconcile it
      // against its attempt and lease before returning. Never schedule a permission attention turn.
      if (typeof payload.interactionId !== 'string') return;
      const run = this.repository.getRunForCommittedEvent(event);
      if (run?.status === AgentRunStatus.Waiting && run.activeAttemptId === event.attemptId && isDelegatedSubagentRun(run)) {
        this.trackBackground(this.coordinator.start(run.ownerUserId, runId));
      }
      return;
    }
    if (this.enabled) this.trackBackground(this.watches.attendWaiting(runId));
  }

  /**
   * A chat turn that ends while Runs it delegated with the default wait are
   * still going did not wait them out, and nothing would tell the chat when
   * they end. They become wake Runs, and the chat is woken as for any: once,
   * with every result, and on a question meanwhile. A turn the user stopped
   * leaves them as they are.
   */
  private wakeWaitRunsAfter(turn: TurnFinalizedEvent): void {
    if (!this.enabled || this.stopping || turn.outcome === 'cancelled') return;
    for (const { id, ownerUserId } of this.repository.listActiveWaitRunsForParentTurn(turn.nodeId, turn.turnId)) {
      try {
        this.promoteWaitRun(ownerUserId, id);
      } catch (error) {
        // It stays wait: maintenance finds it behind its ended turn (promoteWaitRunsLeftBehind).
        log.warn('boot', 'Agent Run wait-to-wake promotion failed; will retry', { id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  /**
   * A process that died after a Parent turn committed its end and before
   * wakeWaitRunsAfter ran left that turn's wait Runs wait: nothing would wake
   * the Parent. Startup and maintenance promote them as the callback would.
   */
  private promoteWaitRunsLeftBehind(summary: AgentRunRecoverySummary): void {
    for (const { id, ownerUserId } of this.repository.listWaitRunsLeftBehindEndedTurns()) {
      try {
        this.promoteWaitRun(ownerUserId, id);
      } catch (error) {
        summary.failures.push({ id, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  /** A wait Run becomes wake and joins its Parent turn's Watch in one transaction, so neither lands alone. */
  private promoteWaitRun(ownerUserId: string, runId: string): void {
    const watch = runInTransaction(() => {
      const run = this.repository.promoteWaitToWake(ownerUserId, runId);
      return run ? this.watches.watchSpawnedRun(run) : null;
    });
    if (!watch) return;
    // It may have ended, or stopped for an answer, before it joined the Watch: no later event would say so.
    this.trackBackground(this.watches.evaluate(ownerUserId, watch.id));
    this.trackBackground(this.watches.attendWaiting(runId));
  }

  private async withSpawnAdmission<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.enabled) throw new Error(AGENT_RUNS_OFF);
    if (!this.accepting || !this.admissionOpen) throw new Error('Agent Run service is unavailable');
    return operation();
  }

  private guardedRouteService(api: AgentRunApiService): AgentRunRouteService {
    return {
      spawn: (owner, request, operationId) =>
        this.withSpawnAdmission(() => api.spawn(owner, request, operationId)),
      list: (...args) => api.list(...args),
      getDetail: (...args) => api.getDetail(...args),
      events: (...args) => api.events(...args),
      input: (...args) => api.input(...args),
      cancel: (...args) => api.cancel(...args),
      respond: (...args) => api.respond(...args),
      createWatch: (...args) => api.createWatch(...args),
      updateWatch: (...args) => api.updateWatch(...args),
    };
  }
}

export function createAgentRunAssembly(deps: AgentRunAssemblyDeps = {}): AgentRunAssembly {
  return new AgentRunAssembly(deps);
}
