import { matchesRunInteraction } from './parentPermission';
import { randomUUID } from 'node:crypto';
import {
  AgentDefinitionStatus,
  AgentRunCompletionMode,
  AgentRunEventType,
  AgentRunStatus,
  isDelegatedSubagentRun,
  type AgentRunInputRequestV1,
  type AgentRunEventV1,
  type AgentRunInteractionDtoV1,
  type AgentRunDtoV1,
  type JsonValue,
  type EffectiveAgentDefinitionV1,
  type ResultBundleV1,
  type RuntimeProfileV1,
  type StructuredRunErrorV1,
} from 'michi-shared';
import { AgentRunEventBus } from './agentRunEventBus';
import { AgentRunInteractions, permissionAnswer } from './agentRunInteractions';
import { intersectPermissionPolicies } from './effectivePermissionPolicy';
import { inheritedRunPermissions } from './inheritedPermissions';
import { deriveParentPermissionSnapshot, type ParentPermissionPort } from './parentPermissionSnapshot';
import { normalizeContextManifest } from './contextManifest';
import { normalizeResultBundle } from './resultBundle';
import { deriveRunExpiresAt } from './agentRunRetention';
import { isTerminalRunStatus } from './agentRunStateMachine';
import { planAgentRunRecovery } from './agentRunRecovery';
import { runWritesInPlace } from './executionEnvironment';
import { withDeadline } from '../runtimeLifecycle';
import { log } from '../../services/logger';
import type {
  AgentRunCoordinatorPorts,
  AgentRunExecutionOutcome,
  AgentRunHandle,
  PreparedExecutionEnvironment,
  SpawnCoordinatedRunInput,
} from './ports';
import { systemAgentRunClock } from './ports';
import type { RuntimeRunSpec } from './runtimeRunExecutor';

interface LiveAttempt {
  ownerUserId: string;
  leaseToken: string;
  attemptId: string;
  handle: AgentRunHandle;
  restartNote?: string;
  recoveryEnvelope: Parameters<typeof planAgentRunRecovery>[0]['recoveryEnvelope'];
  /** Steering sent while a permission waited for its answer. */
  heldInput?: Array<{ text: string; mode: AgentRunInputRequestV1['mode']; operationId: string }>;
  answering?: AgentRunInteractionDtoV1;
  /** Covers the interval between a native permission event and its waiting outcome as well as denial delivery. */
  delegatedPermission: { pending: boolean };
  cancelRequested?: boolean;
}

export class AgentRunCoordinator {
  readonly events = new AgentRunEventBus();
  readonly interactions: AgentRunInteractions;
  private readonly clock;
  private readonly nextId;
  private readonly leaseDurationMs;
  private readonly live = new Map<string, LiveAttempt>();
  private readonly prepared = new Map<string, PreparedExecutionEnvironment>();
  private readonly quiescing = new Set<string>();
  private readonly administrativeQuiescing = new Set<string>();
  /** Per live Run: its wall-time timer, and the limit that stopped it. */
  private readonly wallClocks = new Map<string, unknown>();
  private readonly limitStops = new Map<string, StructuredRunErrorV1>();

  constructor(private readonly ports: AgentRunCoordinatorPorts) {
    this.clock = ports.clock ?? systemAgentRunClock;
    this.nextId = ports.nextId ?? ((kind: 'lease' | 'operation') => `${kind}-${randomUUID()}`);
    this.leaseDurationMs = ports.leaseDurationMs ?? 30_000;
    this.interactions = new AgentRunInteractions(ports.repository, this.events);
  }

  async spawn(input: SpawnCoordinatedRunInput): Promise<AgentRunDtoV1> {
    if ((input.definitionId === null) === (input.ephemeralDefinition === null)) {
      throw new Error('spawn requires exactly one saved or ephemeral Agent definition');
    }
    const workspace = this.ports.workspaces.resolve(input.ownerUserId, input.workspaceId);
    const resolved = this.resolveEffectiveDefinition(input, workspace.permissionPolicy);
    const manifest = normalizeContextManifest(await this.ports.contexts.snapshot({
      ownerUserId: input.ownerUserId,
      workspaceId: input.workspaceId,
      runOperationId: input.operationId,
      manifest: input.contextManifest,
    }));
    let environment: PreparedExecutionEnvironment | null = null;
    try {
      environment = await this.ports.environments.prepare({
        // T03 currently mints the final Run id inside createRun. The stable
        // operation id owns pre-create resources until repository support for
        // caller-allocated Run ids is added.
        runId: input.operationId,
        workspaceId: input.workspaceId,
        workspaceCwd: workspace.cwd,
        request: input.environment,
        permissionPolicy: resolved.effective.permissionPolicy,
      });
      const expiresAt = deriveRunExpiresAt({
        now: this.clock.now(), invocationMode: input.invocationMode,
        requestedTtlMs: input.runTtlMs, definitionDefaultTtlMs: resolved.defaultRunTtlMs,
        platformMaxTtlMs: this.ports.maxRunTtlMs,
      });
      const run = this.ports.repository.createRun({
        operationId: input.operationId, ownerUserId: input.ownerUserId,
        workspaceId: input.workspaceId, definitionId: resolved.definitionId,
        definitionRevision: resolved.definitionRevision, effectiveDefinition: resolved.effective,
        invocationMode: input.invocationMode, completionMode: input.completionMode,
        parentRunId: input.parentRunId, parentAttemptId: input.parentAttemptId, parentNodeId: input.parentNodeId,
        parentTurnId: input.parentTurnId, parentMessageId: input.parentMessageId,
        parentToolCallId: input.parentToolCallId, task: input.task,
        contextManifest: manifest, expectedResult: input.expectedResult,
        executionEnvironment: environment.snapshot, expiresAt, delegation: input.delegation ?? null,
        ...(input.workflow ? { workflow: input.workflow } : {}),
        ...(input.title ? { title: input.title } : {}),
        initialEvent: {
          type: AgentRunEventType.RunStatusChanged,
          payload: { version: 1, from: null, to: AgentRunStatus.Queued },
        },
        spawnRequest: input,
      });
      const persisted = run.executionEnvironment;
      if ((runWritesInPlace(environment.snapshot) && (this.prepared.has(run.id) || run.status !== AgentRunStatus.Queued))
        || persisted.cwd !== environment.snapshot.cwd || persisted.createdAt !== environment.snapshot.createdAt) {
        // A repeated spawn got the Run its first request created, which keeps
        // the environment and context snapshot prepared back then.
        await environment.cleanup(input.operationId).catch(() => undefined);
        return run;
      }
      if (run.status === AgentRunStatus.Queued) {
        environment.bindRunId?.(run.id);
        this.prepared.set(run.id, environment);
      }
      return run;
    } catch (error) {
      if (environment) await environment.cleanup(input.operationId).catch(() => undefined);
      await this.ports.contexts.cleanup(input.operationId).catch(() => undefined);
      throw error;
    }
  }

