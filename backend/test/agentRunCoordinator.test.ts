import type { PrepareExecutionEnvironmentInput } from '../src/agents/runs/executionEnvironment';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentPolicyCategory, AgentPolicyDecision, AgentRunCompletionMode, AgentRunEventType, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type AgentRunEventV1, type AgentRunInteractionDtoV1, type EffectiveAgentDefinitionV1, type ResultBundleV1 } from 'michi-shared';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { AgentRunCoordinator } from '../src/agents/runs/agentRunCoordinator';
import { DefaultExecutionEnvironmentProvider } from '../src/agents/runs/executionEnvironment';
import { GitWorktreeEnvironment } from '../src/agents/runs/gitWorktreeEnvironment';
import { PiRunAdapter } from '../src/agents/runs/piRunAdapter';
import { RuntimeRunExecutor } from '../src/agents/runs/runtimeRunExecutor';
import type { RunWorkerToolProfile } from '../src/agents/runs/runWorkerTools';
import type { AgentRuntime } from '../src/agents/types';

const hash = 'a'.repeat(64);
const permission = { version: 1 as const, preset: 'custom' as const,
  categories: Object.fromEntries(Object.values(AgentPolicyCategory).map((key) => [key, AgentPolicyDecision.Allow])),
  maxDelegationDepth: 3, maxConcurrentRuns: 3, maxWallTimeMs: 60_000, maxAttempts: 3,
  maxTokens: null, maxSpendMicros: null };
const contextPolicy = { version: 1 as const, includeWorkspaceInstructions: false, allowMessageContext: true,
  allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 };
const profile = { version: 1 as const, runtimeId: 'fake', modelId: 'model', options: {} };
const capabilityEntry = { id: 'read', kind: 'tool' as const, revision: 'v1', schemaHash: hash,
  contentHash: hash, configHash: hash, publicConfig: {}, credentialBindingIds: [] };

function effective(): EffectiveAgentDefinitionV1 {
  return { version: 1, name: 'Worker', description: 'Does bounded work', instructions: 'Do the task',
    runtimeProfile: profile, fallbackChain: [], capabilitySnapshot: { version: 1, entries: [{ ...capabilityEntry }] },
    permissionPolicy: permission, contextPolicy };
}

function result(): ResultBundleV1 {
  return { version: 1, status: 'completed', source: 'submitted',
    handoff: { conclusion: 'Done', artifactsOrChanges: '', unresolvedIssues: '' },
    artifacts: [], resourceMutations: [], externalActions: [] };
}

