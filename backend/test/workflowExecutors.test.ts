/**
 * Script workflow executors (plan §3.1, lane P3): agent() as an Agent Run
 * (executors/runExecutor.ts), say() as a turn in the role's branch thread
 * (executors/threadExecutor.ts), and a step's structured result
 * (structuredResult.ts): the schema check, the native path of an Agent Run
 * (outputSchema in, turn_end out), the submit_result path, its two retries,
 * the MCP tool that exists only inside a workflow step, and the turn guard
 * a script thread step runs under.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentRunEventType,
  AgentRunStatus,
  type AgentRunDtoV1,
  type AgentRunEventV1,
  type DelegationPolicyV1,
  type EffectiveAgentDefinitionV1,
} from 'michi-shared';
import type { AgentRuntime, AgentSession, NewAgentSessionOptions, RuntimeSessionOwner } from '../src/agents/types';
import { ParentSessionBusyError } from '../src/agents/requestedTurnStart';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { RuntimeRunExecutor } from '../src/agents/runs/runtimeRunExecutor';
import { RuntimeRunAdapterRegistry } from '../src/agents/runs/runtimeRunAdapterRegistry';
import { PiRunAdapter } from '../src/agents/runs/piRunAdapter';
import type { AgentRunSpec, SpawnCoordinatedRunInput } from '../src/agents/runs/ports';
import { McpSlotRegistry, buildMcpServerForSlot, type McpSlot } from '../src/services/mcpServer';
import { closeDb, getDb } from '../src/services/db';
import { turnGuard } from '../src/services/turnGuard';
import { writeChatPermissionSettings } from '../src/services/chatPermissions';
import { scriptWorkflowsFeature } from '../src/services/workflows/featureGate';
import { AGENT_RUNS_PREF } from '../src/services/customAgentsFeatureGate';
import type { WorkflowEffectContext, WorkflowEffectProgress, WorkflowRunRef } from '../src/services/workflows/executors';
import { resolveRole, type ResolvedRole } from '../src/services/workflows/roles';
import {
  STRUCTURED_RESULT_RETRIES,
  SUBMIT_RESULT_TOOL,
  checkStepSchema,
  openStepResult,
  runResultSlots,
  structuredRefusal,
  threadResultSlots,
} from '../src/services/workflows/structuredResult';
import { CheckoutWriteLock } from '../src/services/workflows/executors/checkoutLock';
import { RunExecutor, type WorkflowAgentRunsPort } from '../src/services/workflows/executors/runExecutor';
import { ThreadExecutor, type ThreadExecutorDeps } from '../src/services/workflows/executors/threadExecutor';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { chatOwner, runOwner } from './helpers/owners';
import { CALLER, OWNER, POLICY, THREAD_NODE, WORKSPACE, setupDb } from './helpers/scriptWorkflows';
import { startWorkflowStep } from './helpers/workflowSteps';

const VERDICT = {
  type: 'object',
  properties: { verdict: { enum: ['APPROVED', 'CHANGES_REQUESTED'] }, findings: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
};
/** VERDICT with an $id, which Ajv registers by name when it compiles it. */
const WITH_ID = { $id: 'verdict', ...VERDICT };

const tick = () => new Promise((resolve) => setImmediate(resolve));
/** A few macrotasks: setImmediate, which the tests' mocked timers leave real. */
const settle = async () => { for (let i = 0; i < 5; i += 1) await tick(); };

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.fail(`timed out waiting for ${what}`);
}

function role(spec: Record<string, unknown>, policy: DelegationPolicyV1 | null = null): ResolvedRole {
  const resolved = resolveRole(policy, spec, 'meta.agents.test');
  assert.ok(resolved.ok, JSON.stringify(!resolved.ok && resolved.problems));
  return resolved.role;
}

const RUN: WorkflowRunRef = {
  runId: 'wfr_000000000000000000000001', ownerUserId: OWNER, workspaceId: WORKSPACE, callerNodeId: CALLER,
  nativeId: 'wfs_1', callerTurnId: 'turn-caller', callerMessageId: 'm-caller',
};

function context(roleSpec: Record<string, unknown>, opts: { key?: string; roleName?: string; attach?: WorkflowEffectContext['attach']; signal?: AbortSignal; policy?: DelegationPolicyV1 } = {}) {
  const progress: WorkflowEffectProgress[] = [];
  const ctx: WorkflowEffectContext = {
    run: RUN, key: opts.key ?? 'agent|rev|abc|0', nodeId: 'node-1', roleName: opts.roleName ?? 'rev', role: role(roleSpec, opts.policy ?? null),
    phase: 'Review', label: 'codex round 1', signal: opts.signal ?? new AbortController().signal,
    progress: (update) => { progress.push(update); }, attach: opts.attach ?? null,
  };
  return { ctx, progress };
}

// ---------------------------------------------------------------------------
// structuredResult.ts
// ---------------------------------------------------------------------------