  private resolveEffectiveDefinition(input: SpawnCoordinatedRunInput,
    workspacePolicy: EffectiveAgentDefinitionV1['permissionPolicy']): {
      effective: EffectiveAgentDefinitionV1; definitionId: string | null;
      definitionRevision: number | null; defaultRunTtlMs: number | null;
    } {
    const parentSnapshot = deriveParentPermissionSnapshot({
      invocationMode: input.invocationMode,
      ownerUserId: input.ownerUserId,
      workspaceId: input.workspaceId,
      parentRunId: input.parentRunId,
      parentAttemptId: input.parentAttemptId,
      parentNodeId: input.parentNodeId,
      workspacePolicy,
    }, this.ports.parentPermissions ?? fallbackParentPermissionPort(this.ports.repository));
    if (input.definitionId) {
      const definition = this.ports.definitions.get(input.ownerUserId, input.definitionId);
      if (!definition || definition.status !== AgentDefinitionStatus.Enabled
        || (definition.workspaceId !== null && definition.workspaceId !== input.workspaceId)) {
        throw new Error('enabled Agent Definition not found');
      }
      this.ports.capabilities.assertRuntimeReady(definition.runtimeProfile.runtimeId);
      const capabilitySnapshot = this.ports.capabilities.resolve({
        ownerUserId: input.ownerUserId, workspaceId: input.workspaceId,
        definitionScope: definition.scope, toolRefs: definition.toolRefs,
        skillRefs: definition.skillRefs, mcpServerRefs: definition.mcpServerRefs,
      });
      return {
        definitionId: definition.id, definitionRevision: definition.revision,
        defaultRunTtlMs: definition.defaultRunTtlMs,
        effective: {
          version: 1, name: definition.name, description: definition.description,
          instructions: definition.instructions, runtimeProfile: definition.runtimeProfile,
          fallbackChain: definition.fallbackChain, capabilitySnapshot,
          permissionPolicy: intersectPermissionPolicies({
            platform: this.ports.platformPermissionPolicy, workspace: workspacePolicy,
            parent: parentSnapshot.policy, definition: definition.permissionPolicy,
            spawn: input.permissionRestriction,
          }),
          contextPolicy: definition.contextPolicy,
        },
      };
    }
    const ephemeral = input.ephemeralDefinition!;
    this.ports.capabilities.assertRuntimeReady(ephemeral.runtimeProfile.runtimeId);
    return {
      definitionId: null, definitionRevision: null, defaultRunTtlMs: null,
      effective: {
        ...ephemeral,
        capabilitySnapshot: { version: 1, entries: ephemeral.capabilitySnapshot.entries.map((entry) => ({ ...entry })) },
        permissionPolicy: intersectPermissionPolicies({
          platform: this.ports.platformPermissionPolicy, workspace: workspacePolicy,
          parent: parentSnapshot.policy, definition: ephemeral.permissionPolicy,
          spawn: input.permissionRestriction,
        }),
      },
    };
  }

  async start(ownerUserId: string, runId: string): Promise<AgentRunDtoV1 | null> {
    const initial = this.ports.repository.getRun(ownerUserId, runId);
    if (!initial || isTerminalRunStatus(initial.status)) return initial;
    if (initial.status === AgentRunStatus.Waiting || initial.status === AgentRunStatus.Recovering) {
      const permission = this.parentPermissionForAttempt(initial);
      const local = this.live.get(runId);
      if (permission) {
        const owned = local?.attemptId === permission.attemptId ? local : null;
        const reason = 'The delegated permission was interrupted. The tool cannot be safely replayed.';
        const closed = await this.failParentPermission(ownerUserId, runId, permission, owned?.leaseToken ?? null, reason);
        if (closed && owned) await owned.handle.cancel(reason).catch(() => undefined);
        return this.requireRun(ownerUserId, runId);
      }
      if (initial.status === AgentRunStatus.Waiting) return initial;
    }
    const recovery = initial.status === AgentRunStatus.Recovering
      ? this.ports.repository.getLatestAttemptRecovery?.(ownerUserId, runId) ?? null
      : null;
    const leaseToken = this.nextId('lease');
    const claimed = this.ports.repository.claimRun(ownerUserId, runId, this.ports.instanceId,
      leaseToken, this.clock.now() + this.leaseDurationMs, initial.latestEventSeq);
    if (!claimed) return null;
    this.events.publishCommitted(claimed);
    return this.executeClaimed(ownerUserId, runId, leaseToken,
      recovery?.profileIndex ?? 0, recovery?.recoveryEnvelope ?? null, recovery?.nativeResumeToken ?? null, recovery?.restartNote);
  }