class MemoryRepo {
  runs = new Map<string, AgentRunDtoV1>(); events = new Map<string, AgentRunEventV1[]>();
  attempts = new Map<string, Array<any>>(); interactions = new Map<string, AgentRunInteractionDtoV1>();
  claims = 0; nextAttempt = 1; nextInteraction = 1;
  createRun(input: any) {
    const id = `run-${this.runs.size + 1}`; const now = 1_000;
    const run = { version: 1, id, ownerUserId: input.ownerUserId, workspaceId: input.workspaceId,
      definitionId: input.definitionId, definitionRevision: input.definitionRevision,
      effectiveDefinition: input.effectiveDefinition, invocationMode: input.invocationMode,
      completionMode: input.completionMode, parentRunId: input.parentRunId, parentAttemptId: input.parentAttemptId, parentNodeId: input.parentNodeId,
      parentTurnId: input.parentTurnId, parentMessageId: input.parentMessageId, parentToolCallId: input.parentToolCallId,
      task: input.task, contextManifest: input.contextManifest, expectedResult: input.expectedResult,
      executionEnvironment: input.executionEnvironment, status: AgentRunStatus.Queued, waitingReason: null,
      activeAttemptId: null, resultBundle: null, latestEventSeq: 0, createdAt: now, startedAt: null,
      completedAt: null, archivedAt: null, expiresAt: input.expiresAt,
      ...(input.workflow ? { workflowRunId: input.workflow.runId } : {}) } as AgentRunDtoV1;
    this.runs.set(id, run); this.events.set(id, [{ version: 1, runId: id, seq: 0, attemptId: null,
      type: input.initialEvent.type, payload: input.initialEvent.payload, createdAt: now }]); return run;
  }
  getRun(owner: string, id: string) { const run = this.runs.get(id); return run?.ownerUserId === owner ? run : null; }
  listRuns() { return [...this.runs.values()]; }
  listAttempts(_owner: string, id: string) { return this.attempts.get(id) ?? []; }
  getLatestAttemptRecovery(_owner: string, id: string) {
    const attempt = this.attempts.get(id)?.at(-1);
    return attempt ? {
      attemptId: attempt.id,
      profileIndex: attempt.profileIndex,
      recoveryEnvelope: attempt.recoveryEnvelope ?? null,
      nativeResumeToken: attempt.nativeResumeToken ?? null,
    } : null;
  }
  listEvents(_owner: string, id: string, after = -1, limit = 500) { return (this.events.get(id) ?? []).filter((event) => event.seq > after).slice(0, limit); }
  claimRun(owner: string, id: string, _leaseOwner: string, leaseToken: string, expires: number, expected: number) {
    const run = this.getRun(owner, id); if (!run || run.latestEventSeq !== expected
      || ![AgentRunStatus.Queued, AgentRunStatus.Recovering].includes(run.status)) return null;
    this.claims += 1; (run as any).leaseToken = leaseToken; (run as any).leaseExpiresAt = expires;
    return this.append(owner, run, AgentRunEventType.RunStatusChanged,
      { version: 1, from: run.status, to: AgentRunStatus.Preparing }, { status: AgentRunStatus.Preparing });
  }
  heartbeat(owner: string, id: string, lease: string) { return (this.getRun(owner, id) as any)?.leaseToken === lease; }
  createAttempt(input: any) { const attempt = { id: `attempt-${this.nextAttempt++}`, attemptIndex: this.nextAttempt - 2,
    profileIndex: input.profileIndex, status: 'preparing', recoveryEnvelope: input.recoveryEnvelope ?? null }; const list = this.attempts.get(input.runId) ?? [];
    list.push(attempt); this.attempts.set(input.runId, list);
    this.runs.get(input.runId)!.activeAttemptId = attempt.id; return attempt; }
  checkpoints: Array<{ attemptId: string; token: unknown }> = [];
  checkpointAttempt(_owner: string, _id: string, attemptId: string, _lease: string, token: unknown) { this.checkpoints.push({ attemptId, token }); return true; }
  appendEventAndProject(owner: string, id: string, expected: number, event: any, patch: any = {}) {
    const run = this.getRun(owner, id)!; assert.equal(run.latestEventSeq, expected);
    return this.append(owner, run, event.type, event.payload, patch, event.attemptId ?? null);
  }
  private append(_owner: string, run: AgentRunDtoV1, type: AgentRunEventType, payload: any, patch: any, attemptId: string | null = null) {
    Object.assign(run, patch); run.latestEventSeq += 1;
    const event = { version: 1 as const, runId: run.id, seq: run.latestEventSeq, attemptId, type, payload, createdAt: 1_000 + run.latestEventSeq };
    this.events.get(run.id)!.push(event); return event;
  }
  finalizeAttempt(owner: string, id: string, attemptId: string, _lease: string, attemptStatus: string,
    runStatus: AgentRunStatus, bundle: ResultBundleV1 | null, _error: any, expected: number, event: any) {
    const run = this.getRun(owner, id)!; const attempt = this.attempts.get(id)!.find((item) => item.id === attemptId)!;
    attempt.status = attemptStatus; this.append(owner, run, event.type, event.payload,
      { status: runStatus, waitingReason: null, resultBundle: bundle, completedAt: 2_000 }, attemptId);
    assert.equal(expected + 1, run.latestEventSeq); return run;
  }
  finishAttemptForRecovery(owner: string, id: string, attemptId: string, _lease: string, _error: any, expected: number) {
    const run = this.getRun(owner, id)!; assert.equal(run.latestEventSeq, expected);
    (this.attempts.get(id)!.find((item) => item.id === attemptId)!).status = 'failed';
    (run as any).leaseToken = null;
    return this.append(owner, run, AgentRunEventType.RecoveryStarted,
      { version: 1, attemptId }, { status: AgentRunStatus.Recovering }, attemptId);
  }
  releaseLease() { return true; }
  administrativelyCancelRun(owner: string, id: string, leaseToken: string | null) {
    const run = this.getRun(owner, id); if (!run) return null;
    const currentLease = (run as any).leaseToken ?? null;
    if (leaseToken !== null && currentLease !== leaseToken) throw new Error('run lease lost');
    if (leaseToken === null && currentLease !== null) throw new Error('Run is leased by another live instance');
    const attempt = this.attempts.get(id)?.find((item) => item.id === run.activeAttemptId);
    if (attempt) attempt.status = 'cancelled';
    (run as any).leaseToken = null;
    return this.append(owner, run, AgentRunEventType.RunStatusChanged,
      { version: 1, from: run.status, to: AgentRunStatus.Cancelled, reason: 'administrative_delete' },
      { status: AgentRunStatus.Cancelled, waitingReason: null, completedAt: 2_000 });
  }
  /** The fixture's clock, for lease expiry. */
  now = () => 1_000;
  cancelRunWithoutHandle(owner: string, id: string, reason: string | null) {
    const run = this.getRun(owner, id);
    if (!run || [AgentRunStatus.Completed, AgentRunStatus.Failed, AgentRunStatus.Cancelled].includes(run.status)) return null;
    if ((run as any).leaseToken && (run as any).leaseExpiresAt > this.now()) return null;
    const attempt = this.attempts.get(id)?.find((item) => item.id === run.activeAttemptId);
    if (attempt && !['completed', 'failed', 'cancelled'].includes(attempt.status)) attempt.status = 'cancelled';
    for (const item of this.interactions.values()) {
      if (item.runId === id && item.status === 'pending') Object.assign(item, { status: 'cancelled', response: { version: 1, reason }, resolvedAt: 2 });
    }
    (run as any).leaseToken = null;
    return this.append(owner, run, AgentRunEventType.RunStatusChanged,
      { version: 1, from: run.status, to: AgentRunStatus.Cancelled },
      { status: AgentRunStatus.Cancelled, waitingReason: null, completedAt: 2_000 }, run.activeAttemptId);
  }
  createInteraction(_owner: string, runId: string, attemptId: string | null, kind: any, request: any) {
    const interaction = { version: 1 as const, id: `interaction-${this.nextInteraction++}`, runId, attemptId,
      kind, status: 'pending' as const, request, response: null, createdAt: 1, resolvedAt: null };
    this.interactions.set(interaction.id, interaction); return interaction;
  }
  requestWaitingInteraction(owner: string, runId: string, attemptId: string, kind: any, request: any) {
    const interaction = this.createInteraction(owner, runId, attemptId, kind, request);
    return this.append(owner, this.runs.get(runId)!, AgentRunEventType.InteractionRequested,
      { version: 1, interactionId: interaction.id, kind }, { status: AgentRunStatus.Waiting, waitingReason: kind }, attemptId);
  }
  resolveWaitingInteraction(owner: string, runId: string, interactionId: string, attemptId: string, lease: string, response: any) {
    const run = this.getRun(owner, runId);
    if (!run || run.activeAttemptId !== attemptId || (run as any).leaseToken !== lease
      || this.interactions.get(interactionId)?.status !== 'pending') return null;
    const interaction = this.resolveInteraction(owner, interactionId, 'resolved', response);
    const event = this.append(owner, run, AgentRunEventType.InteractionResolved,
      { version: 1, interactionId, status: 'resolved' }, { status: AgentRunStatus.Running, waitingReason: null }, attemptId);
    return { interaction, event };
  }
  latestPermissionDenial() { return null; }
  getInteraction(_owner: string, id: string) { return this.interactions.get(id) ?? null; }
  listInteractions(_owner: string, runId: string) { return [...this.interactions.values()].filter((item) => item.runId === runId); }
  resolveInteraction(_owner: string, id: string, status: any, response: any) { const item = this.interactions.get(id); if (!item) return null;
    Object.assign(item, { status, response, resolvedAt: 2 }); return item; }
}

