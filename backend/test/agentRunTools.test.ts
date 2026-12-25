import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import {
  AgentDefinitionStatus,
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunCompletionMode,
  AgentRunInvocationMode,
  AgentRunStatus,
  AgentRunWaitingReason,
  type AgentDefinitionDtoV1,
  type AgentPermissionPolicyV1,
  type AgentRunDtoV1,
  type AgentRunInteractionDtoV1,
  type AgentRunWatchDtoV1,
  type RunSummaryV1,
} from 'michi-shared';
import { createAgentRunToolBridge } from '../src/agents/runToolBridge';

const permission = (spawn: AgentPolicyDecision = AgentPolicyDecision.Allow): AgentPermissionPolicyV1 => ({
  version: 1,
  preset: 'custom',
  categories: { [AgentPolicyCategory.SpawnAgent]: spawn },
  maxDelegationDepth: 3,
  maxConcurrentRuns: 3,
  maxWallTimeMs: 60_000,
  maxAttempts: 2,
});

const definition = (overrides: Partial<AgentDefinitionDtoV1> = {}): AgentDefinitionDtoV1 => ({
  version: 1,
  id: 'agent-ready',
  ownerUserId: 'owner-a',
  scope: 'workspace',
  workspaceId: 'ws-a',
  name: 'Researcher',
  description: 'Researches one bounded topic.',
  instructions: 'Research the requested topic.',
  runtimeProfile: { version: 1, runtimeId: 'pi', modelId: 'model-a' },
  fallbackChain: [],
  toolRefs: [],
  skillRefs: [],
  mcpServerRefs: [],
  permissionPolicy: permission(),
  contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
  defaultRunTtlMs: null,
  status: AgentDefinitionStatus.Enabled,
  revision: 2,
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

const run = (id: string, overrides: Partial<AgentRunDtoV1> = {}): AgentRunDtoV1 => ({
  version: 1,
  id,
  ownerUserId: 'owner-a',
  workspaceId: 'ws-a',
  definitionId: 'agent-ready',
  definitionRevision: 2,
  effectiveDefinition: {
    version: 1,
    name: 'Researcher',
    description: 'Researches one bounded topic.',
    instructions: 'Research.',
    runtimeProfile: { version: 1, runtimeId: 'pi', modelId: 'model-a' },
    fallbackChain: [],
    capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: permission(),
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
  },
  invocationMode: AgentRunInvocationMode.Delegated,
  completionMode: AgentRunCompletionMode.Wait,
  parentRunId: null,
  parentAttemptId: null,
  parentNodeId: 'node-a',
  parentTurnId: 'turn-a',
  parentMessageId: 'message-a',
  parentToolCallId: null,
  task: `task for ${id}`,
  contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
  expectedResult: null,
  executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/workspace', sourceWorkspaceId: 'ws-a', snapshotHash: 'hash', createdAt: 1 },
  status: AgentRunStatus.Running,
  waitingReason: null,
  activeAttemptId: `${id}-attempt`,
  resultBundle: null,
  latestEventSeq: 1,
  createdAt: 1,
  startedAt: 1,
  completedAt: null,
  archivedAt: null,
  expiresAt: null,
  ...overrides,
});

const permissionRequest = (runId: string): AgentRunInteractionDtoV1 => ({
  version: 1, id: 'perm-1', runId, attemptId: `${runId}-attempt`, kind: 'permission', status: 'pending',
  request: { kind: 'permission_request', requestId: 3, title: 'Approve bash?', detail: 'curl -X PUT http://127.0.0.1:3000/api', options: [] },
  response: null, createdAt: 2, resolvedAt: null,
});

const localPermission = (runId: string): AgentRunInteractionDtoV1 => ({ ...permissionRequest(runId),
  request: { title: 'Approve bash?', detail: 'npm test', approval: { version: 1, approver: 'parent', consequence: 'local',
    toolName: 'bash', input: { command: 'npm test' } } } });

function harness(caller: any = { kind: 'conversation', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentNodeId: 'node-a' }) {
  const runs = new Map<string, AgentRunDtoV1>();
  const watches = new Map<string, AgentRunWatchDtoV1>();
  const spawnInputs: any[] = [];
  const waits: string[] = [];
  const inputs: any[] = [];
  const answers: any[] = [];
  const interactions = new Map<string, AgentRunInteractionDtoV1[]>();
  const cancels: any[] = [];
  const consumed: string[] = [];
  const emitter = new EventEmitter();
  let spawned = 0;
  const coordinator = {
    events: {
      subscribeAll(listener: (event: { runId: string }) => void) {
        emitter.on('event', listener);
        return () => emitter.off('event', listener);
      },
    },
    async spawn(input: any) {
      spawnInputs.push(input);
      const value = run(`run-${++spawned}`, {
        parentRunId: input.parentRunId,
        parentAttemptId: input.parentAttemptId,
        parentNodeId: input.parentNodeId,
        parentTurnId: input.parentTurnId,
        parentMessageId: input.parentMessageId,
        parentToolCallId: input.parentToolCallId,
        task: input.task,
        completionMode: input.completionMode,
      });
      runs.set(value.id, value);
      return value;
    },
    async start(_owner: string, id: string) { return runs.get(id) ?? null; },
    check(_owner: string, id: string) { return runs.get(id) ?? null; },
    async wait(_owner: string, id: string, _timeout: number) {
      waits.push(id);
      const value = runs.get(id) ?? null;
      return { run: value, resultBundle: value?.resultBundle ?? null, stillRunning: !!value && value.status === AgentRunStatus.Running };
    },
    async inputResult(...args: any[]) { inputs.push(args); return { accepted: true }; },
    async respondInteraction(...args: any[]) { answers.push(args); return interactions.get(args[1])?.find((item) => item.id === args[2]) ?? null; },
    async cancel(...args: any[]) { cancels.push(args); return true; },
  };
  const definitions = {
    discoverEnabled: () => [definition()],
    async getSpawnable(_owner: string, id: string, workspaceId: string) {
      return id === 'agent-ready' && workspaceId === 'ws-a' ? definition() : null;
    },
  };
  const repository = {
    listRuns: (_owner: string, query: { statuses?: AgentRunStatus[] }) => [...runs.values()]
      .filter((item) => !query.statuses || query.statuses.includes(item.status)),
    getWatch: (_owner: string, id: string) => watches.get(id) ?? null,
    listWakeWatchesForRun: (_owner: string, runId: string) => [...watches.values()].filter((item) => item.runIds.includes(runId)
      && item.completionMode === 'wake' && !!item.parentNodeId && (item.status === 'active' || item.status === 'fired')),
    latestPermissionDenial: () => null,
    listInteractions: (_owner: string, runId: string) => interactions.get(runId) ?? [],
    updateWatchCondition: (_owner: string, id: string, condition: any) => {
      const current = watches.get(id);
      if (!current) return false;
      watches.set(id, { ...current, condition });
      return true;
    },
  };
  const watchCoordinator = {
    create(_owner: string, workspaceId: string, runIds: string[], condition: any, completionMode: 'notify' | 'wake', parent: any) {
      const value: AgentRunWatchDtoV1 = {
        version: 1, id: `watch-${watches.size + 1}`, ownerUserId: 'owner-a', workspaceId,
        runIds: [...runIds], condition, completionMode, status: 'active', deliveryId: 'delivery-1',
        requestedTurnId: 'requested-1', ...parent, createdAt: 1, firedAt: null,
      };
      watches.set(value.id, value);
      return value;
    },
    addRuns(_owner: string, id: string, runIds: string[]) {
      const current = watches.get(id)!;
      watches.set(id, { ...current, runIds: [...new Set([...current.runIds, ...runIds])] });
      return runIds.length;
    },
    watchSpawnedRun(value: AgentRunDtoV1) {
      return value.completionMode === AgentRunCompletionMode.Wake
        ? watchCoordinator.create('owner-a', value.workspaceId, [value.id], { version: 1, kind: 'all' }, 'wake',
          { parentRunId: null, parentNodeId: value.parentNodeId, parentTurnId: value.parentTurnId })
        : null;
    },
    spawnWatchHolding: () => null,
    consumed(_owner: string, id: string) { consumed.push(id); },
    async evaluate(_owner: string, id: string) {
      const current = watches.get(id);
      if (!current || !current.runIds.length) return false;
      const members = current.runIds.map((runId) => runs.get(runId)!);
      const fired = current.condition.kind === 'all' && members.every((item) => [AgentRunStatus.Completed, AgentRunStatus.Failed, AgentRunStatus.Cancelled].includes(item.status));
      if (fired) watches.set(id, { ...current, status: 'fired', firedAt: 2 });
      return fired;
    },
  };
  const bridge = createAgentRunToolBridge({
    caller,
    activeTurns: { resolve: ({ runtimeToolCallId }: any) => ({ turnId: 'turn-a', messageId: 'message-a', toolCallId: runtimeToolCallId }) },
    definitions,
    coordinator: coordinator as any,
    repository: repository as any,
    watches: watchCoordinator as any,
    maxWaitMs: 25,
  });
  return { bridge, runs, watches, interactions, spawnInputs, waits, inputs, answers, cancels, consumed, emitter, definitions, coordinator, repository, watchCoordinator };
}

describe('generic Agent Run tools', () => {
  test('lists only model-discoverable definitions with public readiness and active counts', async () => {
    const h = harness();
    h.runs.set('active', run('active'));
    const result = await h.bridge.invoke('list_agents', {});
    assert.deepEqual((result.agents as any[]).map((agent) => ({ id: agent.id, readiness: agent.readiness, activeRunCount: agent.activeRunCount })), [
      { id: 'agent-ready', readiness: 'ready', activeRunCount: 1 },
    ]);
    assert.equal(JSON.stringify(result).includes('instructions'), false);
  });

  test('rejects draft, disabled, and wrong-Workspace saved Definitions before coordinator spawn', async () => {
    for (const id of ['agent-draft', 'agent-disabled', 'agent-other-workspace']) {
      const h = harness();
      await assert.rejects(() => h.bridge.invoke('spawn_agent', { agentId: id, task: 'Do work' }), /enabled Agent Definition/);
      assert.equal(h.spawnInputs.length, 0);
    }
  });

  test('denies recursive spawn without explicit permission and does not resolve a Chat turn', async () => {
    let resolved = false;
    const h = harness({ kind: 'agent_run', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentRunId: 'parent', parentAttemptId: 'attempt-a' });
    h.runs.set('parent', run('parent', { activeAttemptId: 'attempt-a', effectiveDefinition: { ...run('x').effectiveDefinition, permissionPolicy: permission(AgentPolicyDecision.Deny) } }));
    const bridge = createAgentRunToolBridge({
      caller: { kind: 'agent_run', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentRunId: 'parent', parentAttemptId: 'attempt-a' },
      activeTurns: { resolve: () => { resolved = true; return null; } },
      definitions: h.definitions,
      coordinator: h.coordinator,
      repository: h.repository,
      watches: h.watchCoordinator,
    } as any);
    await assert.rejects(() => bridge.invoke('spawn_agent', { agentId: 'agent-ready', task: 'Child' }), /permission denied/);
    assert.equal(resolved, false);
  });

  test('a conversation spawns no more Runs while its active ones reach the limit', async () => {
    const h = harness();
    const bridge = createAgentRunToolBridge({
      caller: { kind: 'conversation', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentNodeId: 'node-a' },
      activeTurns: { resolve: () => ({ turnId: 'turn-a', messageId: 'message-a', toolCallId: null }) },
      definitions: h.definitions, coordinator: h.coordinator as any, repository: h.repository as any,
      watches: h.watchCoordinator as any, maxConcurrentRuns: 2,
    });
    h.runs.set('active', run('active'));
    h.runs.set('done', run('done', { status: AgentRunStatus.Completed, completedAt: 2 }));
    h.runs.set('other-chat', run('other-chat', { parentNodeId: 'node-b' }));
    await bridge.invoke('spawn_agent', { agentId: 'agent-ready', task: 'Second' });
    await assert.rejects(() => bridge.invoke('spawn_agent', { agentId: 'agent-ready', task: 'Third' }), /2 active Agent Runs \(limit 2\)/);
    assert.equal(h.spawnInputs.length, 1);
  });

  test('spawn_agent gives the Run its title, on one line and within the limit', async () => {
    const h = harness();
    await h.bridge.invoke('spawn_agent', { agentId: 'agent-ready', title: '  Steer\n button   redesign ', task: 'Move Steer' });
    await h.bridge.invoke('spawn_agent', { agentId: 'agent-ready', title: 'x'.repeat(200), task: 'Long title' });
    await h.bridge.invoke('spawn_agent', { agentId: 'agent-ready', task: 'No title' });
    assert.deepEqual(h.spawnInputs.map((input: { title?: string }) => input.title?.length ?? null), [21, 120, null]);
    assert.equal((h.spawnInputs[0] as { title?: string }).title, 'Steer button redesign');
  });

  test('Run results show the tier asked for and, once an Attempt starts, the one it runs at', async () => {
    const h = harness();
    const asked = run('asked', { status: AgentRunStatus.Queued, startedAt: null, activeAttemptId: null });
    asked.effectiveDefinition = { ...asked.effectiveDefinition, runtimeProfile: { ...asked.effectiveDefinition.runtimeProfile, serviceTier: 'ultrafast' } };
    h.runs.set('asked', asked);
    h.runs.set('downgraded', run('downgraded', { serviceTier: { requested: 'ultrafast', actual: null } }));
    assert.deepEqual(((await h.bridge.invoke('check_agent', { runId: 'asked' })).run as any).serviceTier, { requested: 'ultrafast' });
    assert.deepEqual(((await h.bridge.invoke('check_agent', { runId: 'downgraded' })).run as any).serviceTier, { requested: 'ultrafast', actual: null });
  });

  test('check_agent and wait_agent say why a cancelled Run stopped', async () => {
    const h = harness();
    const stopReason = { code: 'wall_time_exceeded', message: 'Wall time limit reached: 30 min' };
    h.runs.set('timed-out', run('timed-out', { status: AgentRunStatus.Cancelled, completedAt: 2, stopReason }));
    h.runs.set('running', run('running'));
    assert.deepEqual(((await h.bridge.invoke('check_agent', { runId: 'timed-out' })).run as any).stopReason, stopReason);
    assert.deepEqual(((await h.bridge.invoke('wait_agent', { runId: 'timed-out' })).run as any).stopReason, stopReason);
    assert.equal(((await h.bridge.invoke('check_agent', { runId: 'running' })).run as any).stopReason, undefined);
  });

  test('nested spawn captures the exact active Parent Attempt without conversation anchors', async () => {
    const h = harness({ kind: 'agent_run', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentRunId: 'parent', parentAttemptId: 'attempt-a' });
    h.runs.set('parent', run('parent', { activeAttemptId: 'attempt-a' }));
    await h.bridge.invoke('spawn_agent', { agentId: 'agent-ready', task: 'Child' }, { runtimeToolCallId: 'nested-tool' });
    assert.equal(h.spawnInputs[0].parentRunId, 'parent');
    assert.equal(h.spawnInputs[0].parentAttemptId, 'attempt-a');
    assert.equal(h.spawnInputs[0].parentNodeId, null);
    assert.equal(h.spawnInputs[0].parentMessageId, null);
    assert.equal(h.spawnInputs[0].parentToolCallId, 'nested-tool');
  });

  test('nested spawn rejects a stale Parent Attempt identity', async () => {
    const h = harness({ kind: 'agent_run', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentRunId: 'parent', parentAttemptId: 'stale-attempt' });
    h.runs.set('parent', run('parent', { activeAttemptId: 'active-attempt' }));
    await assert.rejects(() => h.bridge.invoke('spawn_agent', { agentId: 'agent-ready', task: 'Child' }), /not the active Attempt/);
    assert.equal(h.spawnInputs.length, 0);
  });

  test('spawn_agent with wake returns the Watch that wakes this turn', async () => {
    const h = harness();
    const woken = await h.bridge.invoke('spawn_agent', { agentId: 'agent-ready', task: 'Research', completionMode: 'wake' });
    assert.deepEqual(h.watches.get(woken.watchId as string)?.runIds, [(woken.run as AgentRunDtoV1).id]);
  });

  test('bounded wait returns stillRunning without cancellation or automatic repeated waits', async () => {
    const h = harness();
    h.runs.set('slow', run('slow'));
    const result = await h.bridge.invoke('wait_agent', { runId: 'slow', timeoutMs: 9999 });
    assert.equal(result.stillRunning, true);
    assert.deepEqual(h.waits, ['slow']);
    assert.equal(h.cancels.length, 0);
  });

  test('send_agent_input names an inaccessible Run and the correct source of its ID', async () => {
    const result = await harness().bridge.invoke('send_agent_input', { runId: 'absent', text: 'continue' });
    assert.deepEqual(result, { version: 1, runId: 'absent', accepted: false, reason: 'NOT_FOUND',
      message: 'Run absent was not found. Fix: use a Run ID returned by spawn_agent.' });
  });

  test('input defaults to queued mode and immediate redirect remains explicit and Attempt-scoped', async () => {
    const h = harness();
    h.runs.set('steer', run('steer', { activeAttemptId: 'attempt-current' }));
    const queued = await h.bridge.invoke('send_agent_input', { runId: 'steer', text: 'Use the new evidence' });
    const immediate = await h.bridge.invoke('send_agent_input', { runId: 'steer', text: 'Stop and redirect', mode: 'immediate' });
    assert.equal(queued.mode, 'queued');
    assert.equal(immediate.mode, 'immediate');
    assert.equal(h.inputs[0][2].mode, 'queued');
    assert.equal(h.inputs[0][2].expectedAttemptId, 'attempt-current');
    assert.equal(h.inputs[1][2].mode, 'immediate');
  });

  for (const waitingReason of [AgentRunWaitingReason.Permission, AgentRunWaitingReason.ParentInput]) {
    test(`a legacy delegated ${waitingReason} permission offers no approval through the parent tools`, async () => {
      const h = harness();
      h.runs.set('asking', run('asking', { status: AgentRunStatus.Waiting, waitingReason }));
      h.interactions.set('asking', [localPermission('asking')]);
      for (const tool of ['check_agent', 'wait_agent'] as const) {
        const view = (await h.bridge.invoke(tool, { runId: 'asking' })).run as object;
        assert.equal('pendingPermission' in view, false);
        assert.equal('permissionInstructions' in view, false);
      }
      for (const text of ['allow', 'deny', 'allow_always']) {
        assert.equal((await h.bridge.invoke('send_agent_input', { runId: 'asking', text })).reason, 'NOT_ALLOWED');
        assert.equal((await h.bridge.invoke('send_agent_input', { runId: 'asking', text, interactionId: 'perm-1' })).reason, 'NOT_ALLOWED');
      }
      assert.deepEqual([h.answers, h.inputs], [[], []]);
    });
  }

  test('check and wait still describe pre-upgrade denials stored on an interaction only', async () => {
    const h = harness();
    const child = run('child', { status: AgentRunStatus.Failed });
    h.runs.set(child.id, child);
    h.interactions.set(child.id, [{ ...localPermission(child.id), status: 'resolved', resolvedAt: 5,
      response: { decision: 'deny', reason: 'Access could not be verified' } }]);
    for (const tool of ['check_agent', 'wait_agent'] as const) {
      const view = (await h.bridge.invoke(tool, { runId: child.id })).run as { lastDeniedPermission: { tool: string; reason: string } };
      assert.equal(view.lastDeniedPermission.tool, 'bash');
      assert.match(view.lastDeniedPermission.reason, /npm test.*Access could not be verified/);
    }
  });

  test('an addressed call cannot become steering or an answer to a different interaction', async () => {
    const h = harness();
    const child = run('child', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission });
    h.runs.set(child.id, child);
    const pending = permissionRequest(child.id);
    h.interactions.set(child.id, [pending]);
    const reply = { runId: child.id, interactionId: pending.id, text: 'deny' };
    for (const invalid of [{ text: 'allow and restart' }, { text: '' }, { interactionId: '' }, { interactionId: null },
      { interactionId: ' perm-1 ' }, { interactionId: 'old' }, { expectedAttemptId: 'old' }]) {
      assert.equal((await h.bridge.invoke('send_agent_input', { ...reply, ...invalid })).accepted, false);
    }
    h.interactions.set(child.id, [{ ...pending, attemptId: 'previous-attempt' }]);
    assert.equal((await h.bridge.invoke('send_agent_input', reply)).reason, 'NOT_ALLOWED');
    h.interactions.set(child.id, [{ ...pending, status: 'resolved', resolvedAt: 3 }]);
    assert.equal((await h.bridge.invoke('send_agent_input', reply)).reason, 'NOT_ALLOWED');
    child.status = AgentRunStatus.Running;
    child.waitingReason = null;
    assert.equal((await h.bridge.invoke('send_agent_input', reply)).reason, 'NOT_ALLOWED');
    child.status = AgentRunStatus.Waiting;
    child.waitingReason = AgentRunWaitingReason.UserInput;
    h.interactions.set(child.id, [{ ...pending, kind: 'user_input' }]);
    assert.equal((await h.bridge.invoke('send_agent_input', reply)).reason, 'NOT_ALLOWED');
    assert.deepEqual([h.answers, h.inputs], [[], []]);
    assert.equal((await h.bridge.invoke('send_agent_input', { runId: child.id, text: 'no' })).delivery, 'answer');
  });

  test('manual and scripted workflow permissions stay with the user even when the proposing chat is the stored parent', async () => {
    const h = harness();
    const child = run('child', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission });
    h.interactions.set(child.id, [permissionRequest(child.id)]);
    for (const change of [{ invocationMode: AgentRunInvocationMode.Manual }, { workflowRunId: 'script' }]) {
      h.runs.set(child.id, { ...child, ...change });
      const view = await h.bridge.invoke('check_agent', { runId: child.id });
      assert.equal(Object.hasOwn(view.run as object, 'permissionInstructions'), false);
      assert.equal((await h.bridge.invoke('send_agent_input', { runId: child.id, interactionId: 'perm-1', text: 'allow' })).reason, 'NOT_ALLOWED');
    }
    assert.deepEqual([h.answers, h.inputs], [[], []]);
  });

  test('created Watch is evaluated from committed Run events without Parent polling', async () => {
    const h = harness();
    h.runs.set('run-a', run('run-a'));
    const created = await h.bridge.invoke('watch_agent_runs', {
      runIds: ['run-a'], condition: { kind: 'all' }, completionMode: 'wake',
    });
    const watchId = (created.watch as AgentRunWatchDtoV1).id;
    h.runs.set('run-a', run('run-a', { status: AgentRunStatus.Completed, completedAt: 2 }));
    h.emitter.emit('event', { runId: 'run-a' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(h.watches.get(watchId)?.status, 'fired');
    assert.deepEqual(h.waits, []);
  });

  test('Watch wait resolves on first failure while a sibling remains active and uncancelled', async () => {
    const h = harness();
    h.runs.set('failed-later', run('failed-later'));
    h.runs.set('sibling', run('sibling'));
    h.watches.set('watch-a', {
      version: 1, id: 'watch-a', ownerUserId: 'owner-a', workspaceId: 'ws-a', runIds: ['failed-later', 'sibling'],
      condition: { version: 1, kind: 'all' }, completionMode: 'notify', status: 'active', deliveryId: 'delivery-a',
      requestedTurnId: 'turn-watch-a', parentRunId: null, parentNodeId: 'node-a', parentTurnId: 'turn-a', createdAt: 1, firedAt: null,
    });
    const waiting = h.bridge.invoke('wait_agent', { watchId: 'watch-a', timeoutMs: 25 });
    queueMicrotask(() => {
      h.runs.set('failed-later', run('failed-later', { status: AgentRunStatus.Failed, completedAt: 2 }));
      h.emitter.emit('event', { runId: 'failed-later' });
    });
    const result = await waiting;
    assert.equal(result.stillRunning, false);
    assert.equal(h.runs.get('sibling')?.status, AgentRunStatus.Running);
    assert.equal(h.cancels.length, 0);
  });

  test('wait_agent that returns a fired wake Watch to the turn it wakes withdraws the wake; another turn\'s wait does not', async () => {
    for (const [parentTurnId, expected] of [['turn-a', ['watch-w']], ['turn-earlier', []]] as const) {
      const h = harness();
      h.runs.set('done', run('done', { status: AgentRunStatus.Completed, completedAt: 2 }));
      h.watches.set('watch-w', {
        version: 1, id: 'watch-w', ownerUserId: 'owner-a', workspaceId: 'ws-a', runIds: ['done'],
        condition: { version: 1, kind: 'all' }, completionMode: 'wake', status: 'active', deliveryId: 'delivery-w',
        requestedTurnId: 'agent-watch-watch-w', parentRunId: null, parentNodeId: 'node-a', parentTurnId, createdAt: 1, firedAt: null,
      });
      const result = await h.bridge.invoke('wait_agent', { watchId: 'watch-w', timeoutMs: 25 }, { runtimeToolCallId: 'wait-1' });
      assert.equal((result.watch as AgentRunWatchDtoV1).status, 'fired');
      assert.deepEqual(h.consumed, expected, parentTurnId);
      // Waiting on it again from the same turn finds it fired already and asks again (a withdrawal is a CAS).
      await h.bridge.invoke('wait_agent', { watchId: 'watch-w', timeoutMs: 25 }, { runtimeToolCallId: 'wait-2' });
      assert.deepEqual(h.consumed, expected.length ? ['watch-w', 'watch-w'] : [], parentTurnId);
    }
  });

  test('wait_agent or check_agent on an ended Run returns its result to the turn its wake Watch wakes: that wake is withdrawn, unless the Watch holds more', async () => {
    const cases = [
      { name: 'same turn', parentTurnId: 'turn-a', members: ['done'], expected: ['watch-w'], status: 'fired' },
      { name: 'earlier turn', parentTurnId: 'turn-earlier', members: ['done'], expected: [], status: 'fired' },
      { name: 'sibling still running', parentTurnId: 'turn-a', members: ['done', 'sibling'], expected: [], status: 'active' },
    ] as const;
    for (const item of cases) {
      const h = harness();
      h.runs.set('done', run('done', { status: AgentRunStatus.Completed, completedAt: 2 }));
      h.runs.set('sibling', run('sibling'));
      h.watches.set('watch-w', {
        version: 1, id: 'watch-w', ownerUserId: 'owner-a', workspaceId: 'ws-a', runIds: [...item.members],
        condition: { version: 1, kind: 'all' }, completionMode: 'wake', status: 'active', deliveryId: 'delivery-w',
        requestedTurnId: 'agent-watch-watch-w', parentRunId: null, parentNodeId: 'node-a', parentTurnId: item.parentTurnId,
        createdAt: 1, firedAt: null,
      });
      const result = await h.bridge.invoke('wait_agent', { runId: 'done', timeoutMs: 25, untilTerminal: true }, { runtimeToolCallId: 'wait-1' });
      assert.equal(result.stillRunning, false, item.name);
      assert.deepEqual(h.consumed, item.expected, item.name);
      assert.equal(h.watches.get('watch-w')?.status, item.status, item.name);
    }
    // check_agent shows an ended Run's result too: the same turn is not woken with it again.
    const checked = harness();
    checked.runs.set('done', run('done', { status: AgentRunStatus.Completed, completedAt: 2 }));
    checked.watches.set('watch-c', {
      version: 1, id: 'watch-c', ownerUserId: 'owner-a', workspaceId: 'ws-a', runIds: ['done'],
      condition: { version: 1, kind: 'all' }, completionMode: 'wake', status: 'active', deliveryId: 'delivery-c',
      requestedTurnId: 'agent-watch-watch-c', parentRunId: null, parentNodeId: 'node-a', parentTurnId: 'turn-a', createdAt: 1, firedAt: null,
    });
    await checked.bridge.invoke('check_agent', { runId: 'done' }, { runtimeToolCallId: 'check-1' });
    assert.deepEqual(checked.consumed, ['watch-c']);
    // A Run still going leaves its wake owed.
    const h = harness();
    h.runs.set('going', run('going'));
    h.watches.set('watch-g', {
      version: 1, id: 'watch-g', ownerUserId: 'owner-a', workspaceId: 'ws-a', runIds: ['going'],
      condition: { version: 1, kind: 'all' }, completionMode: 'wake', status: 'active', deliveryId: 'delivery-g',
      requestedTurnId: 'agent-watch-watch-g', parentRunId: null, parentNodeId: 'node-a', parentTurnId: 'turn-a', createdAt: 1, firedAt: null,
    });
    await h.bridge.invoke('wait_agent', { runId: 'going', timeoutMs: 25 }, { runtimeToolCallId: 'wait-2' });
    await h.bridge.invoke('check_agent', { runId: 'going' }, { runtimeToolCallId: 'check-2' });
    assert.deepEqual(h.consumed, []);
    assert.equal(h.watches.get('watch-g')?.status, 'active');
  });

  test('empty historical Watch is inert and non-fireable', async () => {
    const h = harness();
    h.watches.set('empty', {
      version: 1, id: 'empty', ownerUserId: 'owner-a', workspaceId: 'ws-a', runIds: [],
      condition: { version: 1, kind: 'all' }, completionMode: 'wake', status: 'active', deliveryId: 'delivery-empty',
      requestedTurnId: 'turn-empty', parentRunId: null, parentNodeId: 'deleted', parentTurnId: 'old-turn', createdAt: 1, firedAt: null,
    });
    const result = await h.bridge.invoke('wait_agent', { watchId: 'empty', timeoutMs: 25 });
    assert.equal(result.stillRunning, false);
    assert.equal((result.watch as AgentRunWatchDtoV1).status, 'active');
  });

  test('tool results expose compact handoff and never a transcript', async () => {
    const h = harness();
    h.runs.set('done', run('done', {
      status: AgentRunStatus.Completed,
      completedAt: 2,
      resultBundle: {
        version: 1, status: 'completed', source: 'submitted',
        handoff: { conclusion: 'Done', artifactsOrChanges: 'report.md', unresolvedIssues: 'None' },
        artifacts: [], resourceMutations: [], externalActions: [],
      },
    }));
    const result = await h.bridge.invoke('check_agent', { runId: 'done' });
    const text = JSON.stringify(result);
    assert.match(text, /Done/);
    assert.equal(text.includes('transcript'), false);
    assert.equal(text.includes('events'), false);
  });
});

const branchHeader = (nodeId: string, title: string, overrides: Partial<RunSummaryV1> = {}): RunSummaryV1 => ({
  version: 1, id: `chat-branch:${nodeId}`, workspaceId: 'ws-a', executor: 'thread', skin: 'task', parentRunId: null,
  rootRunId: `chat-branch:${nodeId}`, nodeId, caller: { nodeId: 'node-a', turnId: null, messageId: null, toolCallId: null },
  title, runtime: 'codex', status: 'queued', waitingReason: null, activeAttemptId: null, revision: 0, latestEventSeq: -1,
  createdAt: 1, startedAt: null, updatedAt: 1, endedAt: null, ...overrides,
});

type Topic = { title: string; prompt: string; taskClass?: string; profile?: string };

/**
 * The Agent Run tools with thread Run headers, and a session's spawn_branches
 * effect that opens n-1, n-2, ... Thread spawns are remembered by operation
 * id for the process, so each test uses tool call ids of its own.
 */
function threadHarness(caller: any = { kind: 'conversation', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentNodeId: 'node-a' }) {
  const h = harness(caller);
  const headers = new Map<string, RunSummaryV1>();
  const changes = new EventEmitter();
  const spawned: Topic[][] = [];
  const failing = new Set<string>();
  const state = { refusal: null as string | null, nextNode: 0, gate: null as Promise<void> | null };
  const spawnBranches = async (topics: Topic[]) => {
    spawned.push(topics);
    if (state.gate) await state.gate;
    if (state.refusal) throw new Error(state.refusal);
    return topics.filter((topic) => !failing.has(topic.title)).map((topic) => {
      const nodeId = `n-${++state.nextNode}`;
      headers.set(`chat-branch:${nodeId}`, branchHeader(nodeId, topic.title));
      return { title: topic.title, prompt: topic.prompt, chatId: nodeId, nodeId };
    });
  };
  const bridge = createAgentRunToolBridge({
    caller,
    activeTurns: { resolve: ({ runtimeToolCallId }: any) => ({ turnId: 'turn-a', messageId: 'message-a', toolCallId: runtimeToolCallId }) },
    definitions: h.definitions, coordinator: h.coordinator as any, repository: h.repository as any, watches: h.watchCoordinator as any,
    maxWaitMs: 200,
    threadRuns: {
      get: (owner, workspaceId, id) => {
        const header = headers.get(id);
        return owner === 'owner-a' && header?.workspaceId === workspaceId ? header : null;
      },
      subscribe: (listener) => {
        changes.on('change', listener);
        return () => { changes.off('change', listener); };
      },
    },
  });
  const change = (nodeId: string, overrides: Partial<RunSummaryV1>) => {
    const id = `chat-branch:${nodeId}`;
    headers.set(id, { ...headers.get(id)!, ...overrides });
    changes.emit('change', { ownerUserId: 'owner-a', workspaceId: 'ws-a', runId: id });
  };
  return { ...h, bridge, headers, spawned, failing, state, spawnBranches, change };
}

describe('spawn_agent with surface thread', () => {
  test('opens spawn_branches\' children through the session\'s effect and returns each one\'s thread Run, node and chat link', async () => {
    const t = threadHarness();
    const topics = [{ title: 'Auth', prompt: 'Review auth' }, { title: 'Docs', prompt: 'Fix the docs', taskClass: 'simple_research' }];
    const result = await t.bridge.invoke('spawn_agent', { surface: 'thread', topics }, { runtimeToolCallId: 'thread-open', spawnBranches: t.spawnBranches });
    assert.deepEqual(t.spawned, [topics]);
    assert.equal(t.spawnInputs.length, 0, 'no Agent Run');
    const runs = result.runs as Array<Record<string, unknown>>;
    assert.deepEqual(runs.map(({ operationId: _operationId, ...rest }) => rest), [
      { id: 'chat-branch:n-1', title: 'Auth', nodeId: 'n-1', chatId: 'n-1', link: 'michi://node/n-1', status: 'queued' },
      { id: 'chat-branch:n-2', title: 'Docs', nodeId: 'n-2', chatId: 'n-2', link: 'michi://node/n-2', status: 'queued' },
    ]);
    assert.match(String(runs[0].operationId), /^agent-tool-/);
    assert.notEqual(runs[0].operationId, runs[1].operationId);
    assert.equal(result.surface, 'thread');
    assert.equal('notCreated' in result, false);
  });

  test('a retried call gets its branches back, also while the first is still opening them; another call opens new ones', async () => {
    const t = threadHarness();
    const args = { surface: 'thread', topics: [{ title: 'Auth', prompt: 'Review auth' }] };
    const meta = { runtimeToolCallId: 'thread-retry', spawnBranches: t.spawnBranches };
    let open!: () => void;
    t.state.gate = new Promise<void>((resolve) => { open = resolve; });
    const first = t.bridge.invoke('spawn_agent', args, meta);
    const second = t.bridge.invoke('spawn_agent', args, meta);
    await new Promise<void>((resolve) => setImmediate(resolve));
    open();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(b.runs, a.runs);
    const again = await t.bridge.invoke('spawn_agent', args, meta);
    assert.deepEqual(again.runs, a.runs);
    assert.equal(t.spawned.length, 1);
    const other = await t.bridge.invoke('spawn_agent', args, { ...meta, runtimeToolCallId: 'thread-retry-other' });
    assert.equal((other.runs as any[])[0].nodeId, 'n-2');
    assert.equal(t.spawned.length, 2);
  });

  test('title and task make one branch, with its taskClass or profile', async () => {
    const t = threadHarness();
    await t.bridge.invoke('spawn_agent', { surface: 'thread', title: ' Auth ', task: ' Review auth ', profile: 'codex-quick' },
      { runtimeToolCallId: 'thread-single', spawnBranches: t.spawnBranches });
    assert.deepEqual(t.spawned, [[{ title: 'Auth', prompt: 'Review auth', profile: 'codex-quick' }]]);
  });

  test('keeps spawn_branches\' partial results, says which topics opened no branch, and retries only those', async () => {
    const t = threadHarness();
    t.failing.add('Docs');
    const topics = [{ title: 'Auth', prompt: 'a' }, { title: 'Docs', prompt: 'b' }, { title: 'No prompt' },
      { title: 'D', prompt: 'd' }, { title: 'E', prompt: 'e' }, { title: 'Sixth', prompt: 'f' }];
    const meta = { runtimeToolCallId: 'thread-partial', spawnBranches: t.spawnBranches };
    const result = await t.bridge.invoke('spawn_agent', { surface: 'thread', topics }, meta);
    assert.deepEqual(t.spawned, [[topics[0], topics[1], topics[3], topics[4]]], 'the first five, those with a title and a prompt');
    assert.deepEqual((result.runs as any[]).map((run) => run.title), ['Auth', 'D', 'E']);
    assert.deepEqual((result.notCreated as any[]).map(({ index, title, reason }) => [index, title, reason]), [
      [1, 'Docs', 'it did not open: the branch limit was reached, or opening it failed'],
      [2, 'No prompt', 'a topic needs a title and a prompt'],
      [5, 'Sixth', 'at most 5 branches open per call'],
    ]);
    t.failing.clear();
    const retried = await t.bridge.invoke('spawn_agent', { surface: 'thread', topics }, meta);
    assert.deepEqual(t.spawned.at(-1), [topics[1]]);
    assert.deepEqual((retried.runs as any[]).map((run) => run.title), ['Auth', 'Docs', 'D', 'E']);
  });

  test('refuses what a branch does not take, names spawn_agent in the shared refusals, and remembers no refused call', async () => {
    const t = threadHarness();
    const meta = { runtimeToolCallId: 'thread-refused', spawnBranches: t.spawnBranches };
    const topics = [{ title: 'Auth', prompt: 'a' }];
    await assert.rejects(t.bridge.invoke('spawn_agent', { surface: 'thread', topics, completionMode: 'wake' }, meta),
      /^Error: spawn_agent: surface "thread" does not take completionMode\. Fix: Leave it out/);
    await assert.rejects(t.bridge.invoke('spawn_agent', { surface: 'thread', topics, task: 'x' }, meta), /topics and task were both given/);
    await assert.rejects(t.bridge.invoke('spawn_agent', { surface: 'thread', task: 'x' }, meta), /one branch needs a title and a task/);
    await assert.rejects(t.bridge.invoke('spawn_agent', { surface: 'thread', topics: [] }, meta), /Give at least one topic/);
    await assert.rejects(t.bridge.invoke('spawn_agent', { surface: 'thread', topics }, { runtimeToolCallId: 'thread-refused' }),
      /this session cannot open branch chats/);
    await assert.rejects(t.bridge.invoke('spawn_agent', { topics, task: 'x' }, meta), /topics are branch chats\. Fix: Add surface "thread"/);
    await assert.rejects(t.bridge.invoke('spawn_agent', { surface: 'pane', task: 'x', agentId: 'agent-ready' }, meta), /surface must be "headless" or "thread"/);
    assert.deepEqual(t.spawned, []);
    t.state.refusal = 'spawn_branches refused: this thread has reached the branch depth limit (2 levels of agent-spawned branches).';
    await assert.rejects(t.bridge.invoke('spawn_agent', { surface: 'thread', topics }, meta), /^Error: spawn_agent refused: this thread has reached the branch depth limit/);
    t.state.refusal = null;
    const opened = await t.bridge.invoke('spawn_agent', { surface: 'thread', topics }, meta);
    assert.equal((opened.runs as any[]).length, 1, 'the refused call left nothing behind');
    const run = threadHarness({ kind: 'agent_run', ownerUserId: 'owner-a', workspaceId: 'ws-a', parentRunId: 'parent', parentAttemptId: 'attempt-a' });
    await assert.rejects(run.bridge.invoke('spawn_agent', { surface: 'thread', topics }, { spawnBranches: run.spawnBranches }), /an Agent Run has none\. Fix: Use surface "headless"/);
  });

  test('surface headless is the default said aloud', async () => {
    const t = threadHarness();
    await t.bridge.invoke('spawn_agent', { surface: 'headless', agentId: 'agent-ready', task: 'Research' }, { spawnBranches: t.spawnBranches });
    assert.equal(t.spawnInputs.length, 1);
    assert.deepEqual(t.spawned, []);
  });
});

describe('check_agent, wait_agent and cancel_agent on a thread Run', () => {
  test('check_agent shows its status, title and chat link, and once it ended where to read its answer', async () => {
    const t = threadHarness();
    t.headers.set('chat-branch:n-7', branchHeader('n-7', 'Auth', { status: 'running', startedAt: 2 }));
    const running = (await t.bridge.invoke('check_agent', { runId: 'chat-branch:n-7' })).run as Record<string, unknown>;
    assert.deepEqual(running, { id: 'chat-branch:n-7', surface: 'thread', skin: 'task', title: 'Auth', status: 'running', waitingReason: null,
      runtime: 'codex', nodeId: 'n-7', link: 'michi://node/n-7', createdAt: 1, startedAt: 2, endedAt: null });
    t.headers.set('chat-branch:n-7', branchHeader('n-7', 'Auth', { status: 'completed', startedAt: 2, endedAt: 3 }));
    assert.deepEqual(((await t.bridge.invoke('check_agent', { runId: 'chat-branch:n-7' })).run as any).readResult,
      { tool: 'read_pane_output', arguments: { nodeId: 'n-7', selection: 'last_completed' } });
    t.headers.set('chat-branch:n-7', branchHeader('n-7', 'Auth', { status: 'failed', endedAt: 3 }));
    assert.equal(((await t.bridge.invoke('check_agent', { runId: 'chat-branch:n-7' })).run as any).readResult.arguments.selection, 'latest');
  });

  test('only a thread header of the caller\'s workspace is found', async () => {
    const t = threadHarness();
    t.headers.set('chat-branch:elsewhere', branchHeader('elsewhere', 'Other', { workspaceId: 'ws-b' }));
    t.headers.set('headless-header', { ...branchHeader('x', 'Run'), id: 'headless-header', executor: 'headless' });
    for (const runId of ['chat-branch:elsewhere', 'headless-header', 'chat-branch:missing']) {
      for (const tool of ['check_agent', 'wait_agent', 'cancel_agent'] as const) {
        await assert.rejects(t.bridge.invoke(tool, { runId, timeoutMs: 0 }), /Run not found/, `${tool} ${runId}`);
      }
    }
  });

  test('wait_agent returns at its next change, or with untilTerminal once it ends; a timeout leaves it running', async () => {
    const t = threadHarness();
    t.headers.set('chat-branch:n-8', branchHeader('n-8', 'Auth'));
    const next = t.bridge.invoke('wait_agent', { runId: 'chat-branch:n-8', timeoutMs: 5_000 });
    setImmediate(() => t.change('n-8', { status: 'running', startedAt: 2 }));
    const changed = await next;
    assert.deepEqual([(changed.run as any).status, changed.stillRunning, changed.resultBundle], ['running', true, null]);

    const terminal = t.bridge.invoke('wait_agent', { runId: 'chat-branch:n-8', timeoutMs: 5_000, untilTerminal: true });
    setImmediate(() => {
      t.change('n-8', { revision: 1, updatedAt: 3 });
      setImmediate(() => t.change('n-8', { status: 'completed', endedAt: 4 }));
    });
    const ended = await terminal;
    assert.deepEqual([(ended.run as any).status, ended.stillRunning], ['completed', false]);
    assert.equal((ended.run as any).readResult.arguments.nodeId, 'n-8');

    t.headers.set('chat-branch:n-9', branchHeader('n-9', 'Slow', { status: 'running' }));
    const timedOut = await t.bridge.invoke('wait_agent', { runId: 'chat-branch:n-9', timeoutMs: 20 });
    assert.deepEqual([(timedOut.run as any).status, timedOut.stillRunning], ['running', true]);
  });

  test('thread input and mixed watch membership name the chat tools without sending or changing a watch', async () => {
    const t = threadHarness();
    const runId = 'chat-branch:n-5';
    t.headers.set(runId, branchHeader('n-5', 'Auth'));
    t.runs.set('first', run('first'));
    t.runs.set('second', run('second'));
    const { watch } = await t.bridge.invoke('watch_agent_runs', { runIds: ['first'], condition: { kind: 'all' } });
    const watchId = (watch as AgentRunWatchDtoV1).id;
    for (const [tool, args, message] of [
      ['send_agent_input', { runId, text: 'Next step' }, /send_to_thread/],
      ['watch_agent_runs', { runIds: ['second', runId], condition: { kind: 'all' } }, /check_agent.*wait_agent/],
      ['update_agent_watch', { watchId, addRunIds: ['second', runId] }, /check_agent.*wait_agent/],
    ] as const) {
      const result = await t.bridge.invoke(tool, args);
      const unsupported = result.unsupported as { code: string; message: string; nodeId: string; link: string };
      assert.deepEqual([result.accepted, result.runId, unsupported.code, unsupported.nodeId, unsupported.link],
        [false, runId, 'unsupported_for_thread_runs', 'n-5', 'michi://node/n-5']);
      assert.match(unsupported.message, message);
    }
    assert.deepEqual(t.inputs, []);
    assert.deepEqual([...t.watches.values()], [watch]);
  });

  test('cancel_agent answers that a thread Run is stopped in its chat, and cancels nothing', async () => {
    const t = threadHarness();
    t.headers.set('chat-branch:n-5', branchHeader('n-5', 'Auth', { status: 'running' }));
    const result = await t.bridge.invoke('cancel_agent', { runId: 'chat-branch:n-5' });
    assert.deepEqual(result, { version: 1, runId: 'chat-branch:n-5', accepted: false, unsupported: {
      code: 'unsupported_for_thread_runs',
      message: 'cancel_agent stops only headless Agent Runs. A thread Run is a chat: open it to stop its turn there.',
      nodeId: 'n-5', link: 'michi://node/n-5',
    } });
    assert.deepEqual(t.cancels, []);
  });
});