  /** Reclaim an unanswered interaction once its owner and lease are gone. */
  async recoverWaitingRun(run: AgentRunDtoV1, atStartup = true): Promise<'skipped' | 'recovered' | 'failed'> {
    if (this.live.has(run.id)) return 'skipped';
    const permission = this.parentPermissionForAttempt(run);
    if (permission) {
      const failed = await this.failParentPermission(run.ownerUserId, run.id, permission, null,
        'The delegated permission was interrupted. The tool cannot be safely replayed.');
      return failed ? 'failed' : 'skipped';
    }
    const events = this.ports.repository.recoverWaitingRun(run, this.clock.now(), atStartup);
    if (!events.length) return 'skipped';
    if (events.at(-1)?.type === AgentRunEventType.RunStatusChanged) {
      await this.settleTerminalRun(this.requireRun(run.ownerUserId, run.id), events);
      return 'failed';
    }
    for (const event of events) this.events.publishCommitted(event);
    return 'recovered';
  }

  private async executeClaimed(ownerUserId: string, runId: string, leaseToken: string,
    profileIndex: number, recoveryEnvelope: Parameters<typeof planAgentRunRecovery>[0]['recoveryEnvelope'],
    nativeResumeToken: JsonValue | null = null, restartNote?: string): Promise<AgentRunDtoV1> {
    let run = this.requireRun(ownerUserId, runId);
    const claimedSeq = run.latestEventSeq;
    const profile = runtimeProfileAt(run, profileIndex);
    const attempt = this.ports.repository.createAttempt({
      operationId: `${runId}:attempt:${this.nextId('operation')}`,
      ownerUserId, runId, profileIndex, runtimeProfile: profile,
      recoveryEnvelope,
    });
    try {
      this.ports.capabilities.validateBindings?.(ownerUserId, run.workspaceId, run.effectiveDefinition.capabilitySnapshot);
    } catch (error) {
      return this.finalize(ownerUserId, run, attempt.id, leaseToken, 'failed', AgentRunStatus.Failed, null, {
        version: 1, code: 'capability_binding_unavailable', category: 'auth_permission',
        message: error instanceof Error ? error.message : String(error), retryable: false,
      });
    }
    const environment = this.prepared.get(runId);
    const delegatedPermission = { pending: false };
    const emit = async (runtimeEvent: Parameters<AgentRunCoordinatorPorts['executor']['start']>[1] extends (event: infer E) => any ? E : never) => {
      const current = this.requireRun(ownerUserId, runId);
      if (current.activeAttemptId !== attempt.id || isTerminalRunStatus(current.status)) return;
      const payload = runtimeEvent.payload;
      if (isDelegatedSubagentRun(current) && runtimeEvent.type === AgentRunEventType.InteractionRequested
        && payload && typeof payload === 'object' && !Array.isArray(payload) && payload.kind === 'permission') {
        delegatedPermission.pending = true;
        return;
      }
      if (runtimeEvent.nativeResumeToken !== undefined) {
        this.ports.repository.checkpointAttempt(ownerUserId, runId, attempt.id, leaseToken, runtimeEvent.nativeResumeToken ?? null);
      }
      const committed = this.ports.repository.appendEventAndProject(ownerUserId, runId, current.latestEventSeq, {
        type: runtimeEvent.type, payload: runtimeEvent.payload, attemptId: attempt.id,
      }, runtimeEvent.serviceTier ? { serviceTier: runtimeEvent.serviceTier } : undefined);
      this.events.publishCommitted(committed);
    };
    const spec: RuntimeRunSpec = {
      ...(isDelegatedSubagentRun(run) ? {
        inheritedPermissions: inheritedRunPermissions(this.ports.repository.getInheritedPermissions?.(ownerUserId, runId) ?? null),
      } : {}),
      runId, attemptId: attempt.id, workspaceId: run.workspaceId, ownerUserId,
      task: run.task, effectiveDefinition: { ...run.effectiveDefinition, runtimeProfile: profile },
      contextManifest: run.contextManifest, expectedResult: run.expectedResult,
      executionEnvironment: run.executionEnvironment, recoveryEnvelope,
      ...(restartNote && { restartNote }),
      ...(run.executionEnvironment.kind === 'git_worktree' ? {
        buildChangeSet: async () => environment ? environment.buildChangeSet()
          : this.ports.environments.buildChangeSet?.(run.executionEnvironment) ?? null,
      } : {}),
      ...(run.effectiveDefinition.permissionPolicy.maxTokens != null ? { tokensUsed: this.recordedTokens(ownerUserId, runId) } : {}),
      ...(run.workflowRunId ? { workflowRunId: run.workflowRunId } : {}),
    };
    let handle: AgentRunHandle;
    try {
      handle = nativeResumeToken === null
        ? await this.ports.executor.start(spec, emit)
        : await this.ports.executor.resume(spec, nativeResumeToken, emit);
    } catch (error) {
      const current = this.requireRun(ownerUserId, runId);
      if (current.status !== AgentRunStatus.Preparing || current.activeAttemptId !== attempt.id) return current;
      return this.finalize(ownerUserId, current, attempt.id, leaseToken, 'failed', AgentRunStatus.Failed, null,
        structuredError('runtime_start_failed', `Could not start the Run Attempt. ${error instanceof Error ? error.message : String(error)}`, false));
    }
    const live: LiveAttempt = {
      ownerUserId,
      leaseToken,
      attemptId: attempt.id,
      handle,
      recoveryEnvelope,
      delegatedPermission,
      ...(restartNote && { restartNote }),
    };
    run = this.requireRun(ownerUserId, runId);
    if (run.status !== AgentRunStatus.Preparing || run.activeAttemptId !== attempt.id) {
      // The Run ended while its runtime started (its lease had expired): stop what started.
      await handle.cancel('Run ended before its runtime started').catch(() => undefined);
      return run;
    }
    const startedAt = run.startedAt ?? this.clock.now();
    const runningEvent = this.ports.repository.appendEventAndProject(ownerUserId, runId, run.latestEventSeq, {
      type: AgentRunEventType.RunStatusChanged, attemptId: attempt.id,
      payload: { version: 1, from: run.status, to: AgentRunStatus.Running },
    }, { status: AgentRunStatus.Running, activeAttemptId: attempt.id, startedAt });
    this.live.set(runId, live);
    this.events.publishCommitted(runningEvent);
    this.armWallClock(ownerUserId, run, startedAt);
    // A cancel requested while the runtime started had no handle to stop.
    const requested = this.cancellationRequestedSince(ownerUserId, runId, claimedSeq);
    if (requested !== undefined) {
      live.cancelRequested = true;
      await handle.cancel(requested);
    }
    const outcome = await handle.completion;
    return this.settleOutcome(runId, live, outcome);
  }