class FakeClock {
  value = 1_000; timers: Array<() => void> = []; delays: number[] = [];
  now = () => this.value;
  setTimeout = (callback: () => void, delayMs = 0) => { this.timers.push(callback); this.delays.push(delayMs); return callback; };
  clearTimeout = (_handle: unknown) => {};
  tick() { this.timers.splice(0).forEach((callback) => callback()); }
}

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }

function setup(outcome: any = { status: 'completed', resultBundle: result() }, continuedOutcome?: any) {
  const repository = new MemoryRepo(); const clock = new FakeClock(); let starts = 0; let resumes = 0; let bindingError = false;
  repository.now = clock.now;
  let inputError: Error | null = null; let startError: Error | null = null; let resumedToken: any = null;
  const inputs: Array<{ text: string; mode?: 'queued' | 'immediate' }> = []; const cancels: Array<string | null> = [];
  const completion = outcome === 'deferred' ? deferred<any>() : null;
  const ports: any = {
    repository, definitions: { get: () => null },
    capabilities: { assertRuntimeReady: () => {}, resolve: () => ({ version: 1, entries: [{ ...capabilityEntry }] }),
      validateBindings: () => { if (bindingError) throw new Error('credential binding revoked'); } },
    contexts: { snapshot: async ({ manifest }: any) => structuredClone(manifest), cleanup: async () => {} },
    environments: { prepare: async ({ runId, workspaceId }: any) => ({ leaseId: 'lease-env', ownerRunId: runId,
      access: 'read_only', snapshot: { version: 1, kind: 'shared_workspace', cwd: '/workspace', sourceWorkspaceId: workspaceId,
        snapshotHash: hash, createdAt: clock.now() }, provenance: { version: 1, sourceRepositoryRoot: null, baseCommit: null,
        stagedPatchHash: null, unstagedPatchHash: null, untrackedFiles: [], skippedSensitivePaths: [] },
      buildChangeSet: async () => null, cleanup: async () => ({ removed: false }) }) },
    executor: { start: async () => { starts += 1; if (startError) throw startError; return {
      completion: completion?.promise ?? Promise.resolve(outcome),
      ...(continuedOutcome === undefined ? {} : { continueAfterInput: async () => continuedOutcome }),
      input: async (text: string, mode?: 'queued' | 'immediate') => { if (inputError) throw inputError; inputs.push({ text, mode }); },
      cancel: async (reason: string | null) => { cancels.push(reason); },
    }; }, resume: async (_spec: any, token: any) => { resumes += 1; resumedToken = token; return {
      completion: completion?.promise ?? Promise.resolve(outcome),
      ...(continuedOutcome === undefined ? {} : { continueAfterInput: async () => continuedOutcome }),
      input: async (text: string, mode?: 'queued' | 'immediate') => { if (inputError) throw inputError; inputs.push({ text, mode }); },
      cancel: async (reason: string | null) => { cancels.push(reason); },
    }; } },
    workspaces: { resolve: () => ({ cwd: '/workspace', permissionPolicy: permission }) },
    notifier: { notify: async () => {} }, parentSink: { deliver: async () => 'delivered' }, resourceCleaner: { cleanup: async () => {} },
    clock, instanceId: 'coordinator-1', nextId: (() => { let id = 0; return (kind: string) => `${kind}-${++id}`; })(),
    platformPermissionPolicy: permission, maxRunTtlMs: 10_000_000,
  };
  return { repository, clock, completion, inputs, cancels,
    get starts() { return starts; }, get resumes() { return resumes; }, get resumedToken() { return resumedToken; },
    setBindingError() { bindingError = true; }, setInputError(error: Error | null) { inputError = error; },
    setStartError(error: Error | null) { startError = error; }, ports };
}

function spawnInput() {
  return { operationId: 'spawn-1', ownerUserId: 'owner', workspaceId: 'ws', definitionId: null,
    ephemeralDefinition: effective(), invocationMode: 'manual' as const, completionMode: AgentRunCompletionMode.Wait,
    parentRunId: null, parentAttemptId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null,
    task: 'Do work', contextManifest: { version: 1 as const, entries: [], assembledAt: 1, estimatedChars: 0 },
    permissionRestriction: null, environment: { version: 1 as const, kind: 'auto' as const }, expectedResult: null, runTtlMs: null };
}