describe('a step\'s schema and its result', () => {
  test('a schema must be an object schema ajv compiles and that is safe to run', () => {
    assert.equal(checkStepSchema('x').ok, false);
    assert.match((checkStepSchema({ type: 'array', items: {} }) as { message: string }).message, /describe an object/);
    assert.match((checkStepSchema({ type: 'object', properties: { id: { type: 'string', pattern: '^(a+)+$' } } }) as { message: string }).message, /not safe/);
    assert.match((checkStepSchema({ type: 'object', properties: { n: { type: 'nonsense' } } }) as { message: string }).message, /not a valid JSON Schema/);
    assert.equal(checkStepSchema(VERDICT).ok, true);
  });

  test('submit_result: a value that matches is taken; each miss uses a try, and after two retries the step fails', () => {
    const checked = checkStepSchema(VERDICT);
    assert.ok(checked.ok);
    const ok = openStepResult(checked.schema, checked.validate, 'tool');
    assert.deepEqual(ok.submit({ verdict: 'APPROVED' }), { accepted: true });
    assert.equal(ok.done, true);
    assert.deepEqual(ok.value, { verdict: 'APPROVED' });
    assert.equal(ok.nextTurn(), null);

    const step = openStepResult(checked.schema, checked.validate, 'tool');
    const first = step.submit({ verdict: 'maybe' });
    assert.equal(first.accepted, false);
    assert.match((first as { text: string }).text, /does not match the schema.*Fix it and call submit_result again/s);
    // The turn ended without a matching value: the next turn asks again.
    assert.match(step.nextTurn() ?? '', /does not match the schema.*Call submit_result now/s);
    const last = step.submit({ findings: [] });
    assert.match((last as { text: string }).text, /last try/);
    assert.equal(step.exhausted, true);
    assert.equal(step.nextTurn(), null);
    assert.match(step.failure(), new RegExp(`after ${STRUCTURED_RESULT_RETRIES} retries: It does not match`));
    assert.match((step.submit({ verdict: 'APPROVED' }) as { text: string }).text, /no tries left/);
  });

  test('a native turn\'s value is kept when it matches; a turn with none or a wrong one is asked again', () => {
    const checked = checkStepSchema(VERDICT);
    assert.ok(checked.ok);
    const step = openStepResult(checked.schema, checked.validate, 'native');
    step.offer(null);
    assert.match(step.nextTurn() ?? '', /no JSON object\. Answer again with only the JSON object/);
    step.offer({ verdict: 'APPROVED', findings: ['x'] });
    assert.equal(step.nextTurn(), null);
    assert.deepEqual(step.value, { verdict: 'APPROVED', findings: ['x'] });
  });

  test('a runtime with no verified structured result is refused for schema steps', () => {
    assert.match(structuredRefusal('Kiro Crew', { }) ?? '', /Kiro Crew has no verified way/);
    assert.doesNotMatch(structuredRefusal('Crew', { }) ?? '', /Claude|Codex|Kiro/);
    assert.equal(structuredRefusal('Pi', new PiRuntime({} as any).capabilities), null);
    assert.equal(structuredRefusal('Kiro', { structuredOutput: 'tool' }), null);
    assert.equal(structuredRefusal('Codex', { structuredOutput: 'native' }), null);
  });

  test('the refusal names the runtimes that can take a schema step, or says so generically', () => {
    assert.match(structuredRefusal('Crew', {}, ['Claude', 'Pi']) ?? '', /a role on Claude or Pi, or leave/);
    assert.match(structuredRefusal('Crew', {}, ['Claude', 'Codex', 'Pi']) ?? '', /a role on Claude, Codex or Pi, or leave/);
    assert.match(structuredRefusal('Crew', {}, ['Pi']) ?? '', /a role on Pi, or leave/);
    assert.match(structuredRefusal('Crew', {}, []) ?? '', /a role on a runtime that supports schema steps, or leave/);
    assert.equal(structuredRefusal('Pi', { structuredOutput: 'tool' }, ['Claude']), null);
  });

  test('a schema with $id checks again and again: the same object, and each new copy', () => {
    for (const schema of [WITH_ID, WITH_ID, JSON.parse(JSON.stringify(WITH_ID)), JSON.parse(JSON.stringify(WITH_ID))]) {
      const checked = checkStepSchema(schema);
      assert.ok(checked.ok, JSON.stringify(!checked.ok && checked.message));
      assert.equal(checked.validate({ verdict: 'APPROVED' }), true);
      assert.equal(checked.validate({ verdict: 'maybe' }), false);
    }
  });
});

// ---------------------------------------------------------------------------
// runtimeRunExecutor.ts: an Agent Run of a schema step
// ---------------------------------------------------------------------------

type Turn = (session: ScriptedSession, text: string) => NormalizedEvent[];

class ScriptedSession implements AgentSession {
  id = 'attempt-1'; runtimeId = 'pi'; owner: RuntimeSessionOwner = runOwner('run-1', 'attempt-1');
  runtimeProfileHash: string | null = null; nativeSessionId: string | null = null;
  readonly sent: string[] = [];
  constructor(private readonly turns: Turn[]) {}
  getHistory() { return []; }
  getPendingAssistant() { return undefined; }
  async *send(text: string): AsyncGenerator<NormalizedEvent, void, unknown> {
    this.sent.push(text);
    const turn = this.turns[Math.min(this.sent.length, this.turns.length) - 1];
    for (const event of turn(this, text)) yield event;
  }
  async cancel() {}
}

class StructuredRuntime implements AgentRuntime {
  readonly descriptor = UNKNOWN_RUNTIME_DESCRIPTOR;
  id = 'pi'; label = 'Fake';
  capabilities: AgentRuntime['capabilities'];
  options: NewAgentSessionOptions | null = null;
  constructor(readonly session: ScriptedSession, structuredOutput: 'native' | 'tool' | undefined) {
    this.capabilities = { modes: false, permissions: true, models: true, providerModels: true, reasoning: true, supportedReasoningLevels: ['medium'],
      apiKeys: true, warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false, ...(structuredOutput ? { structuredOutput } : {}) };
  }
  async warm() {}
  async newSession(options: NewAgentSessionOptions) { this.options = options; this.session.runtimeProfileHash = options.profileHash ?? null; return this.session; }
  releaseSession() {}
  async shutdown() {}
}

function stepSpec(workflow = true): AgentRunSpec {
  const definition: EffectiveAgentDefinitionV1 = {
    version: 1, name: 'Review', description: 'A step', instructions: 'Read only: do not change files.',
    runtimeProfile: { version: 1, runtimeId: 'pi', providerId: 'provider', modelId: 'model', reasoning: 'medium' },
    fallbackChain: [], capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 0, maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1 },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
  };
  return {
    runId: 'run-1', attemptId: 'attempt-1', workspaceId: 'workspace-1', ownerUserId: 'owner-1', task: 'Review the plan',
    effectiveDefinition: definition, contextManifest: { version: 1, entries: [], assembledAt: 0, estimatedChars: 0 },
    expectedResult: { version: 1, format: 'json', jsonSchema: VERDICT },
    executionEnvironment: { version: 1, kind: 'shared_workspace', access: 'read_only', cwd: '/tmp', sourceWorkspaceId: 'workspace-1', snapshotHash: 'd'.repeat(64), createdAt: 1 },
    recoveryEnvelope: null,
    ...(workflow ? { workflowRunId: RUN.runId } : {}),
  };
}

const end = (structuredOutput?: unknown): NormalizedEvent => ({ kind: 'turn_end', stopReason: 'end_turn', ...(structuredOutput !== undefined ? { structuredOutput } : {}) });
const say = (text: string): NormalizedEvent => ({ kind: 'chunk', text });

async function runStep(runtime: StructuredRuntime, spec = stepSpec()) {
  const registry = new RuntimeRunAdapterRegistry([new PiRunAdapter()]);
  const handle = await new RuntimeRunExecutor({ resolveRuntime: () => runtime, registry }).start(spec, async () => {});
  return handle.completion;
}