  private async settleOutcome(runId: string, live: LiveAttempt, outcome: AgentRunExecutionOutcome): Promise<AgentRunDtoV1> {
    const { ownerUserId, leaseToken, attemptId, recoveryEnvelope } = live;
    let run = this.requireRun(ownerUserId, runId);
    if (this.live.get(runId) !== live || run.activeAttemptId !== attemptId || run.status !== AgentRunStatus.Running
      || this.administrativeQuiescing.has(runId)) return run;
    if (this.quiescing.has(runId)) return this.checkpointForShutdown(runId, live);
    if (outcome.status === 'waiting') {
      if (live.cancelRequested) {
        return this.cancelWaitingRun(ownerUserId, runId, live, 'Run was cancelled', this.nextId('operation'));
      }
      if (outcome.kind === 'permission' && isDelegatedSubagentRun(run)) {
        await this.denyRuntimePermission(run, live, outcome.request);
        return this.requireRun(ownerUserId, runId);
      }
      this.interactions.request(ownerUserId, runId, attemptId, outcome.kind, outcome.request,
        `${runId}:interaction:${this.nextId('operation')}`, leaseToken);
      return this.requireRun(ownerUserId, runId);
    }
    this.live.delete(runId);
    if (outcome.status === 'completed') {
      const bundle = normalizeResultBundle(outcome.resultBundle);
      if (isDelegatedSubagentRun(run)) {
        const denial = this.ports.repository.latestPermissionDenial(ownerUserId, runId, run.latestEventSeq);
        if (denial) bundle.permissionDenial = denial;
      }
      return this.finalize(ownerUserId, run, attemptId, leaseToken, 'completed', AgentRunStatus.Completed, bundle, null);
    }
    if (outcome.status === 'cancelled') {
      return this.finalize(ownerUserId, run, attemptId, leaseToken, 'cancelled', AgentRunStatus.Cancelled, null,
        this.limitStops.get(runId) ?? outcome.error ?? structuredError('cancelled', 'Run was cancelled', false));
    }
    const attempts = this.ports.repository.listAttempts(ownerUserId, runId);
    const plan = planAgentRunRecovery({ run, attempts, error: outcome.error, recoveryEnvelope: outcome.recoveryEnvelope ?? recoveryEnvelope });
    if (plan.action === 'fail' || (plan.action === 'wait' && live.restartNote) || this.parentPermissionForAttempt(run)) {
      return this.finalize(ownerUserId, run, attemptId, leaseToken, 'failed', AgentRunStatus.Failed, null, outcome.error);
    }
    const recoveryEvent = this.ports.repository.finishAttemptForRecovery(ownerUserId, runId, attemptId,
      leaseToken, outcome.error, run.latestEventSeq, plan.recoveryEnvelope);
    this.events.publishCommitted(recoveryEvent);
    if (plan.action === 'wait') {
      this.interactions.request(ownerUserId, runId, attemptId, 'user_input', {
        version: 1, reason: 'unsafe_recovery', message: outcome.error.message,
      }, `${runId}:unsafe-recovery:${this.nextId('operation')}`, null);
      return this.requireRun(ownerUserId, runId);
    }
    run = this.requireRun(ownerUserId, runId);
    const nextLease = this.nextId('lease');
    const claim = this.ports.repository.claimRun(ownerUserId, runId, this.ports.instanceId,
      nextLease, this.clock.now() + this.leaseDurationMs, run.latestEventSeq);
    if (!claim) return this.requireRun(ownerUserId, runId);
    this.events.publishCommitted(claim);
    return this.executeClaimed(ownerUserId, runId, nextLease, plan.profileIndex, plan.recoveryEnvelope, null, live.restartNote);
  }

  private async finalize(ownerUserId: string, run: AgentRunDtoV1, attemptId: string, leaseToken: string,
    attemptStatus: 'completed' | 'failed' | 'cancelled', runStatus: AgentRunStatus.Completed | AgentRunStatus.Failed | AgentRunStatus.Cancelled,
    bundle: ResultBundleV1 | null, error: StructuredRunErrorV1 | null): Promise<AgentRunDtoV1> {
    const seq = run.latestEventSeq;
    const finalized = this.ports.repository.finalizeAttempt(ownerUserId, run.id, attemptId, leaseToken,
      attemptStatus, runStatus, bundle, error, seq, {
        type: AgentRunEventType.RunStatusChanged,
        payload: { version: 1, from: run.status, to: runStatus },
      });
    await this.settleTerminalRun(finalized, this.ports.repository.listEvents(ownerUserId, run.id, seq, 1));
    return finalized;
  }

  private async releasePrepared(runId: string): Promise<void> {
    const environment = this.prepared.get(runId);
    this.prepared.delete(runId);
    if (environment && runWritesInPlace(environment.snapshot)) {
      await environment.cleanup(environment.ownerRunId);
    } else if (!environment) {
      this.ports.environments.releaseInPlace?.(runId);
    }
  }

  private async settleTerminalRun(run: AgentRunDtoV1, events: AgentRunEventV1[], notify = true): Promise<void> {
    await this.releasePrepared(run.id);
    this.releaseLimits(run.id);
    // Queue settlement before a Watch or parent read triggered by this event can publish a handoff.
    const settlement = run.executionEnvironment.kind === 'git_worktree' ? this.ports.settleWorktree?.(run) : undefined;
    for (const event of events) this.events.publishCommitted(event);
    await settlement;
    if (notify && run.completionMode === AgentRunCompletionMode.Notify) void this.ports.notifier.notify(run.ownerUserId, run);
  }