describe('AgentRunCoordinator', () => {
  for (const scenario of ['submitted', 'inferred after restart', 'change set error'] as const) {
    test(`a finished worktree Run records its result (${scenario})`, async (t) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'michi-run-result-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      const cwd = path.join(root, 'checkout');
      const dataRoot = path.join(root, 'data');
      await mkdir(cwd);
      const git = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
      git(cwd, 'init', '-q');
      git(cwd, 'config', 'user.email', 'worker@example.test');
      git(cwd, 'config', 'user.name', 'Worker');
      git(cwd, 'commit', '--allow-empty', '-qm', 'base');
      await writeFile(path.join(cwd, 'parent-draft.txt'), 'existing work');

      const runtime: AgentRuntime = {
        id: 'pi', label: 'test worker', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
        capabilities: { modes: false, permissions: true, models: true, providerModels: false, reasoning: true,
          supportedReasoningLevels: [], nativeResume: false, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false },
        async warm() {}, async shutdown() {}, releaseSession() {},
        async newSession(opts) {
          const { sessionId, owner } = opts;
          assert.ok(sessionId && owner);
          return { id: sessionId, owner, runtimeId: 'pi',
            getHistory: () => [], getPendingAssistant: () => undefined, async cancel() {},
            async *send() {
              await writeFile(path.join(opts.cwd, 'own.txt'), 'committed work');
              git(opts.cwd, 'add', 'own.txt');
              git(opts.cwd, 'commit', '-qm', 'worker edit');
              await writeFile(path.join(opts.cwd, 'new.txt'), 'untracked work');
              if (scenario === 'submitted') {
                (opts.toolProfile as RunWorkerToolProfile).runWorkerTools.submitAgentResult(owner,
                  { status: 'completed', handoff: { conclusion: 'Done', artifactsOrChanges: 'Wrote output' } });
              }
              yield { kind: 'chunk', text: 'Finished editing' };
              yield { kind: 'turn_end', stopReason: 'end_turn' };
            },
          };
        },
      };
      const fixture = setup();
      const ports = { ...fixture.ports,
        environments: new DefaultExecutionEnvironmentProvider({ worktrees: new GitWorktreeEnvironment({ dataRoot, nextId: () => 'lease-1' }) }),
        executor: new RuntimeRunExecutor({ resolveRuntime: () => runtime, adapters: [new PiRunAdapter()] }),
        workspaces: { resolve: () => ({ cwd, permissionPolicy: permission }) },
      };
      const coordinator = new AgentRunCoordinator(ports);
      const queued = await coordinator.spawn({ ...spawnInput(), ephemeralDefinition: { ...effective(), runtimeProfile: { version: 1, runtimeId: 'pi' } } });
      if (scenario === 'change set error') {
        await unlink(path.join(dataRoot, 'agent-runs', 'environment-leases', 'lease-1', 'baseline.commit'));
      }
      const worker = scenario === 'inferred after restart' ? new AgentRunCoordinator(ports) : coordinator;
      const finished = await worker.start('owner', queued.id);
      assert.equal(finished?.status, AgentRunStatus.Completed);
      const bundle = finished.resultBundle;
      assert.ok(bundle);
      assert.deepEqual(fixture.repository.listEvents('owner', queued.id).find((event) => event.type === AgentRunEventType.ResultBundleUpdated)?.payload, bundle);
      assert.equal(bundle.source, scenario === 'submitted' ? 'submitted' : 'inferred');
      if (scenario === 'change set error') {
        assert.equal(bundle.changeSet, undefined);
        assert.equal(bundle.handoff.conclusion, 'Finished editing');
      } else {
        assert.deepEqual(bundle.changeSet?.changedFiles, ['new.txt', 'own.txt']);
        assert.equal(bundle.changeSet?.worktreeId, 'lease-1');
        assert.match(bundle.handoff.artifactsOrChanges, /2 files changed/);
        if (scenario === 'submitted') assert.match(bundle.handoff.artifactsOrChanges, /Wrote output/);
      }
    });
  }

  test('spawn forwards the exact nested Parent Attempt into durable creation', async () => {
    const fixture = setup(); const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn({ ...spawnInput(), invocationMode: 'delegated',
      parentRunId: 'parent-run', parentAttemptId: 'parent-attempt' });
    assert.equal(queued.parentRunId, 'parent-run');
    assert.equal(queued.parentAttemptId, 'parent-attempt');
  });

  test('two coordinators race one Run and only one executor starts', async () => {
    const fixture = setup('deferred');
    const first = new AgentRunCoordinator(fixture.ports); const second = new AgentRunCoordinator({ ...fixture.ports, instanceId: 'coordinator-2' });
    const queued = await first.spawn(spawnInput()); const pending = first.start('owner', queued.id);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(await second.start('owner', queued.id), null);
    assert.equal(fixture.starts, 1);
    fixture.completion!.resolve({ status: 'completed', resultBundle: result() });
    assert.equal((await pending)?.status, AgentRunStatus.Completed);
  });

  test('terminal Runs drop their prepared environment, including cancellation before claim', async () => {
    const fixture = setup();
    const released: string[] = [];
    const prepare = fixture.ports.environments.prepare;
    fixture.ports.environments.prepare = async (input: PrepareExecutionEnvironmentInput) => {
      const lease = await prepare(input);
      lease.snapshot.writable = ['docs'];
      lease.snapshot.access = 'read_write';
      lease.cleanup = async (id: string) => { released.push(id); return { removed: false }; };
      return lease;
    };
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const started = await coordinator.spawn(spawnInput());
    const cancelled = await coordinator.spawn({ ...spawnInput(), operationId: 'cancel-before-start' });
    const prepared = coordinator['prepared'];
    assert.equal(prepared.size, 2);
    await coordinator.start('owner', started.id);
    assert.deepEqual([...prepared.keys()], [cancelled.id]);
    await coordinator.cancel('owner', cancelled.id, null);
    assert.equal(prepared.size, 0);
    assert.deepEqual(released, [spawnInput().operationId, 'cancel-before-start']);
  });

  test('a throwing event listener neither stops the Run from settling nor starves the listeners after it', async () => {
    const fixture = setup(); const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const seen: number[] = [];
    coordinator.events.subscribe(queued.id, () => { throw new Error('pane watcher failed'); });
    coordinator.events.subscribeAll(() => { throw new Error('first listener failed'); });
    coordinator.events.subscribeAll((event) => { seen.push(event.seq); });
    assert.equal((await coordinator.start('owner', queued.id))?.status, AgentRunStatus.Completed);
    assert.ok(seen.length >= 2, 'the claim and the running events reach the second listener');
  });

  test('waiting interaction remains durable across coordinator recreation', async () => {
    const fixture = setup({ status: 'waiting', kind: 'permission', request: { version: 1, tool: 'bash' } });
    const first = new AgentRunCoordinator(fixture.ports); const queued = await first.spawn(spawnInput());
    assert.equal((await first.start('owner', queued.id))?.status, AgentRunStatus.Waiting);
    const recreated = new AgentRunCoordinator({ ...fixture.ports, instanceId: 'coordinator-2' });
    assert.equal(recreated.check('owner', queued.id)?.status, AgentRunStatus.Waiting);
    assert.equal(fixture.repository.interactions.size, 1);
    const interaction = [...fixture.repository.interactions.values()][0];
    await assert.rejects(() => recreated.respondInteraction('owner', queued.id, interaction.id,
      { version: 1, text: 'approve' }, 'respond-after-restart'), /remains waiting/);
    assert.equal(recreated.check('owner', queued.id)?.status, AgentRunStatus.Waiting);
    assert.equal(fixture.repository.interactions.get(interaction.id)?.status, 'pending');
  });

  test('recovery uses the latest Attempt profile, envelope, and private native resume token', async () => {
    const fixture = setup();
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const run = fixture.repository.runs.get(queued.id)!;
    run.effectiveDefinition.fallbackChain.push({ version: 1, runtimeId: 'fake-fallback', modelId: 'fallback' });
    run.status = AgentRunStatus.Recovering;
    fixture.repository.attempts.set(run.id, [{
      id: 'attempt-old', attemptIndex: 0, profileIndex: 1, status: 'failed',
      recoveryEnvelope: { version: 1, completedWork: [], currentResourceState: {}, relevantArtifacts: [], outstandingWork: [], failureBoundary: 'restart' },
      nativeResumeToken: { sessionId: 'native-1' },
    }]);
    const completed = await coordinator.start('owner', run.id);
    assert.equal(completed?.status, AgentRunStatus.Completed);
    assert.equal(fixture.starts, 0);
    assert.equal(fixture.resumes, 1);
    assert.deepEqual(fixture.resumedToken, { sessionId: 'native-1' });
    assert.equal(fixture.repository.attempts.get(run.id)?.at(-1)?.profileIndex, 1);
    assert.equal(fixture.repository.attempts.get(run.id)?.at(-1)?.recoveryEnvelope?.failureBoundary, 'restart');
  });

  test('a recovering Pi Run resumes from its latest Attempt\'s scope token and checkpoints the new Attempt with it', async () => {
    const fixture = setup();
    const token = { v: 1, engine: 'pi-sdk', scopeAttemptId: 'attempt-first', scopeProfileHash: 'hash-first' };
    // Pi's session names its scope from the start, so the driver checkpoints the token before the first turn.
    const resume = fixture.ports.executor.resume;
    fixture.ports.executor.resume = async (spec: any, resumed: any, emit: any) => {
      await emit({ type: AgentRunEventType.Checkpoint, payload: { version: 1, runtimeId: 'pi' }, nativeResumeToken: resumed });
      return resume(spec, resumed, emit);
    };
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const run = fixture.repository.runs.get(queued.id)!;
    run.status = AgentRunStatus.Recovering;
    fixture.repository.attempts.set(run.id, [{
      id: 'attempt-first', attemptIndex: 0, profileIndex: 0, status: 'failed', recoveryEnvelope: null, nativeResumeToken: token,
    }]);
    assert.equal((await coordinator.start('owner', run.id))?.status, AgentRunStatus.Completed);
    assert.equal(fixture.starts, 0);
    assert.equal(fixture.resumes, 1);
    assert.deepEqual(fixture.resumedToken, token);
    const second = fixture.repository.attempts.get(run.id)!.at(-1)!;
    assert.notEqual(second.id, 'attempt-first');
    assert.deepEqual(fixture.repository.checkpoints, [{ attemptId: second.id, token }]);
  });

  test('responding to a durable interaction resumes and settles the same Attempt', async () => {
    const fixture = setup(
      { status: 'waiting', kind: 'permission', request: { version: 1, tool: 'bash' } },
      { status: 'completed', resultBundle: result() },
    );
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    assert.equal((await coordinator.start('owner', queued.id))?.status, AgentRunStatus.Waiting);
    const interaction = [...fixture.repository.interactions.values()][0];
    assert.ok(interaction);
    const [resolved, duplicate] = await Promise.all([
      coordinator.respondInteraction('owner', queued.id, interaction.id, { version: 1, text: 'allow_once' }, 'respond-1'),
      coordinator.respondInteraction('owner', queued.id, interaction.id, { version: 1, text: 'deny' }, 'respond-2'),
    ]);
    assert.equal(duplicate, null);
    assert.equal(resolved?.status, 'resolved');
    await Promise.resolve(); await Promise.resolve();
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Completed);
    assert.deepEqual(fixture.inputs, [{ text: 'allow_once', mode: 'queued' }]);
  });

  for (const scenario of ['manual permission', 'workflow permission', 'delegated user question'] as const) {
    test(`${scenario} can retry a rejected answer and uses its original answer semantics`, async () => {
      const kind = scenario === 'delegated user question' ? 'user_input' : 'permission';
      const fixture = setup({ status: 'waiting', kind, request: { version: 1 } });
      const coordinator = new AgentRunCoordinator(fixture.ports);
      const run = await coordinator.spawn({
        ...spawnInput(), ...(scenario === 'manual permission' ? {} : {
          invocationMode: 'delegated', parentRunId: 'parent', parentAttemptId: 'parent-attempt',
        }), ...(scenario === 'workflow permission' ? { workflow: { runId: 'workflow', effectKey: 'step' } } : {}),
      });
      await coordinator.start('owner', run.id);
      const [interaction] = fixture.repository.listInteractions('owner', run.id);
      const response = kind === 'permission' ? 'allow_always' : 'Use the second file';
      fixture.setInputError(new Error('answer not accepted'));
      await assert.rejects(coordinator.respondInteraction('owner', run.id, interaction.id, response, 'reply'), /answer not accepted/);
      assert.equal(interaction.status, 'pending');
      fixture.setInputError(null);
      assert.equal((await coordinator.respondInteraction('owner', run.id, interaction.id, response, 'reply'))?.status, 'resolved');
      assert.deepEqual(fixture.inputs, [{ text: response, mode: 'queued' }]);
    });
  }

  test('only an explicit answer answers a permission; other input waits as steering until the user answers', async () => {
    const fixture = setup(
      { status: 'waiting', kind: 'permission', request: { version: 1, tool: 'bash' } },
      { status: 'completed', resultBundle: result() },
    );
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    await coordinator.start('owner', queued.id);
    const attemptId = coordinator.check('owner', queued.id)!.activeAttemptId;
    const interaction = [...fixture.repository.interactions.values()][0];
    const typesSince = (seq: number) => fixture.repository.listEvents('owner', queued.id, seq).map((event) => event.type);

    const beforeSteering = coordinator.check('owner', queued.id)!.latestEventSeq;
    assert.equal(await coordinator.input('owner', queued.id, { version: 1, text: 'Also check the tests', mode: 'queued', expectedAttemptId: attemptId }, 'steer-1'), true);
    assert.deepEqual(fixture.inputs, []);
    assert.equal(interaction.status, 'pending');
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Waiting);
    assert.deepEqual(typesSince(beforeSteering), [AgentRunEventType.SteeringQueued]);
    await assert.rejects(() => coordinator.respondInteraction('owner', queued.id, interaction.id, { version: 1, text: 'sure, go on' }, 'respond-vague'),
      /permission answer must be/);

    const beforeAnswer = coordinator.check('owner', queued.id)!.latestEventSeq;
    await coordinator.respondInteraction('owner', queued.id, interaction.id, { decision: 'allow' }, 'respond-allow');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fixture.inputs, [{ text: 'allow', mode: 'queued' }, { text: 'Also check the tests', mode: 'queued' }]);
    assert.deepEqual(typesSince(beforeAnswer).slice(0, 2), [AgentRunEventType.InteractionResolved, AgentRunEventType.SteeringApplied]);
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Completed);
  });

  test('an explicit permission answer sent as input is logged as the answer, not as steering', async () => {
    const fixture = setup(
      { status: 'waiting', kind: 'permission', request: { version: 1, tool: 'bash' } },
      { status: 'completed', resultBundle: result() },
    );
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    await coordinator.start('owner', queued.id);
    const before = coordinator.check('owner', queued.id)!.latestEventSeq;
    await coordinator.input('owner', queued.id, { version: 1, text: 'Deny', mode: 'queued', expectedAttemptId: null }, 'answer-1');
    assert.deepEqual(fixture.inputs, [{ text: 'Deny', mode: 'queued' }]);
    const types = fixture.repository.listEvents('owner', queued.id, before).map((event) => event.type);
    assert.equal(types[0], AgentRunEventType.InteractionResolved);
    assert.equal(types.some((type) => type === AgentRunEventType.SteeringQueued || type === AgentRunEventType.SteeringApplied), false);
  });

  test('input that may not answer a permission waits as steering, also when it reads as an answer', async () => {
    const fixture = setup({ status: 'waiting', kind: 'permission', request: { version: 1, tool: 'bash' } });
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    await coordinator.start('owner', queued.id);
    const before = coordinator.check('owner', queued.id)!.latestEventSeq;
    await coordinator.input('owner', queued.id, { version: 1, text: 'allow', mode: 'queued', expectedAttemptId: null }, 'steer-1', false);
    assert.deepEqual(fixture.inputs, []);
    assert.equal([...fixture.repository.interactions.values()][0].status, 'pending');
    assert.deepEqual(fixture.repository.listEvents('owner', queued.id, before).map((event) => event.type), [AgentRunEventType.SteeringQueued]);
  });

  test('bounded wait timeout reports stillRunning and never calls cancel', async () => {
    const fixture = setup(); const coordinator = new AgentRunCoordinator(fixture.ports); const queued = await coordinator.spawn(spawnInput());
    const waiting = coordinator.wait('owner', queued.id, 50); fixture.clock.tick();
    assert.deepEqual(await waiting, { run: queued, resultBundle: null, stillRunning: true });
  });

  test('a terminal-only wait sleeps through progress and returns when the Run waits for an answer or ends', async () => {
    const fixture = setup('deferred'); const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput()); const running = coordinator.start('owner', queued.id);
    await new Promise((resolve) => setImmediate(resolve));
    let settled = false;
    const waiting = coordinator.wait('owner', queued.id, 50, true).finally(() => { settled = true; });
    const publish = (type: AgentRunEventType, patch = {}) => coordinator.events.publishCommitted(fixture.repository.appendEventAndProject(
      'owner', queued.id, fixture.repository.getRun('owner', queued.id)!.latestEventSeq, { type, payload: { version: 1 } }, patch));
    publish(AgentRunEventType.Assistant);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    publish(AgentRunEventType.RunStatusChanged, { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission });
    assert.equal((await waiting).stillRunning, true);
    publish(AgentRunEventType.RunStatusChanged, { status: AgentRunStatus.Running, waitingReason: null });
    const ending = coordinator.wait('owner', queued.id, 50, true);
    publish(AgentRunEventType.RunStatusChanged, { status: AgentRunStatus.Completed, completedAt: 2_000 });
    assert.equal((await ending).stillRunning, false);
    fixture.completion!.resolve({ status: 'completed', resultBundle: result() });
    await running;
  });

  test('revoked bindings fail durably before executor start and snapshots do not mutate', async () => {
    const fixture = setup(); const coordinator = new AgentRunCoordinator(fixture.ports); const queued = await coordinator.spawn(spawnInput());
    (spawnInput().ephemeralDefinition!.capabilitySnapshot.entries[0] as any).revision = 'changed-elsewhere';
    assert.equal(queued.effectiveDefinition.capabilitySnapshot.entries[0].revision, 'v1');
    fixture.setBindingError();
    const failed = await coordinator.start('owner', queued.id);
    assert.equal(failed?.status, AgentRunStatus.Failed);
    assert.equal(fixture.starts, 0);
  });

  test('steering and cancellation are scoped to the active Attempt', async () => {
    const fixture = setup('deferred'); const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput()); const pending = coordinator.start('owner', queued.id);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    const active = coordinator.check('owner', queued.id)?.activeAttemptId;
    assert.ok(active);
    await assert.rejects(coordinator.input('owner', queued.id, { version: 1, text: 'stale', mode: 'queued', expectedAttemptId: 'old-attempt' }, 'input-stale'), /expected Attempt/);
    assert.equal(await coordinator.input('owner', queued.id, { version: 1, text: 'continue', mode: 'immediate', expectedAttemptId: active }, 'input-1'), true);
    assert.deepEqual(fixture.inputs, [{ text: 'continue', mode: 'immediate' }]);
    await assert.rejects(coordinator.cancel('owner', queued.id, 'stop', 'old-attempt', 'cancel-stale'), /expected Attempt/);
    assert.equal(await coordinator.cancel('owner', queued.id, 'stop', active, 'cancel-1'), true);
    assert.deepEqual(fixture.cancels, ['stop']);
    fixture.completion!.resolve({ status: 'cancelled' });
    assert.equal((await pending)?.status, AgentRunStatus.Cancelled);
  });

  test('cancelling a Run that waits for an answer ends it, its Attempt and the question', async () => {
    const fixture = setup({ status: 'waiting', kind: 'permission', request: { version: 1, tool: 'bash' } });
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    assert.equal((await coordinator.start('owner', queued.id))?.status, AgentRunStatus.Waiting);
    const interaction = [...fixture.repository.interactions.values()][0];
    assert.equal(await coordinator.cancel('owner', queued.id, 'stop', null, 'cancel-waiting'), true);
    assert.deepEqual(fixture.cancels, ['stop']);
    const run = coordinator.check('owner', queued.id);
    assert.equal(run?.status, AgentRunStatus.Cancelled);
    assert.equal(run?.waitingReason, null);
    assert.equal(fixture.repository.attempts.get(queued.id)?.at(-1)?.status, 'cancelled');
    assert.equal(fixture.repository.interactions.get(interaction.id)?.status, 'cancelled');
    assert.deepEqual(await coordinator.wait('owner', queued.id, 50), { run, resultBundle: null, stillRunning: false });
  });

  test('cancelling a Run that waits after a restart ends it and its question', async () => {
    const fixture = setup({ status: 'waiting', kind: 'permission', request: { version: 1, tool: 'bash' } });
    const first = new AgentRunCoordinator(fixture.ports); const queued = await first.spawn(spawnInput());
    assert.equal((await first.start('owner', queued.id))?.status, AgentRunStatus.Waiting);
    // A restart: the new coordinator holds no handle and the old process stopped sending heartbeats.
    const recreated = new AgentRunCoordinator({ ...fixture.ports, instanceId: 'coordinator-2' });
    fixture.clock.value += 60_000;
    const interaction = [...fixture.repository.interactions.values()][0];
    assert.equal(await recreated.cancel('owner', queued.id, 'stop', null, 'cancel-after-restart'), true);
    assert.equal(recreated.check('owner', queued.id)?.status, AgentRunStatus.Cancelled);
    assert.equal(fixture.repository.interactions.get(interaction.id)?.status, 'cancelled');
    assert.equal(fixture.repository.attempts.get(queued.id)?.at(-1)?.status, 'cancelled');
    assert.deepEqual(fixture.cancels, []);
  });

  test('cancelling a Run between Attempts ends it, and the next start does not run it', async () => {
    const fixture = setup();
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const run = fixture.repository.runs.get(queued.id)!;
    run.status = AgentRunStatus.Recovering;
    fixture.repository.attempts.set(run.id, [{ id: 'attempt-old', attemptIndex: 0, profileIndex: 0, status: 'failed' }]);
    assert.equal(await coordinator.cancel('owner', run.id, 'stop', null, 'cancel-recovering'), true);
    assert.equal(coordinator.check('owner', run.id)?.status, AgentRunStatus.Cancelled);
    assert.equal((await coordinator.start('owner', run.id))?.status, AgentRunStatus.Cancelled);
    assert.equal(fixture.starts + fixture.resumes, 0);
  });

  test('a cancel while the runtime starts stops it once it has started', async () => {
    const fixture = setup('deferred');
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { started = resolve; });
    const start = fixture.ports.executor.start;
    fixture.ports.executor.start = async (...args: any[]) => { await gate; return start(...args); };
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const running = coordinator.start('owner', queued.id);
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Preparing);
    assert.equal(await coordinator.cancel('owner', queued.id, 'stop', null, 'cancel-starting'), true);
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Preparing, 'its live lease keeps it for the starting owner');
    started();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(fixture.cancels, ['stop']);
    fixture.completion!.resolve({ status: 'cancelled' });
    assert.equal((await running)?.status, AgentRunStatus.Cancelled);
  });

  test('a Run cancelled after its lease ran out during a slow start stops what started', async () => {
    const fixture = setup('deferred');
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { started = resolve; });
    const start = fixture.ports.executor.start;
    fixture.ports.executor.start = async (...args: any[]) => { await gate; return start(...args); };
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const running = coordinator.start('owner', queued.id);
    fixture.clock.value += 60_000;
    assert.equal(await coordinator.cancel('owner', queued.id, 'stop', null, 'cancel-slow-start'), true);
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Cancelled);
    started();
    assert.equal((await running)?.status, AgentRunStatus.Cancelled);
    assert.deepEqual(fixture.cancels, ['Run ended before its runtime started']);
  });

  test('queued cancellation is durable and idempotent before an executor starts', async () => {
    const fixture = setup(); const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    assert.equal(await coordinator.cancel('owner', queued.id, 'not needed', null, 'cancel-queued'), true);
    assert.equal(await coordinator.cancel('owner', queued.id, 'not needed', null, 'cancel-queued'), true);
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Cancelled);
    assert.equal(fixture.repository.listEvents('owner', queued.id).filter((event) => event.type === AgentRunEventType.CancellationRequested).length, 1);
    assert.equal(fixture.starts, 0);
  });

  test('shutdown checkpoints a live Attempt for recovery even when cancel completion races', async () => {
    const fixture = setup('deferred');
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const running = coordinator.start('owner', queued.id);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    await coordinator.shutdown();
    fixture.completion!.resolve({ status: 'cancelled' });
    assert.equal((await running)?.status, AgentRunStatus.Recovering);
    assert.equal(coordinator.check('owner', queued.id)?.status, AgentRunStatus.Recovering);
  });

  test('administrative quiescence cancels a local live handle and clears its lease', async () => {
    const fixture = setup('deferred');
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const running = coordinator.start('owner', queued.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await coordinator.quiesceForAdministrativeDeletion('owner', queued.id);
    assert.deepEqual(fixture.cancels, ['administrative owner deletion']);
    assert.equal(fixture.repository.getRun('owner', queued.id)?.status, AgentRunStatus.Cancelled);
    fixture.completion!.resolve({ status: 'cancelled' });
    assert.equal((await running)?.status, AgentRunStatus.Cancelled);
  });

  test('an Attempt\'s token budget counts the tokens the Run\'s earlier Attempts recorded', async () => {
    const fixture = setup();
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn({ ...spawnInput(), ephemeralDefinition: { ...effective(), permissionPolicy: { ...permission, maxTokens: 1_000 } } });
    for (const [inputTokens, outputTokens] of [[500, 100], [200, 50]]) {
      fixture.repository.appendEventAndProject('owner', queued.id, fixture.repository.runs.get(queued.id)!.latestEventSeq,
        { type: AgentRunEventType.Usage, attemptId: 'attempt-old', payload: { version: 1, inputTokens, outputTokens } });
    }
    const specs: any[] = [];
    const start = fixture.ports.executor.start;
    fixture.ports.executor.start = (spec: any, emit: any) => { specs.push(spec); return start(spec, emit); };
    await coordinator.start('owner', queued.id);
    assert.equal(specs[0].tokensUsed, 850);
  });

  test('a Run is cancelled with the reason once its wall time since it first started runs out', async () => {
    const fixture = setup('deferred'); const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    // Recovered after a restart: it started 50 of its 60 seconds ago.
    fixture.repository.runs.get(queued.id)!.startedAt = fixture.clock.value - 50_000;
    const running = coordinator.start('owner', queued.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(fixture.clock.delays, [10_000]);
    fixture.clock.tick();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(fixture.cancels, ['Wall time limit reached: 1 min']);
    fixture.completion!.resolve({ status: 'cancelled' });
    assert.equal((await running)?.status, AgentRunStatus.Cancelled);
  });

  test('a service_tier event shows its tiers on the Run', async () => {
    const fixture = setup('deferred');
    const start = fixture.ports.executor.start;
    const serviceTier = { requested: 'ultrafast', actual: null };
    fixture.ports.executor.start = async (spec: any, emit: any) => {
      await emit({ type: AgentRunEventType.ServiceTier, payload: { version: 1, ...serviceTier }, serviceTier });
      return start(spec, emit);
    };
    const coordinator = new AgentRunCoordinator(fixture.ports);
    const queued = await coordinator.spawn(spawnInput());
    const running = coordinator.start('owner', queued.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(coordinator.check('owner', queued.id)?.serviceTier, serviceTier);
    fixture.completion!.resolve({ status: 'completed', resultBundle: result() });
    await running;
  });

  test('administrative quiescence refuses a lease held by another live coordinator', async () => {
    const fixture = setup('deferred');
    const owner = new AgentRunCoordinator(fixture.ports);
    const other = new AgentRunCoordinator({ ...fixture.ports, instanceId: 'coordinator-2' });
    const queued = await owner.spawn(spawnInput());
    const running = owner.start('owner', queued.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await assert.rejects(
      () => other.quiesceForAdministrativeDeletion('owner', queued.id),
      /leased by another live instance/,
    );
    fixture.completion!.resolve({ status: 'cancelled' });
    await running;
  });
});