describe('an Agent Run of a schema step', () => {
  test('native: the session gets the schema as outputSchema and no submit_result; turn_end\'s value is the Result Bundle\'s', async () => {
    const session = new ScriptedSession([() => [say('Checked.'), end({ verdict: 'APPROVED' })]]);
    const runtime = new StructuredRuntime(session, 'native');
    const outcome = await runStep(runtime);
    assert.equal(outcome.status, 'completed');
    assert.deepEqual((outcome as { resultBundle: { structuredResult?: unknown } }).resultBundle.structuredResult, { verdict: 'APPROVED' });
    assert.deepEqual(runtime.options?.outputSchema, VERDICT);
    assert.equal(runtime.options?.toolProfile?.allowedToolNames?.includes(SUBMIT_RESULT_TOOL), false);
    assert.match(runtime.options?.bootstrapInstructions ?? '', /a step of a Michi workflow.*Your final answer is the result/s);
  });

  test('native: an answer that does not match is asked again in a new turn of the same Run', async () => {
    const session = new ScriptedSession([() => [end({ verdict: 'LGTM' })], () => [end({ verdict: 'CHANGES_REQUESTED', findings: ['no tests'] })]]);
    const outcome = await runStep(new StructuredRuntime(session, 'native'));
    assert.equal(session.sent.length, 2);
    assert.match(session.sent[1], /does not match the schema.*Answer again with only the JSON object/s);
    assert.deepEqual((outcome as { resultBundle: { structuredResult?: unknown } }).resultBundle.structuredResult, { verdict: 'CHANGES_REQUESTED', findings: ['no tests'] });
  });

  test('tool: the Attempt\'s session lists submit_result, which takes the value while it lives', async () => {
    let answer: unknown;
    const session = new ScriptedSession([() => {
      answer = runResultSlots.get('attempt-1')?.submit({ verdict: 'APPROVED' });
      return [say('Handed in.'), end()];
    }]);
    const runtime = new StructuredRuntime(session, 'tool');
    const outcome = await runStep(runtime);
    assert.deepEqual(answer, { accepted: true });
    assert.equal(runtime.options?.toolProfile?.allowedToolNames?.includes(SUBMIT_RESULT_TOOL), true);
    assert.match(runtime.options?.bootstrapInstructions ?? '', /call submit_result once/);
    assert.equal(runtime.options?.outputSchema, undefined);
    assert.deepEqual((outcome as { resultBundle: { structuredResult?: unknown } }).resultBundle.structuredResult, { verdict: 'APPROVED' });
    assert.equal(runResultSlots.get('attempt-1'), undefined, 'the slot closes with the session');
    const broker = runtime.options!.permissionBroker!;
    assert.equal(await broker.requestPermission({ owner: runOwner('run-1', 'attempt-1'), ownerUserId: 'owner-1', workspaceId: 'workspace-1', toolName: SUBMIT_RESULT_TOOL, input: {} }), 'allow_once');
  });

  test('tool: a Run that never hands it in is asked twice more, then its bundle says why it failed', async () => {
    const session = new ScriptedSession([() => [say('Done, I think.'), end()]]);
    const outcome = await runStep(new StructuredRuntime(session, 'tool'));
    assert.equal(session.sent.length, 1 + STRUCTURED_RESULT_RETRIES);
    for (const text of session.sent.slice(1)) assert.match(text, /You did not call submit_result\. Call submit_result now/);
    const bundle = (outcome as { resultBundle: { status: string; structuredResult?: unknown; handoff: { unresolvedIssues: string } } }).resultBundle;
    assert.equal(bundle.status, 'failed');
    assert.equal(bundle.structuredResult, undefined);
    assert.match(bundle.handoff.unresolvedIssues, /did not hand back a result matching its schema/);
  });

  test('a runtime with no verified structured result fails the Attempt before any session; a Run of no workflow is as before', async () => {
    const unverified = new StructuredRuntime(new ScriptedSession([() => [end()]]), undefined);
    const outcome = await runStep(unverified);
    assert.equal(outcome.status, 'failed');
    assert.equal((outcome as { error: { code: string } }).error.code, 'structured_result_unavailable');
    assert.equal(unverified.options, null);

    const plain = new StructuredRuntime(new ScriptedSession([() => [say('ok'), end()]]), 'tool');
    await runStep(plain, stepSpec(false));
    assert.equal(plain.options?.toolProfile?.allowedToolNames?.includes(SUBMIT_RESULT_TOOL), false);
    assert.match(plain.options?.bootstrapInstructions ?? '', /submit_agent_result/);
  });
});

// ---------------------------------------------------------------------------
// executors/runExecutor.ts
// ---------------------------------------------------------------------------

class FakeAgentRuns implements WorkflowAgentRunsPort {
  readonly spawned: SpawnCoordinatedRunInput[] = [];
  readonly cancelled: string[] = [];
  readonly runs = new Map<string, Partial<AgentRunDtoV1>>();
  private readonly listeners = new Map<string, Set<(event: AgentRunEventV1) => void>>();
  /** What a started Run ends with; null keeps it running until finish(). */
  finishWith: ((input: SpawnCoordinatedRunInput) => Partial<AgentRunDtoV1> | null) = () => ({ status: AgentRunStatus.Completed, resultBundle: bundle('done') });

  async spawn(input: SpawnCoordinatedRunInput): Promise<AgentRunDtoV1> {
    this.spawned.push(input);
    const id = `run-${this.spawned.length}`;
    this.runs.set(id, { id, status: AgentRunStatus.Queued, resultBundle: null });
    return this.runs.get(id) as AgentRunDtoV1;
  }

  start(_ownerUserId: string, runId: string): void {
    const input = this.spawned[Number(runId.slice(4)) - 1];
    this.update(runId, { status: AgentRunStatus.Running });
    const ending = this.finishWith(input);
    if (ending) setImmediate(() => this.update(runId, ending));
  }

  finish(runId: string, patch: Partial<AgentRunDtoV1>): void {
    this.update(runId, patch);
  }

  update(runId: string, patch: Partial<AgentRunDtoV1>): void {
    this.runs.set(runId, { ...this.runs.get(runId), ...patch });
    this.emit(runId, AgentRunEventType.RunStatusChanged, {});
  }

  emit(runId: string, type: AgentRunEventType, payload: object): void {
    for (const listener of this.listeners.get(runId) ?? []) listener({ version: 1, runId, seq: 0, attemptId: null, type, payload: payload as never, createdAt: 0 });
  }

  get(_ownerUserId: string, runId: string): AgentRunDtoV1 | null {
    return (this.runs.get(runId) ?? null) as AgentRunDtoV1 | null;
  }

  async cancel(_ownerUserId: string, runId: string): Promise<unknown> {
    this.cancelled.push(runId);
    this.update(runId, { status: AgentRunStatus.Cancelled });
    return true;
  }

  subscribe(runId: string, listener: (event: AgentRunEventV1) => void): () => void {
    let set = this.listeners.get(runId);
    if (!set) this.listeners.set(runId, (set = new Set()));
    set.add(listener);
    return () => { set.delete(listener); };
  }

  stopReason(): string | null {
    return 'runtime_terminal: the model refused';
  }

  defaultCapabilities() {
    return { version: 1 as const, entries: [] };
  }
}

function bundle(conclusion: string, extra: Record<string, unknown> = {}) {
  return {
    version: 1 as const, status: 'completed' as const, source: 'inferred' as const,
    handoff: { conclusion, artifactsOrChanges: '', unresolvedIssues: '' }, artifacts: [], resourceMutations: [], externalActions: [],
    usage: { inputTokens: 30, outputTokens: 12 }, ...extra,
  };
}

function runExecutor(port: FakeAgentRuns | null, opts: { concurrency?: number; lock?: CheckoutWriteLock } = {}) {
  return new RunExecutor({ agentRuns: () => port, concurrency: () => opts.concurrency ?? 8, writeLock: opts.lock ?? new CheckoutWriteLock() });
}