  check(ownerUserId: string, runId: string): AgentRunDtoV1 | null {
    return this.ports.repository.getRun(ownerUserId, runId);
  }

  /** Waits for the Run's next event, or with untilTerminal until it ends or waits for an answer. */
  async wait(ownerUserId: string, runId: string, timeoutMs: number, untilTerminal = false): Promise<{
    run: AgentRunDtoV1 | null; resultBundle: ResultBundleV1 | null; stillRunning: boolean;
  }> {
    const settled = (current: AgentRunDtoV1 | null) => !current || isTerminalRunStatus(current.status)
      || (untilTerminal && current.status === AgentRunStatus.Waiting);
    let run = this.ports.repository.getRun(ownerUserId, runId);
    const deadline = this.clock.now() + timeoutMs;
    while (!settled(run)) {
      const event = await this.events.waitForEvent(runId, run!.latestEventSeq, Math.max(0, deadline - this.clock.now()), this.clock);
      run = this.ports.repository.getRun(ownerUserId, runId);
      if (!event || !untilTerminal) break;
    }
    return { run, resultBundle: run?.resultBundle ?? null, stillRunning: !!run && !isTerminalRunStatus(run.status) };
  }

  /** Callers sending steering cannot answer a permission through free text. */
  async input(ownerUserId: string, runId: string, request: AgentRunInputRequestV1, operationId: string, answersPermission = true): Promise<boolean> {
    const run = this.ports.repository.getRun(ownerUserId, runId);
    if (!run) return false;
    const live = this.live.get(runId);
    if (isTerminalRunStatus(run.status) || live?.cancelRequested) return false;
    if (!live || live.ownerUserId !== ownerUserId) throw new Error('live Run not found');
    if (request.expectedAttemptId && request.expectedAttemptId !== live.attemptId) throw new Error('expected Attempt does not match the active Attempt');
    if (live.attemptId !== run.activeAttemptId || (run.status !== AgentRunStatus.Running && run.status !== AgentRunStatus.Waiting)) return false;
    if (live.delegatedPermission.pending) {
      if (permissionAnswer(request.text)) return false;
      this.holdSteering(run, live, request, operationId);
      return true;
    }
    const pending = live.answering ?? this.ports.repository.listInteractions?.(ownerUserId, runId)
      .filter((interaction) => interaction.status === 'pending' && interaction.attemptId === live.attemptId
        && run.status === AgentRunStatus.Waiting && matchesRunInteraction(run.waitingReason, interaction.kind)).at(-1);
    if (pending) return this.inputWhileWaiting(run, live, pending, request, operationId, answersPermission);
    if (run.status === AgentRunStatus.Waiting) return false;
    let current = this.requireRun(ownerUserId, runId);
    const queued = this.ports.repository.appendEventAndProject(ownerUserId, runId, current.latestEventSeq, {
      type: AgentRunEventType.SteeringQueued, attemptId: live.attemptId,
      payload: { version: 1, operationId, mode: request.mode, text: request.text },
    });
    this.events.publishCommitted(queued);
    await live.handle.input(request.text, request.mode);
    current = this.requireRun(ownerUserId, runId);
    const applied = this.ports.repository.appendEventAndProject(ownerUserId, runId, current.latestEventSeq, {
      type: AgentRunEventType.SteeringApplied, attemptId: live.attemptId,
      payload: { version: 1, operationId, mode: request.mode },
    });
    this.events.publishCommitted(applied);
    return true;
  }

  /** Input while the Run waits for an answer. It answers the question, except
   * that only an explicit answer (permissionAnswer) answers a permission: other
   * text is steering, held until the permission is answered. */
  private async inputWhileWaiting(run: AgentRunDtoV1, live: LiveAttempt,
    pending: AgentRunInteractionDtoV1, request: AgentRunInputRequestV1, operationId: string, answersPermission: boolean): Promise<boolean> {
    const decision = pending.kind === 'permission' ? permissionAnswer(request.text) : null;
    if (pending.kind === 'permission' && isDelegatedSubagentRun(run)) return false;
    if (pending.kind !== 'permission' || (answersPermission && decision)) {
      return !!await this.answerInteraction(run, live, pending, { version: 1, text: request.text }, `${operationId}:interaction`);
    }
    this.holdSteering(run, live, request, operationId, pending.id);
    return true;
  }

  private holdSteering(run: AgentRunDtoV1, live: LiveAttempt, request: AgentRunInputRequestV1,
    operationId: string, interactionId?: string): void {
    (live.heldInput ??= []).push({ text: request.text, mode: request.mode, operationId });
    this.events.publishCommitted(this.ports.repository.appendEventAndProject(run.ownerUserId, run.id, run.latestEventSeq, {
      type: AgentRunEventType.SteeringQueued, attemptId: live.attemptId,
      payload: { version: 1, operationId, mode: request.mode, text: request.text,
        ...(interactionId ? { heldForInteractionId: interactionId } : {}) },
    }));
  }

  async respondInteraction(ownerUserId: string, runId: string, interactionId: string,
    response: JsonValue, operationId: string) {
    const interaction = this.ports.repository.getInteraction(ownerUserId, interactionId);
    if (!interaction || interaction.runId !== runId || interaction.status !== 'pending') return null;
    const run = this.ports.repository.getRun(ownerUserId, runId);
    if (!run || run.status !== AgentRunStatus.Waiting || !matchesRunInteraction(run.waitingReason, interaction.kind)
      || run.activeAttemptId !== interaction.attemptId) return null;
    if (interaction.kind === 'permission' && isDelegatedSubagentRun(run)) return null;
    const live = this.live.get(runId);
    if (!live || live.ownerUserId !== ownerUserId) throw new Error('live Run not found; interaction remains waiting');
    if (live.attemptId !== interaction.attemptId || live.cancelRequested) return null;
    if (interaction.kind === 'permission' && permissionAnswer(interactionResponseText(response)) === null) {
      throw new Error('a permission answer must be allow, approve, allow_once, yes, allow_always, deny, reject or no');
    }
    return this.answerInteraction(run, live, interaction, response, operationId);
  }

  /** An adapter can surface a native permission outside the broker. Deny on the issuing handle,
   * retaining a durable delivery marker across a crash. No permission wait is published. */
  private async denyRuntimePermission(run: AgentRunDtoV1, live: LiveAttempt, request: JsonValue): Promise<void> {
    const { ownerUserId, id: runId } = run;
    const { attemptId, leaseToken, handle } = live;
    live.delegatedPermission.pending = true;
    const reason = 'The runtime requested approval outside the delegated permission broker.';
    const recorded = this.ports.repository.recordDelegatedPermissionDenial(ownerUserId, runId, attemptId, leaseToken,
      request, reason, `${runId}:denial:${this.nextId('operation')}`);
    if (!recorded) {
      await handle.cancel('Delegated permission no longer belongs to this attempt').catch(() => undefined);
      return;
    }
    this.events.publishCommitted(recorded.event);
    try {
      if (!this.canContinue(runId, live)) return;
      await handle.input('deny', 'queued');
      if (!this.canContinue(runId, live)) return;
      if (!handle.continueAfterInput) throw new Error('Runtime cannot continue after denial');
      if (!this.ports.repository.markParentPermissionDelivered(ownerUserId, runId, recorded.interaction.id, attemptId, leaseToken)) {
        throw new Error('Attempt lost its lease or was cancelled during permission denial');
      }
      while (live.heldInput?.length && this.canContinue(runId, live)) await this.applyHeldInput(ownerUserId, runId, live);
      if (!this.canContinue(runId, live)) return;
      live.delegatedPermission.pending = false;
      this.continueLiveAttempt(runId, live, true);
    } catch (error) {
      const message = `The runtime could not consume the permission denial: ${error instanceof Error ? error.message : error}`;
      await this.failParentPermission(ownerUserId, runId, recorded.interaction, leaseToken, message);
      await handle.cancel(message).catch(() => undefined);
    }
  }

  private async answerInteraction(run: AgentRunDtoV1, live: LiveAttempt, interaction: AgentRunInteractionDtoV1,
    response: JsonValue, operationId: string): Promise<AgentRunInteractionDtoV1 | null> {
    if (live.answering || live.cancelRequested || this.administrativeQuiescing.has(run.id)) return null;
    const { ownerUserId, id: runId } = run;
    live.answering = interaction;
    try {
      await live.handle.input(interactionResponseText(response), 'queued');
      if (!this.canContinue(runId, live)) return null;
      const resolved = this.interactions.resolve(ownerUserId, runId, interaction.id, live.attemptId,
        live.leaseToken, response, operationId);
      if (!resolved) return null;
      while (live.heldInput?.length && this.canContinue(runId, live)) await this.applyHeldInput(ownerUserId, runId, live);
      if (!this.canContinue(runId, live)) return null;
      this.continueLiveAttempt(runId, live, false);
      return resolved;
    } finally {
      live.answering = undefined;
    }
  }

  private canContinue(runId: string, live: LiveAttempt): boolean {
    if (this.live.get(runId) !== live || live.cancelRequested || this.administrativeQuiescing.has(runId)) return false;
    const run = this.ports.repository.getRun(live.ownerUserId, runId);
    return !!run && run.activeAttemptId === live.attemptId && (run.status === AgentRunStatus.Waiting || run.status === AgentRunStatus.Running);
  }

  private parentPermissionForAttempt(run: AgentRunDtoV1): AgentRunInteractionDtoV1 | undefined {
    if (!isDelegatedSubagentRun(run) || !run.activeAttemptId) return undefined;
    if (run.status === AgentRunStatus.Waiting && !matchesRunInteraction(run.waitingReason, 'permission')) return undefined;
    return this.ports.repository.getInterruptedParentPermission(run.ownerUserId, run.id, run.activeAttemptId) ?? undefined;
  }

  private async failParentPermission(ownerUserId: string, runId: string, permission: AgentRunInteractionDtoV1,
    leaseToken: string | null, reason: string): Promise<boolean> {
    const events = this.ports.repository.failInterruptedParentPermission(ownerUserId, runId, permission, leaseToken, reason);
    if (!events.length) return false;
    this.live.delete(runId);
    await this.settleTerminalRun(this.requireRun(ownerUserId, runId), events);
    return true;
  }