describe('agent() as an Agent Run', () => {
  test('a writing role\'s Run: a worktree, the workflow\'s run and effect key, its schema, no notice, anchored to the chat\'s turn', async () => {
    const port = new FakeAgentRuns();
    port.finishWith = () => ({ status: AgentRunStatus.Completed, resultBundle: bundle('ok', { structuredResult: { verdict: 'APPROVED' } }) });
    const { ctx, progress } = context({ runtime: 'codex', model: 'gpt', access: 'write' });
    const outcome = await runExecutor(port).run(ctx, { prompt: 'Fix it', schema: VERDICT, isolation: null, timeoutMin: null });
    assert.deepEqual(outcome, { status: 'completed', value: { verdict: 'APPROVED' }, usage: { totalTokens: 42 } });
    const [input] = port.spawned;
    assert.deepEqual(input.environment, { version: 1, kind: 'git_worktree' });
    assert.deepEqual(input.workflow, { runId: RUN.runId, effectKey: ctx.key });
    assert.deepEqual(input.expectedResult, { version: 1, format: 'json', jsonSchema: VERDICT });
    assert.equal(input.completionMode, 'detach');
    assert.equal(input.invocationMode, 'delegated');
    assert.deepEqual([input.parentNodeId, input.parentTurnId, input.parentMessageId], [CALLER, 'turn-caller', 'm-caller']);
    assert.equal(input.ephemeralDefinition?.runtimeProfile.runtimeId, 'codex');
    assert.match(input.ephemeralDefinition?.instructions ?? '', /git worktree/);
    assert.equal(input.task, 'Fix it');
    assert.match(input.operationId, /^workflow-wfr_0+1-[0-9a-f]{32}$/);
    assert.deepEqual(progress[0], { agentRunId: 'run-1' });
  });

  test('without a schema the value is the Run\'s final text; a failed Run fails the step with why', async () => {
    const port = new FakeAgentRuns();
    const read = await runExecutor(port).run(context({ runtime: 'claude' }).ctx, { prompt: 'Read it', schema: null, isolation: null, timeoutMin: null });
    assert.deepEqual(read, { status: 'completed', value: 'done', usage: { totalTokens: 42 } });
    assert.deepEqual(port.spawned[0].environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
    assert.match(port.spawned[0].ephemeralDefinition?.instructions ?? '', /Read only/);

    port.finishWith = () => ({ status: AgentRunStatus.Failed, resultBundle: null });
    const failed = await runExecutor(port).run(context({ runtime: 'claude' }).ctx, { prompt: 'Read it', schema: null, isolation: null, timeoutMin: null });
    assert.deepEqual(failed, { status: 'failed', error: 'runtime_terminal: the model refused' });

    port.finishWith = () => ({ status: AgentRunStatus.Completed, resultBundle: bundle('ok', { status: 'failed', handoff: { conclusion: 'ok', artifactsOrChanges: '', unresolvedIssues: 'The step did not hand back a result matching its schema after 2 retries' } }) });
    const noResult = await runExecutor(port).run(context({ runtime: 'claude' }).ctx, { prompt: 'Check', schema: VERDICT, isolation: null, timeoutMin: null });
    assert.equal(noResult.status, 'failed');
    assert.match((noResult as { error: string }).error, /after 2 retries/);
  });

  test('stopping the step cancels its Run; a step taken up after a restart follows its Run and spawns none', async () => {
    const port = new FakeAgentRuns();
    port.finishWith = () => null;
    const abort = new AbortController();
    const { ctx, progress } = context({ runtime: 'codex' }, { signal: abort.signal });
    const pending = runExecutor(port).run(ctx, { prompt: 'Long', schema: null, isolation: null, timeoutMin: null });
    await until(() => port.spawned.length === 1, 'the spawn');
    port.emit('run-1', AgentRunEventType.Usage, { inputTokens: 5, outputTokens: 5 });
    port.emit('run-1', AgentRunEventType.ToolCall, { title: 'Read notes.md' });
    abort.abort();
    assert.deepEqual(await pending, { status: 'cancelled', error: 'cancelled' });
    assert.deepEqual(port.cancelled, ['run-1']);
    assert.ok(progress.some((update) => update.usage?.totalTokens === 10));
    assert.ok(progress.some((update) => update.currentTool === 'Read notes.md'));

    const attached = new FakeAgentRuns();
    attached.runs.set('run-7', { id: 'run-7', status: AgentRunStatus.Completed, resultBundle: bundle('from before') });
    const { ctx: again } = context({ runtime: 'codex' }, { attach: { agentRunId: 'run-7', threadNodeId: null, turnId: null, startedAt: 1 } });
    assert.deepEqual(await runExecutor(attached).run(again, { prompt: 'Long', schema: null, isolation: null, timeoutMin: null }),
      { status: 'completed', value: 'from before', usage: { totalTokens: 42 } });
    assert.equal(attached.spawned.length, 0);
  });

  test('a Run waiting on the user says so; one past its timeout is cancelled', async () => {
    // The step's timer does not hold the process open (unref): this test does.
    const keepAlive = setInterval(() => {}, 1_000);
    const port = new FakeAgentRuns();
    port.finishWith = () => null;
    const { ctx, progress } = context({ runtime: 'codex' });
    const pending = runExecutor(port).run(ctx, { prompt: 'Ask', schema: null, isolation: null, timeoutMin: 0.0005 });
    await until(() => port.spawned.length === 1, 'the spawn');
    port.update('run-1', { status: AgentRunStatus.Waiting });
    await until(() => progress.some((update) => update.needsInput === true), 'needs input');
    const outcome = await pending;
    clearInterval(keepAlive);
    assert.equal(outcome.status, 'failed');
    assert.match((outcome as { error: string }).error, /did not finish within/);
    assert.deepEqual(port.cancelled, ['run-1']);
  });

  test('the run\'s Runs go `concurrency` at a time; writers without a worktree write in the checkout one at a time', async () => {
    const port = new FakeAgentRuns();
    port.finishWith = () => null;
    const executor = runExecutor(port, { concurrency: 1 });
    const first = executor.run(context({ runtime: 'codex' }, { key: 'a' }).ctx, { prompt: 'A', schema: null, isolation: null, timeoutMin: null });
    const second = executor.run(context({ runtime: 'codex' }, { key: 'b' }).ctx, { prompt: 'B', schema: null, isolation: null, timeoutMin: null });
    await until(() => port.spawned.length === 1, 'the first spawn');
    await tick();
    assert.equal(port.spawned.length, 1, 'the second waits for a slot');
    port.finish('run-1', { status: AgentRunStatus.Completed, resultBundle: bundle('A') });
    await until(() => port.spawned.length === 2, 'the second spawn');
    port.finish('run-2', { status: AgentRunStatus.Completed, resultBundle: bundle('B') });
    assert.deepEqual([(await first).status, (await second).status], ['completed', 'completed']);

    const writes = new FakeAgentRuns();
    writes.finishWith = () => null;
    const inCheckout = runExecutor(writes);
    const one = inCheckout.run(context({ runtime: 'codex', access: 'write', isolation: 'none' }, { key: 'w1' }).ctx, { prompt: 'W1', schema: null, isolation: null, timeoutMin: null });
    const two = inCheckout.run(context({ runtime: 'codex', access: 'write' }, { key: 'w2' }).ctx, { prompt: 'W2', schema: null, isolation: 'none', timeoutMin: null });
    const three = inCheckout.run(context({ runtime: 'codex', access: 'write' }, { key: 'w3' }).ctx, { prompt: 'W3', schema: null, isolation: null, timeoutMin: null });
    await until(() => writes.spawned.length === 2, 'the first writer and the worktree');
    const runOf = (task: string) => `run-${writes.spawned.findIndex((input) => input.task === task) + 1}`;
    assert.deepEqual(writes.spawned.map((input) => [input.task, input.environment]).sort(), [
      ['W1', { version: 1, kind: 'shared_workspace', access: 'read_write' }],
      ['W3', { version: 1, kind: 'git_worktree' }],
    ]);
    writes.finish(runOf('W1'), { status: AgentRunStatus.Completed, resultBundle: bundle('W1') });
    await until(() => writes.spawned.length === 3, 'the second writer');
    assert.equal(writes.spawned[2].task, 'W2');
    writes.finish(runOf('W3'), { status: AgentRunStatus.Completed, resultBundle: bundle('W3') });
    writes.finish(runOf('W2'), { status: AgentRunStatus.Completed, resultBundle: bundle('W2') });
    assert.deepEqual(await Promise.all([one, two, three]).then((all) => all.map((outcome) => outcome.status)), ['completed', 'completed', 'completed']);
  });

  test('Agent Runs off, or a schema that is no object schema, fail the step before any Run', async () => {
    assert.match((await runExecutor(null).run(context({ runtime: 'codex' }).ctx, { prompt: 'x', schema: null, isolation: null, timeoutMin: null }) as { error: string }).error,
      /Agent Runs are off/);
    const port = new FakeAgentRuns();
    const outcome = await runExecutor(port).run(context({ runtime: 'codex' }).ctx, { prompt: 'x', schema: { type: 'string' }, isolation: null, timeoutMin: null });
    assert.match((outcome as { error: string }).error, /^agent\(\): schema must describe an object/);
    assert.equal(port.spawned.length, 0);
  });

  test('a schema with $id: agent() checks it, its Run checks the copy the database hands back, and the next step does both again', async () => {
    for (const round of [1, 2]) {
      const port = new FakeAgentRuns();
      port.finishWith = () => null;
      const pending = runExecutor(port).run(context({ runtime: 'codex' }, { key: `agent|rev|id|${round}` }).ctx,
        { prompt: 'Check', schema: JSON.parse(JSON.stringify(WITH_ID)), isolation: null, timeoutMin: null });
      await until(() => port.spawned.length === 1, 'the spawn');
      // The Attempt's spec as agentRunsRepository reads it back: a new copy of the schema.
      const spec: AgentRunSpec = { ...stepSpec(), expectedResult: JSON.parse(JSON.stringify(port.spawned[0].expectedResult)) };
      const attempt = await runStep(new StructuredRuntime(new ScriptedSession([() => [end({ verdict: 'APPROVED' })]]), 'native'), spec);
      assert.equal(attempt.status, 'completed', JSON.stringify(attempt));
      port.finish('run-1', { status: AgentRunStatus.Completed, resultBundle: (attempt as { resultBundle: AgentRunDtoV1['resultBundle'] }).resultBundle });
      const outcome = await pending;
      assert.equal(outcome.status, 'completed', `round ${round}: ${JSON.stringify(outcome)}`);
      assert.deepEqual((outcome as { value: unknown }).value, { verdict: 'APPROVED' });
    }
  });

  test('a call\'s isolation holds only within its role: a worktree rule\'s role keeps its worktree; any other writer may pick', async () => {
    const port = new FakeAgentRuns();
    const fixer = { taskClass: 'implement', access: 'write' };
    await runExecutor(port).run(context(fixer, { key: 'f', policy: POLICY }).ctx, { prompt: 'Fixer', schema: null, isolation: 'none', timeoutMin: null });
    await runExecutor(port).run(context({ runtime: 'codex', access: 'write', isolation: 'none' }, { key: 'p' }).ctx,
      { prompt: 'In place', schema: null, isolation: 'worktree', timeoutMin: null });
    await runExecutor(port).run(context({ runtime: 'codex', access: 'write' }, { key: 'a' }).ctx, { prompt: 'Any', schema: null, isolation: 'none', timeoutMin: null });
    await runExecutor(port).run(context({ runtime: 'codex' }, { key: 'r' }).ctx, { prompt: 'Reads', schema: null, isolation: 'worktree', timeoutMin: null });
    assert.deepEqual(port.spawned.map((input) => [input.task, input.environment]), [
      ['Fixer', { version: 1, kind: 'git_worktree' }],
      ['In place', { version: 1, kind: 'git_worktree' }],
      ['Any', { version: 1, kind: 'shared_workspace', access: 'read_write' }],
      ['Reads', { version: 1, kind: 'shared_workspace', access: 'read_only' }],
    ]);
  });
});

// ---------------------------------------------------------------------------
// executors/threadExecutor.ts
// ---------------------------------------------------------------------------

interface StartedTurnCall { nodeId: string; turnId: string; text: string; metadata: unknown; opened: boolean }

function threadHarness(onTurn: (call: StartedTurnCall) => void = () => {}) {
  const children: Array<Record<string, unknown>> = [];
  const turns: StartedTurnCall[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const settled: Array<[string, string]> = [];
  const cancels: Array<[string, string]> = [];
  const session = { id: 'n-child-1', runtimeId: 'kiro' } as unknown as AgentSession;
  let ids = 0;
  let turnHold: Promise<void> = Promise.resolve();
  // A busy branch: ensureSession refuses it with ParentSessionBusyError, and whenFree waits until free() or the signal aborts.
  let busy: { freed: Promise<void>; free: () => void } | null = null;
  const waits: Array<{ nodeId: string; signal?: AbortSignal; result?: string }> = [];
  // prepareForShutdown: whenFree answers 'shutdown' and isShuttingDown turns true.
  let shuttingDown = false;
  let shutDown!: () => void;
  const shutdown = new Promise<'shutdown'>((resolve) => { shutDown = () => { shuttingDown = true; resolve('shutdown'); }; });
  const deps: ThreadExecutorDeps = {
    threadRefusal: () => null,
    worktreeCwd: () => null,
    createChild: async (input) => {
      children.push(input as unknown as Record<string, unknown>);
      return { childNodeId: input.childNodeId, session, forkKind: 'fresh', release: () => {} };
    },
    turnDeps: {
      startTurn: async (args) => {
        const call = { nodeId: args.nodeId, turnId: args.turnId!, text: args.text, metadata: args.userMetadata, opened: false };
        turns.push(call);
        onTurn(call);
        return { turnId: args.turnId!, assistantId: `a-${args.turnId}`, done: turnHold, existing: false };
      },
      ensureSession: async () => {
        if (busy) throw new ParentSessionBusyError();
        return session;
      },
      serialOpen: (fn) => fn(),
      hasLiveSession: () => true,
      acquireRestoreLock: async () => () => {},
      requestedTurnStatus: () => 'completed',
      turnError: () => null,
      whenFree: async (nodeId, signal) => {
        const wait: (typeof waits)[number] = { nodeId, ...(signal ? { signal } : {}) };
        waits.push(wait);
        const aborted = new Promise<'aborted'>((resolve) => {
          if (signal?.aborted) resolve('aborted');
          signal?.addEventListener('abort', () => resolve('aborted'), { once: true });
        });
        wait.result = await Promise.race([busy ? busy.freed.then(() => 'free' as const) : Promise.resolve('free' as const), aborted, shutdown]);
        return wait.result as 'free' | 'aborted' | 'shutdown';
      },
    },
    store: {
      recordTurn: (turn) => { recorded.push(turn as unknown as Record<string, unknown>); },
      settleTurn: (turnId, outcome) => { settled.push([turnId, outcome]); },
      readAnswer: (_nodeId, turnId) => ({ messageId: `a-${turnId}`, content: `answer of ${turnId}`, totalTokens: 7 }),
      askMessageIdFor: () => 'm-ask',
    },
    cancelTurn: (nodeId, turnId) => { cancels.push([nodeId, turnId]); },
    isShuttingDown: () => shuttingDown,
    childAvailable: (nodeId) => nodeId.startsWith('n-'),
    threadOf: () => null,
    permissionOf: () => ({ mode: 'trust', approveForMe: false }),
    titleOf: () => 'Caller chat',
    runtimeLabel: (id) => (id === 'kiro' ? 'Kiro' : id),
    writeLock: new CheckoutWriteLock(),
    newId: () => `id${++ids}`,
  };
  return {
    executor: new ThreadExecutor(deps), deps, children, turns, recorded, settled, cancels, waits,
    hold: (promise: Promise<void>) => { turnHold = promise; },
    shutDown: () => shutDown(),
    /** The branch's chat is not free until the returned function is called. */
    busy: () => {
      let resolve!: () => void;
      const freed = new Promise<void>((done) => { resolve = done; });
      busy = { freed, free: () => { busy = null; resolve(); } };
      return busy.free;
    },
  };
}

describe('say() as a turn in the role\'s branch thread', () => {
  test('a workflow role without a tier requests standard for its child', async () => {
    const h = threadHarness();
    await h.executor.say(context({ runtime: 'codex', executor: 'thread' }).ctx, { prompt: 'Read it', schema: null, timeoutMin: null });
    assert.equal(h.children[0].serviceTier, null);
  });

  test('the first say() makes the role\'s branch, the next one speaks in it; each turn is a recorded step turn', async (t) => {
    const h = threadHarness();
    const ensure = t.mock.method(h.deps.turnDeps, 'ensureSession');
    const author = { runtime: 'kiro', model: 'claude-sonnet-5', tier: 'ultrafast', executor: 'thread', context: 'fork' };
    const first = await h.executor.say(context(author, { roleName: 'author', key: 'say|author|1|0' }).ctx, { prompt: 'Draft it', schema: null, timeoutMin: null });
    assert.deepEqual(first, { status: 'completed', value: `answer of ${h.turns[0].turnId}`, usage: { totalTokens: 7 } });
    assert.equal(h.children.length, 1);
    const child = h.children[0];
    assert.equal(child.serviceTier, 'ultrafast');
    assert.equal(child.callerNodeId, CALLER);
    assert.equal(child.runId, RUN.runId);
    assert.equal(child.permissionMode, 'trust');
    assert.equal(child.context, 'fork');
    assert.equal(child.askMessageId, 'm-ask');
    assert.equal((child.choice as { runtimeId: string }).runtimeId, 'kiro');
    assert.equal(child.title, 'author · Kiro');
    assert.equal(child.access, 'read-only', 'a read-only role\'s branch keeps only Michi\'s MCP server');
    const { ctx: second, progress } = context(author, { roleName: 'author', key: 'say|author|2|0' });
    await h.executor.say(second, { prompt: 'Revise it', schema: null, timeoutMin: null });
    assert.equal(h.children.length, 1, 'the same thread');
    assert.deepEqual(ensure.mock.calls.map(call => call.arguments[0].hostMcpOnly), [true]);
    assert.deepEqual(h.turns.map((turn) => turn.nodeId), [child.childNodeId, child.childNodeId]);
    assert.ok(progress.some((update) => update.threadNodeId === child.childNodeId));
    assert.ok(h.turns.every((turn) => turn.turnId.startsWith('mm-wf-')), 'turnGuard reads only mm- turns');
    assert.deepEqual(h.recorded.map((turn) => [turn.threadKey, turn.role, turn.runId]), [['author', 'answer', RUN.runId], ['author', 'answer', RUN.runId]]);
    assert.deepEqual(h.settled.map(([, outcome]) => outcome), ['completed', 'completed']);
    assert.deepEqual((h.turns[0].metadata as { threadMessage: { fromNodeId: string; plan: Record<string, unknown> } }).threadMessage.plan,
      { runId: RUN.runId, step: 'step', stepId: 'author', laneKey: 'author', laneLabel: 'codex round 1', access: 'read-only', attempt: 1 });
  });

  test('with a schema the turn hands its result in by submit_result; missing it asks again, at most twice', async () => {
    const ok = threadHarness((call) => {
      assert.match(call.text, /call submit_result once/);
      threadResultSlots.get(call.nodeId)?.submit({ value: undefined });
      threadResultSlots.get(call.nodeId)?.submit({ verdict: 'APPROVED' });
    });
    const outcome = await ok.executor.say(context({ runtime: 'kiro', executor: 'thread' }, { roleName: 'rev' }).ctx, { prompt: 'Review', schema: VERDICT, timeoutMin: null });
    assert.deepEqual(outcome, { status: 'completed', value: { verdict: 'APPROVED' }, usage: { totalTokens: 7 } });
    assert.equal(threadResultSlots.get(ok.turns[0].nodeId), undefined, 'the slot closes with the step');

    const never = threadHarness();
    const failed = await never.executor.say(context({ runtime: 'kiro', executor: 'thread' }, { roleName: 'rev' }).ctx, { prompt: 'Review', schema: VERDICT, timeoutMin: null });
    assert.equal(failed.status, 'failed');
    assert.match((failed as { error: string }).error, /after 2 retries/);
    assert.equal(never.turns.length, 1 + STRUCTURED_RESULT_RETRIES);
    assert.match(never.turns[1].text, /You did not call submit_result/);
  });

  test('isolated writers overlap while two writers falling back to the checkout take turns', async () => {
    const h = threadHarness();
    h.deps.worktreeCwd = (nodeId) => h.children.some((child) => child.childNodeId === nodeId
      && child.isolation === 'worktree' && String(child.title).startsWith('isolated')) ? `/worktrees/${nodeId}` : null;
    let finish!: () => void;
    h.hold(new Promise<void>((resolve) => { finish = resolve; }));
    const abort = new AbortController();
    const writes = ['isolated1', 'isolated2', 'fallback1', 'stopped', 'fallback2'].map((roleName) =>
      h.executor.say(context({ runtime: 'codex', executor: 'thread', access: 'write', isolation: 'worktree' },
        { roleName, signal: roleName === 'stopped' ? abort.signal : undefined }).ctx,
        { prompt: roleName, schema: null, timeoutMin: null }));
    try {
      await until(() => h.turns.length >= 3, 'two isolated writers and the first fallback');
      await tick();
      assert.deepEqual(h.turns.map((turn) => turn.text).sort(), ['fallback1', 'isolated1', 'isolated2']);
      abort.abort();
      assert.equal((await writes[3]).status, 'cancelled');
    } finally {
      finish();
      await Promise.all(writes);
    }
    assert.equal(h.turns.at(-1)?.text, 'fallback2');
  });

  test('says of one role wait for each other, a writing role waits for the checkout, and stopping the step stops its turn', async () => {
    let releaseFirst!: () => void;
    const h = threadHarness();
    h.hold(new Promise<void>((resolve) => { releaseFirst = resolve; }));
    const spec = { runtime: 'kiro', executor: 'thread', access: 'write' };
    const one = h.executor.say(context(spec, { roleName: 'author', key: 'k1' }).ctx, { prompt: 'One', schema: null, timeoutMin: null });
    const two = h.executor.say(context(spec, { roleName: 'author', key: 'k2' }).ctx, { prompt: 'Two', schema: null, timeoutMin: null });
    const other = h.executor.say(context(spec, { roleName: 'editor', key: 'k3' }).ctx, { prompt: 'Other', schema: null, timeoutMin: null });
    await until(() => h.turns.length === 1, 'the first turn');
    await tick();
    assert.deepEqual(h.turns.map((turn) => turn.text), ['One'], 'the same role and the other writer both wait');
    h.hold(Promise.resolve());
    releaseFirst();
    await Promise.all([one, two, other]);
    assert.deepEqual(h.turns.map((turn) => turn.text).sort(), ['One', 'Other', 'Two']);

    const stop = threadHarness();
    stop.hold(new Promise<void>(() => {}));
    const abort = new AbortController();
    const pending = stop.executor.say(context({ runtime: 'kiro', executor: 'thread' }, { roleName: 'rev', signal: abort.signal }).ctx, { prompt: 'Long', schema: null, timeoutMin: null });
    await until(() => stop.turns.length === 1, 'the turn');
    abort.abort();
    await until(() => stop.cancels.length === 1, 'the cancel');
    assert.deepEqual(stop.cancels, [[stop.turns[0].nodeId, stop.turns[0].turnId]]);
    void pending;
  });

  test('a say() whose branch is busy waits for it, past ten minutes, then starts its turn once', async (t) => {
    const h = threadHarness();
    const spec = { runtime: 'kiro', executor: 'thread' };
    await h.executor.say(context(spec, { roleName: 'author', key: 'k1' }).ctx, { prompt: 'One', schema: null, timeoutMin: null });
    const free = h.busy();
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const pending = h.executor.say(context(spec, { roleName: 'author', key: 'k2' }).ctx, { prompt: 'Two', schema: null, timeoutMin: null });
    await settle();
    assert.equal(h.waits.length, 1, 'it waits on whenFree');
    t.mock.timers.tick(11 * 60_000);
    await settle();
    assert.deepEqual(h.turns.map((turn) => turn.text), ['One'], 'a busy branch is not a failure, however long it stays busy');
    assert.equal(h.waits.length, 1, 'one wait, no polling');
    free();
    const outcome = await pending;
    t.mock.timers.reset();
    assert.equal(outcome.status, 'completed');
    assert.deepEqual(h.turns.map((turn) => turn.text), ['One', 'Two']);
    assert.equal(h.waits[0].result, 'free');
  });

  test('a say() whose deadline passes while its branch is busy is timed out at the deadline, and a stop ends the wait', async (t) => {
    const h = threadHarness();
    const spec = { runtime: 'kiro', executor: 'thread' };
    await h.executor.say(context(spec, { roleName: 'author', key: 'k1' }).ctx, { prompt: 'One', schema: null, timeoutMin: null });
    h.busy();
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const pending = h.executor.say(context(spec, { roleName: 'author', key: 'k2' }).ctx, { prompt: 'Two', schema: null, timeoutMin: 15 });
    await settle();
    assert.equal(h.waits.length, 1);
    t.mock.timers.tick(15 * 60_000 - 1);
    await settle();
    assert.equal(h.waits[0].result, undefined, 'still waiting before the deadline');
    t.mock.timers.tick(1);
    const outcome = await pending;
    t.mock.timers.reset();
    assert.deepEqual([outcome.status, (outcome as { error?: string }).error], ['failed', 'The step did not finish within 15 min']);
    assert.equal(h.waits[0].result, 'aborted');
    assert.deepEqual(h.turns.map((turn) => turn.text), ['One'], 'no turn starts after the deadline');
    assert.deepEqual(h.settled.at(-1)?.[1], 'withdrawn');

    const abort = new AbortController();
    const stopped = h.executor.say(context(spec, { roleName: 'author', key: 'k3', signal: abort.signal }).ctx, { prompt: 'Three', schema: null, timeoutMin: null });
    await until(() => h.waits.length === 2, 'the second wait');
    abort.abort();
    const cancelled = await stopped;
    assert.deepEqual([cancelled.status, (cancelled as { error?: string }).error], ['cancelled', 'cancelled']);
    assert.equal(h.waits[1].result, 'aborted');
    assert.deepEqual(h.turns.map((turn) => turn.text), ['One']);
  });

  test('a say() waiting for its busy branch when Michi shuts down is left unsettled for the next process, not cancelled', async () => {
    const h = threadHarness();
    const spec = { runtime: 'kiro', executor: 'thread' };
    await h.executor.say(context(spec, { roleName: 'author', key: 'k1' }).ctx, { prompt: 'One', schema: null, timeoutMin: null });
    h.busy();
    let outcome: unknown = null;
    void h.executor.say(context(spec, { roleName: 'author', key: 'k2' }).ctx, { prompt: 'Two', schema: null, timeoutMin: null })
      .then((result) => { outcome = result; });
    await until(() => h.waits.length === 1, 'the wait');
    h.shutDown();
    await settle();
    assert.equal(h.waits[0].result, 'shutdown');
    assert.equal(outcome, null, 'the step does not settle as a Stop');
    assert.deepEqual(h.turns.map((turn) => turn.text), ['One']);
  });
});

// ---------------------------------------------------------------------------
// The MCP tool and the turn guard (database)
// ---------------------------------------------------------------------------

function registeredTools(slot: McpSlot): Record<string, { handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }> }> {
  return (buildMcpServerForSlot(slot) as unknown as { _registeredTools: Record<string, never> })._registeredTools;
}

describe('submit_result exists only inside a workflow step', () => {
  before(() => {
    setupDb();
    getDb().prepare(`INSERT INTO multi_model_runs (id, native_id, owner_user_id, workspace_id, caller_node_id, status, plan_json, state_json, created_at, updated_at)
      VALUES (?, 'wfs_1', ?, ?, ?, 'running', ?, '{"version":3}', 1, 1)`)
      .run(RUN.runId, OWNER, WORKSPACE, CALLER, JSON.stringify({ version: 3, kind: 'script', roles: { check: { access: 'write' } } }));
    getDb().prepare('UPDATE nodes SET multi_model_run_id = ? WHERE id = ?').run(RUN.runId, THREAD_NODE);
  });
  after(() => {
    scriptWorkflowsFeature.apply({});
    closeDb();
  });

  test('an Attempt lists it while its step\'s slot is open, and it checks the value', async () => {
    const registry = new McpSlotRegistry();
    const owner = runOwner('run-1', 'att-9');
    const slot = registry.create('att-9', '/tmp', OWNER, { owner } as never, { workspaceId: WORKSPACE });
    assert.equal(SUBMIT_RESULT_TOOL in registeredTools(slot), false);
    const checked = checkStepSchema(VERDICT);
    assert.ok(checked.ok);
    const step = openStepResult(checked.schema, checked.validate, 'tool');
    runResultSlots.open('att-9', step);
    try {
      const tool = registeredTools(slot)[SUBMIT_RESULT_TOOL];
      assert.ok(tool);
      const wrong = await tool.handler({ value: { verdict: 'maybe' } });
      assert.equal(wrong.isError, true);
      assert.match(wrong.content[0].text, /does not match/);
      const right = await tool.handler({ value: { verdict: 'APPROVED' } });
      assert.equal(right.content[0].text, 'Result accepted. End your turn.');
      assert.deepEqual(step.value, { verdict: 'APPROVED' });
    } finally {
      runResultSlots.close('att-9', step);
    }
    const hidden = registry.create('att-9', '/tmp', OWNER, { owner, exposedToolNames: new Set(['submit_agent_result']) } as never, { workspaceId: WORKSPACE });
    runResultSlots.open('att-9', step);
    assert.equal(SUBMIT_RESULT_TOOL in registeredTools(hidden), false, 'an allow-list without it hides it');
    runResultSlots.close('att-9', step);
  });

  test('a script workflow\'s branch lists it while Workflows is on; any other chat never does', async () => {
    const registry = new McpSlotRegistry();
    const branch = registry.create(THREAD_NODE, '/tmp', OWNER, { owner: chatOwner(THREAD_NODE) } as never, { nodeId: THREAD_NODE, workspaceId: WORKSPACE });
    const caller = registry.create(CALLER, '/tmp', OWNER, { owner: chatOwner(CALLER) } as never, { nodeId: CALLER, workspaceId: WORKSPACE });
    assert.equal(SUBMIT_RESULT_TOOL in registeredTools(branch), false, 'off: no chat lists it');
    scriptWorkflowsFeature.apply({ [AGENT_RUNS_PREF]: true });
    assert.equal(SUBMIT_RESULT_TOOL in registeredTools(caller), false);
    const tool = registeredTools(branch)[SUBMIT_RESULT_TOOL];
    assert.ok(tool);
    assert.match((await tool.handler({ value: { verdict: 'APPROVED' } })).content[0].text, /No workflow step here is asking for a result/);
    // Kiro's shared v3 catalog: any chat of the group may be a branch; the call runs against the bound slot.
    const group = registry.create(CALLER, '/tmp', OWNER, { owner: chatOwner(CALLER), sessionGroupCatalog: true } as never, { nodeId: CALLER, workspaceId: WORKSPACE });
    assert.equal(SUBMIT_RESULT_TOOL in registeredTools(group), true);
    scriptWorkflowsFeature.apply({});
    assert.equal(SUBMIT_RESULT_TOOL in registeredTools(group), false, 'off: not even the shared catalog');
  });

  test('a script thread step\'s turn runs under its role\'s lane, with the branch\'s mode as its autonomy', () => {
    const plan = (access: string) => JSON.stringify({ version: 3, kind: 'script', roles: { check: { access } } });
    getDb().prepare("UPDATE nodes SET permission_mode = 'trust' WHERE id = ?").run(THREAD_NODE);
    startWorkflowStep(THREAD_NODE, WORKSPACE, { planJson: plan('write'), stateJson: '{"version":3}' });
    assert.deepEqual({ ...turnGuard(THREAD_NODE).workflowStep, runId: null }, { access: 'write', autonomy: 'trust', runId: null, stepId: 'check' });
    startWorkflowStep(THREAD_NODE, WORKSPACE, { planJson: plan('read-only'), stateJson: '{"version":3}' });
    assert.equal(turnGuard(THREAD_NODE).workflowStep?.access, 'read-only');
    startWorkflowStep(THREAD_NODE, WORKSPACE, { planJson: JSON.stringify({ version: 3, kind: 'script', roles: {} }), stateJson: '{"version":3}' });
    assert.equal(turnGuard(THREAD_NODE).workflowStep?.access, 'read-only', 'a role it cannot read only reads');
  });

  test('a script thread step asks only where its chat would: the global setting, when on, is its autonomy', () => {
    const plan = JSON.stringify({ version: 3, kind: 'script', roles: { check: { access: 'read-only' } } });
    getDb().prepare("UPDATE nodes SET permission_mode = 'ask' WHERE id = ?").run(THREAD_NODE);
    try {
      writeChatPermissionSettings({ global: true, mode: 'yolo' });
      startWorkflowStep(THREAD_NODE, WORKSPACE, { planJson: plan, stateJson: '{"version":3}' });
      assert.equal(turnGuard(THREAD_NODE).workflowStep?.autonomy, 'yolo', 'global YOLO: the branch seeded with Ask runs as its chat does');
      writeChatPermissionSettings({ global: false, mode: 'yolo' });
      assert.equal(turnGuard(THREAD_NODE).workflowStep?.autonomy, 'ask', 'global off: the branch\'s own setting');
    } finally {
      writeChatPermissionSettings({ global: false, mode: 'ask' });
    }
  });

  test('a nested workflow()\'s thread step runs under its template role\'s lane (state.nestedRoles)', () => {
    getDb().prepare("UPDATE nodes SET permission_mode = 'trust' WHERE id = ?").run(THREAD_NODE);
    const nested = (stateJson: string, threadKey: string) => {
      const turnId = startWorkflowStep(THREAD_NODE, WORKSPACE, { planJson: JSON.stringify({ version: 3, kind: 'script', roles: { check: { access: 'read-only' } } }), stateJson });
      getDb().prepare('UPDATE multi_model_turns SET thread_key = ? WHERE turn_id = ?').run(threadKey, turnId);
      return turnGuard(THREAD_NODE).workflowStep;
    };
    const state = JSON.stringify({ version: 3, nestedRoles: { review: { check: { access: 'write' } } } });
    assert.deepEqual({ ...nested(state, 'review/check'), runId: null }, { access: 'write', autonomy: 'trust', runId: null, stepId: 'review/check' });
    assert.equal(nested(state, 'other/check')?.access, 'read-only', 'a template it has not resolved only reads');
    assert.equal(nested(JSON.stringify({ version: 3, nestedRoles: { review: { check: { access: 'read-only' } } } }), 'review/check')?.access, 'read-only');
    assert.equal(nested('{"version":3}', 'review/check')?.access, 'read-only', 'no nestedRoles: it only reads');
  });
});