  /** Delivers the steering held while a permission waited, before the Attempt continues. */
  private async applyHeldInput(ownerUserId: string, runId: string, live: LiveAttempt): Promise<void> {
    const held = live.heldInput ?? [];
    live.heldInput = undefined;
    for (const input of held) {
      if (!this.canContinue(runId, live)) return;
      try {
        await live.handle.input(input.text, input.mode);
      } catch (error) {
        log.warn('chat', 'Agent Run steering held for a permission was not delivered', {
          runId, error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      const current = this.requireRun(ownerUserId, runId);
      this.events.publishCommitted(this.ports.repository.appendEventAndProject(ownerUserId, runId, current.latestEventSeq, {
        type: AgentRunEventType.SteeringApplied, attemptId: live.attemptId,
        payload: { version: 1, operationId: input.operationId, mode: input.mode },
      }));
    }
  }

  heartbeatAll(): number {
    let renewed = 0;
    for (const [runId, live] of this.live) {
      if (this.ports.repository.heartbeat(live.ownerUserId, runId, live.leaseToken,
        this.clock.now() + this.leaseDurationMs)) renewed += 1;
    }
    return renewed;
  }

  async shutdown(): Promise<void> {
    const attempts = [...this.live.entries()];
    await Promise.allSettled(attempts.map(async ([runId, live]) => {
      this.quiescing.add(runId);
      void Promise.resolve().then(() => live.handle.cancel('backend_shutdown')).catch(() => undefined);
      await this.checkpointForShutdown(runId, live);
    }));
  }

  private async checkpointForShutdown(runId: string, live: LiveAttempt): Promise<AgentRunDtoV1> {
    try {
      const current = this.ports.repository.getRun(live.ownerUserId, runId);
      if (!current || isTerminalRunStatus(current.status) || current.status === AgentRunStatus.Recovering) {
        return current ?? this.requireRun(live.ownerUserId, runId);
      }
      const permission = this.parentPermissionForAttempt(current);
      if (permission) {
        await this.failParentPermission(live.ownerUserId, runId, permission, live.leaseToken,
          'The backend shut down during permission delivery. The tool cannot be safely replayed.');
        return this.requireRun(live.ownerUserId, runId);
      }
      const event = this.ports.repository.finishAttemptForRecovery(
        live.ownerUserId, runId, live.attemptId, live.leaseToken, {
          version: 1,
          code: 'backend_shutdown',
          category: 'transient',
          message: 'Backend shut down after checkpointing the active Attempt',
          retryable: true,
        }, current.latestEventSeq,
      );
      this.events.publishCommitted(event);
    } catch {
      this.ports.repository.releaseLease(live.ownerUserId, runId, live.leaseToken);
    } finally {
      this.live.delete(runId);
      this.quiescing.delete(runId);
      this.releaseLimits(runId);
    }
    return this.requireRun(live.ownerUserId, runId);
  }

  private continueLiveAttempt(runId: string, live: LiveAttempt, afterDenial: boolean): void {
    if (!live.handle.continueAfterInput) return;
    const resume = async () => live.handle.continueAfterInput!();
    void resume().then((outcome) => this.settleOutcome(runId, live, outcome), async (error) => {
      if (!afterDenial || !this.canContinue(runId, live)) return;
      const reason = `The runtime could not continue after the permission denial: ${error instanceof Error ? error.message : error}`;
      await this.settleOutcome(runId, live, {
        status: 'failed', error: structuredError('parent_permission_interrupted', reason, false), recoveryEnvelope: null,
      });
      await live.handle.cancel(reason);
    }).catch(() => undefined);
  }

  async cancel(ownerUserId: string, runId: string, reason: string | null,
    expectedAttemptId: string | null = null, operationId = this.nextId('operation')): Promise<boolean> {
    const run = this.ports.repository.getRun(ownerUserId, runId);
    if (!run) return false;
    if (isTerminalRunStatus(run.status)) return true;
    const live = this.live.get(runId);
    const activeAttemptId = live?.attemptId ?? run.activeAttemptId;
    if (expectedAttemptId && expectedAttemptId !== activeAttemptId) throw new Error('expected Attempt does not match the active Attempt');
    const duplicate = this.ports.repository.listEvents(ownerUserId, runId, -1, 1_000)
      .some((event) => event.type === AgentRunEventType.CancellationRequested
        && typeof event.payload === 'object' && event.payload !== null && !Array.isArray(event.payload)
        && event.payload.operationId === operationId);
    if (duplicate) return true;
    const requested = this.ports.repository.appendEventAndProject(ownerUserId, runId, run.latestEventSeq, {
      type: AgentRunEventType.CancellationRequested, attemptId: activeAttemptId,
      payload: { version: 1, operationId, reason },
    });
    const answering = !!live?.answering || !!live?.delegatedPermission.pending;
    if (live) live.cancelRequested = true;
    this.events.publishCommitted(requested);
    if (live && live.ownerUserId === ownerUserId) {
      await live.handle.cancel(reason);
      // A Run waiting for an answer has no completion left to report the
      // cancel: its handle already settled as waiting. It ends here.
      if (this.live.get(runId) === live && (answering || this.requireRun(ownerUserId, runId).status === AgentRunStatus.Waiting)) {
        await this.cancelWaitingRun(ownerUserId, runId, live, reason, operationId);
      }
      return true;
    }
    // No handle here owns the Run: a queued Run, one waiting after a restart
    // or for an unsafe recovery, one between Attempts, or one whose owner's
    // lease expired ends now. One a live owner holds keeps the request, which
    // executeClaimed honors once its runtime has started.
    const cancelled = this.ports.repository.cancelRunWithoutHandle(ownerUserId, runId, reason);
    if (cancelled) {
      await this.settleTerminalRun(this.requireRun(ownerUserId, runId), [cancelled], false);
    }
    return true;
  }

  /** The reason of the first cancel requested after `afterSeq`; undefined when none was. */
  private cancellationRequestedSince(ownerUserId: string, runId: string, afterSeq: number): string | null | undefined {
    const event = this.ports.repository.listEvents(ownerUserId, runId, afterSeq, 1_000)
      .find((candidate) => candidate.type === AgentRunEventType.CancellationRequested);
    if (!event) return undefined;
    const payload = event.payload;
    return payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.reason === 'string'
      ? payload.reason : null;
  }

  /** Ends a live Run that waits for an answer: its open questions, its Attempt and the Run. */
  private async cancelWaitingRun(ownerUserId: string, runId: string, live: LiveAttempt,
    reason: string | null, operationId: string): Promise<AgentRunDtoV1> {
    const run = this.requireRun(ownerUserId, runId);
    if (run.activeAttemptId !== live.attemptId || (run.status !== AgentRunStatus.Running && run.status !== AgentRunStatus.Waiting)) return run;
    this.live.delete(runId);
    for (const interaction of this.ports.repository.listInteractions?.(ownerUserId, runId) ?? []) {
      if (interaction.status !== 'pending' || interaction.attemptId !== live.attemptId) continue;
      this.ports.repository.resolveInteraction(ownerUserId, interaction.id, 'cancelled',
        { version: 1, reason }, `${operationId}:interaction:${interaction.id}`);
    }
    return this.finalize(ownerUserId, this.requireRun(ownerUserId, runId), live.attemptId, live.leaseToken,
      'cancelled', AgentRunStatus.Cancelled, null, this.limitStops.get(runId) ?? structuredError('cancelled', 'Run was cancelled', false));
  }

  /** The tokens of the Usage events the Run recorded: what its earlier Attempts, before a restart too, used. */
  private recordedTokens(ownerUserId: string, runId: string): number {
    let total = 0;
    for (let afterSeq = -1; ;) {
      const page = this.ports.repository.listEvents(ownerUserId, runId, afterSeq, 1_000);
      for (const event of page) if (event.type === AgentRunEventType.Usage) total += usageTokens(event.payload);
      if (page.length < 1_000) return total;
      afterSeq = page[page.length - 1].seq;
    }
  }

  /** Stops the Run once it has run for its policy's maxWallTimeMs since it first started. */
  private armWallClock(ownerUserId: string, run: AgentRunDtoV1, startedAt: number): void {
    this.clearWallClock(run.id);
    const limitMs = run.effectiveDefinition.permissionPolicy.maxWallTimeMs;
    const handle = this.clock.setTimeout(() => {
      this.wallClocks.delete(run.id);
      this.stopForLimit(ownerUserId, run.id, 'wall_time_exceeded', `Wall time limit reached: ${durationLabel(limitMs)}`);
    }, Math.max(0, startedAt + limitMs - this.clock.now()));
    // The timer alone must not keep the process alive.
    (handle as { unref?: () => void } | null)?.unref?.();
    this.wallClocks.set(run.id, handle);
  }

  private clearWallClock(runId: string): void {
    const handle = this.wallClocks.get(runId);
    if (handle !== undefined) this.clock.clearTimeout(handle);
    this.wallClocks.delete(runId);
  }

  /** Cancels the Run with the limit as its reason, and its Attempt ends with that error. */
  private stopForLimit(ownerUserId: string, runId: string, code: string, message: string): void {
    this.limitStops.set(runId, { version: 1, code, category: 'terminal', message, retryable: false });
    void this.cancel(ownerUserId, runId, message).catch(() => undefined);
  }

  private releaseLimits(runId: string): void {
    this.clearWallClock(runId);
    this.limitStops.delete(runId);
  }

  /** Quiesce one Run for destructive owner administration.
   *
   * Local live handles are cancelled before their lease-backed Attempt is
   * terminalized. A Run owned by another live instance is deliberately left
   * untouched: the repository rejects administrative cancellation until that
   * durable lease expires, so the caller can abort the user deletion safely.
   */
  async quiesceForAdministrativeDeletion(ownerUserId: string, runId: string): Promise<void> {
    const run = this.ports.repository.getRun(ownerUserId, runId);
    if (!run) return;
    const live = this.live.get(runId);
    if (live && live.ownerUserId === ownerUserId) {
      this.administrativeQuiescing.add(runId);
      try {
        await withDeadline(
          live.handle.cancel('administrative owner deletion'),
          5_000,
          'Run runtime did not acknowledge administrative cancellation',
        );
        const event = this.ports.repository.administrativelyCancelRun(
          ownerUserId,
          runId,
          live.leaseToken,
          'Run cancelled because its owner is being deleted',
        );
        this.live.delete(runId);
        this.quiescing.delete(runId);
        await this.releasePrepared(runId);
        this.releaseLimits(runId);
        if (event) this.events.publishCommitted(event);
        return;
      } finally {
        this.administrativeQuiescing.delete(runId);
      }
    }
    const event = this.ports.repository.administrativelyCancelRun(
      ownerUserId,
      runId,
      null,
      'Run cancelled because its owner is being deleted',
    );
    await this.releasePrepared(runId);
    this.releaseLimits(runId);
    if (event) this.events.publishCommitted(event);
  }

  heartbeat(ownerUserId: string, runId: string): boolean {
    const live = this.live.get(runId);
    return !!live && live.ownerUserId === ownerUserId
      && this.ports.repository.heartbeat(ownerUserId, runId, live.leaseToken, this.clock.now() + this.leaseDurationMs);
  }

  private requireRun(ownerUserId: string, runId: string): AgentRunDtoV1 {
    const run = this.ports.repository.getRun(ownerUserId, runId);
    if (!run) throw new Error('run not found');
    return run;
  }
}

function runtimeProfileAt(run: AgentRunDtoV1, profileIndex: number): RuntimeProfileV1 {
  if (profileIndex === 0) return run.effectiveDefinition.runtimeProfile;
  const profile = run.effectiveDefinition.fallbackChain[profileIndex - 1];
  if (!profile) throw new Error(`fallback profile ${profileIndex} is unavailable`);
  return profile;
}

function structuredError(code: string, message: string, retryable: boolean): StructuredRunErrorV1 {
  return { version: 1, code, category: 'terminal', message, retryable };
}

/** A Usage event's tokens: input plus output. */
function usageTokens(payload: JsonValue): number {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 0;
  const count = (value: JsonValue | undefined) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  return count(payload.inputTokens) + count(payload.outputTokens);
}

function durationLabel(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1_000)} s`;
}

function interactionResponseText(response: JsonValue): string {
  if (typeof response === 'string') return response;
  if (response && typeof response === 'object' && !Array.isArray(response)) {
    if (typeof response.text === 'string') return response.text;
    // The Run pane's Allow and Deny.
    if (typeof response.decision === 'string') return response.decision;
  }
  return JSON.stringify(response);
}

/**
 * Backward-compatible fallback: derives a minimal ParentPermissionPort from
 * the repository. Used when the explicit `parentPermissions` port is not
 * injected into the coordinator. This keeps existing spawn APIs working
 * without requiring callers to provide the new port immediately.
 */
function fallbackParentPermissionPort(repository: AgentRunCoordinatorPorts['repository']): ParentPermissionPort {
  return {
    getRunEffectivePolicy(ownerUserId: string, parentRunId: string) {
      const run = repository.getRun(ownerUserId, parentRunId);
      return run?.effectiveDefinition.permissionPolicy ?? null;
    },
  };
}
