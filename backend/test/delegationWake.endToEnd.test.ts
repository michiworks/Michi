import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import {
  AgentPolicyCategory,
  AgentPolicyDecision,
  AgentRunStatus,
  AgentRunEventType,
  type AgentPermissionPolicyV1,
  type DelegationPolicyBodyV1,
  type DurableTurnSnapshot,
} from 'michi-shared';
import { createAgentRunAssembly, type AgentRunAssembly } from '../src/agents/agentRunAssembly';
import { agentRunWakeHarness } from './helpers/agentRunWakes';
import type { AgentRunToolInvoker } from '../src/agents/runToolBridge';
import { ChatHub, type TurnPersistence } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import type { AgentRunExecutionOutcome, AgentRunExecutor, AgentRunHandle, AgentRunSpec } from '../src/agents/runs/ports';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { AgentCapabilityCatalog } from '../src/services/agentCapabilityCatalog';
import { AgentDefinitionService } from '../src/services/agentDefinitionService';
import { AgentDefinitionsRepository } from '../src/services/agentDefinitionsRepository';
import { closeDb, getDb, initDb } from '../src/services/db';
import { __resetRuntimeDeps, configureRuntimeDeps } from '../src/agents/runtimeDeps';
import { writeDelegationPolicy } from '../src/services/delegationPolicies';

// The whole delegation round trip on a real database and a real ChatHub: a
// chat's confirmed policy, spawn_agent {taskClass, completionMode: wake}
// from the chat's turn, Runs in their worktrees, and the Parent chat woken.
// Only the runtimes are scripted: each Run's Attempt and the Parent's model.

const OWNER = 'owner-a';
const WORKSPACE = 'workspace-a';
const PARENT = 'parent-node';

const POLICY: DelegationPolicyBodyV1 = {
  nativeSubagents: 'redirect',
  profiles: { astra: { runtimeId: 'codex', modelId: 'openai.gpt-6.2-astra', reasoning: 'high', serviceTier: 'ultrafast' } },
  rules: [{ taskClass: 'exec', profile: 'astra', access: 'folder' }],
};

const PLATFORM: AgentPermissionPolicyV1 = {
  version: 1,
  preset: 'build',
  categories: {
    [AgentPolicyCategory.FilesystemWrite]: AgentPolicyDecision.Allow,
    [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Allow,
    [AgentPolicyCategory.SpawnAgent]: AgentPolicyDecision.Allow,
  },
  maxDelegationDepth: 3,
  maxConcurrentRuns: 4,
  maxWallTimeMs: 60_000,
  maxAttempts: 3,
  maxTokens: null,
  maxSpendMicros: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function waitFor<T>(read: () => T | null | undefined | false, message: string): Promise<T> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${message}`);
}

/** Lets queued events, watch evaluations and deliveries run. */
async function settleBackground(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function completed(conclusion: string): AgentRunExecutionOutcome {
  return { status: 'completed', resultBundle: {
    version: 1, status: 'completed', source: 'submitted', handoff: { conclusion, artifactsOrChanges: '', unresolvedIssues: '' },
    artifacts: [], resourceMutations: [], externalActions: [],
  } };
}

/** A native request outside the broker, including a pre-upgrade parent approval label. */
const PERMISSION = { kind: 'permission_request', title: 'Approve bash?', detail: 'Command: npm run test:file -w backend',
  approval: { version: 1, approver: 'parent', consequence: 'local', toolName: 'bash', input: { command: 'npm run test:file -w backend' } } };

/** Scripted Attempts: the test ends each one, or makes it wait for a permission and goes on after the answer. */
class ScriptedExecutor implements AgentRunExecutor {
  readonly specs = new Map<string, AgentRunSpec>();
  private readonly outcomes = new Map<string, ReturnType<typeof deferred<AgentRunExecutionOutcome>>>();
  readonly inputs: Array<{ runId: string; text: string }> = [];

  private readonly eventSinks = new Map<string, Parameters<AgentRunExecutor['start']>[1]>();

  emit(runId: string, event: Parameters<Parameters<AgentRunExecutor['start']>[1]>[0]) {
    return this.eventSinks.get(runId)!(event);
  }

  async start(spec: AgentRunSpec, emit: Parameters<AgentRunExecutor['start']>[1]): Promise<AgentRunHandle> {
    this.specs.set(spec.runId, spec);
    this.eventSinks.set(spec.runId, emit);
    const first = this.next(spec.runId);
    return {
      completion: first.promise,
      continueAfterInput: () => this.next(spec.runId).promise,
      input: async (text) => { this.inputs.push({ runId: spec.runId, text }); },
      cancel: async () => {},
    };
  }

  async resume(): Promise<AgentRunHandle> { throw new Error('not resumed in this test'); }

  /** Ends the Attempt's current stretch: completed, or waiting for an answer. */
  settle(runId: string, outcome: AgentRunExecutionOutcome): void {
    const current = this.outcomes.get(runId);
    assert.ok(current, `${runId} has a stretch to settle`);
    this.outcomes.delete(runId);
    current.resolve(outcome);
  }

  private next(runId: string) {
    const outcome = deferred<AgentRunExecutionOutcome>();
    this.outcomes.set(runId, outcome);
    return outcome;
  }
}

interface ParentTurn { turnId: string; text: string; started: number }

/**
 * The Parent chat on a real ChatHub. Its model is scripted: `reply` decides
 * what each self-initiated turn does (it may call Agent Run tools), and a user
 * turn the test starts can be held open to make the chat busy.
 */
class ParentChat {
  readonly turns: ParentTurn[] = [];
  readonly durable = new Map<string, { turnId: string; nodeId: string; assistantId: string; status: 'active' | 'completed' | 'cancelled' | 'error' }>();
  readonly hub: ChatHub;
  readonly session: AgentSession;
  reply: (text: string) => Promise<void> = async () => {};
  private clock = 0;

  constructor() {
    const persistence: TurnPersistence = {
      begin: (snapshot: DurableTurnSnapshot) => {
        this.durable.set(snapshot.turnId, { turnId: snapshot.turnId, nodeId: snapshot.nodeId,
          assistantId: snapshot.assistantMessage.id, status: 'active' });
        // The turns row the wake dispatcher reads as delivered (markBegun).
        getDb().prepare(`INSERT OR IGNORE INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at)
          VALUES (?, ?, ?, 'active', 1, 1)`).run(snapshot.turnId, snapshot.nodeId, snapshot.assistantMessage.id);
      },
      checkpoint() {},
      finalize: (snapshot: DurableTurnSnapshot) => {
        const row = this.durable.get(snapshot.turnId)!;
        this.durable.set(snapshot.turnId, { ...row, status: snapshot.status });
      },
    };
    this.hub = new ChatHub({
      persistence, workspaceIdForNode: () => WORKSPACE,
      lookupDurableTurn: (turnId) => this.durable.get(turnId) ?? null, titleGenerator: null,
    });
    const chat = this;
    this.session = {
      id: PARENT, runtimeId: 'claude',
      getHistory: () => [], getPendingAssistant: () => undefined, cancel: () => {},
      send(text: string, input?: { assistantMessageId?: string }) {
        // A turn's answer is a-<node>-<turnId>, or self-<node>-<turnId> for one Michi started.
        const turnId = (input?.assistantMessageId ?? '').replace(new RegExp(`^(self|a)-${PARENT}-`), '');
        chat.turns.push({ turnId, text, started: chat.clock += 1 });
        const hold = chat.holds.get(turnId);
        let sent = false;
        return {
          [Symbol.asyncIterator]() { return this; },
          async next(): Promise<IteratorResult<NormalizedEvent>> {
            if (sent) return { done: true, value: undefined };
            sent = true;
            if (hold) await hold.promise;
            else await chat.reply(text);
            return { done: false, value: { kind: 'turn_end', stopReason: 'end_turn' } };
          },
        };
      },
    } as AgentSession;
  }

  private readonly holds = new Map<string, ReturnType<typeof deferred<void>>>();

  /** Starts the user's turn and keeps it running until the returned release. */
  async busyUserTurn(turnId: string): Promise<{ release: () => void; done: Promise<void> }> {
    const hold = deferred<void>();
    this.holds.set(turnId, hold);
    const started = await this.hub.startTurn({ chatId: PARENT, nodeId: PARENT, text: 'How is it going?', session: this.session, turnId, ownerUserId: OWNER });
    await waitFor(() => this.turns.some((turn) => turn.turnId === turnId), 'the user turn to reach the model');
    return { release: () => hold.resolve(), done: started.done };
  }

  selfTurns(): ParentTurn[] {
    return this.turns.filter((turn) => turn.turnId.startsWith('agent-'));
  }
}

describe('Delegation wakes its Parent chat end to end', () => {
  let root: string;
  let assembly: AgentRunAssembly | null = null;
  let executor: ScriptedExecutor;
  let parent: ParentChat;
  let tools: AgentRunToolInvoker;
  let wakes: ReturnType<typeof agentRunWakeHarness> | null = null;
  /** The Parent's turn its tool calls come from. */
  let callingTurn: string;

  beforeEach(async () => {
    callingTurn = 'parent-turn';
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-delegation-wake-'));
    const dataDir = path.join(root, 'data');
    const repositoryCwd = path.join(root, 'workspace');
    fs.mkdirSync(repositoryCwd, { recursive: true });
    git(repositoryCwd, 'init', '-q', '-b', 'main');
    git(repositoryCwd, 'config', 'user.email', 'michi-test@example.com');
    git(repositoryCwd, 'config', 'user.name', 'Michi Test');
    fs.writeFileSync(path.join(repositoryCwd, 'base.txt'), 'base\n');
    git(repositoryCwd, 'add', 'base.txt');
    git(repositoryCwd, 'commit', '-q', '-m', 'base');

    process.env.MICHI_DATA_DIR = dataDir;
    process.env.MICHI_CLOUD = '1';
    closeDb();
    initDb();
    getDb().prepare(`INSERT INTO workspaces (id,name,cwd,owner_user_id,active_tree_id,created_at,updated_at) VALUES (?,?,?,?,?,1,1)`)
      .run(WORKSPACE, 'Owner workspace', repositoryCwd, OWNER, 'parent-tree');
    getDb().prepare(`INSERT INTO trees (id, workspace_id, root_node_id, last_active_at, created_at) VALUES ('parent-tree', ?, ?, 1, 1)`)
      .run(WORKSPACE, PARENT);
    getDb().prepare(`INSERT INTO nodes (id, workspace_id, tree_id, kind, status, minimized, spawned_by_agent, created_at)
      VALUES (?, ?, 'parent-tree', 'chat', 'idle', 0, 0, 1)`).run(PARENT, WORKSPACE);
    getDb().prepare(`INSERT INTO messages (id, node_id, role, content, seq, created_at)
      VALUES ('parent-message', ?, 'assistant', 'Starting three Runs', 0, 1)`).run(PARENT);
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, completed_at, updated_at)
      VALUES ('parent-turn', ?, 'parent-message', 'completed', 0, 1, 1, 1)`).run(PARENT);
    // The user confirmed the workspace's delegation policy (the propose card's Apply).
    assert.ok(writeDelegationPolicy(OWNER, { scope: 'workspace', workspaceId: WORKSPACE }, POLICY, null).ok);

    configureRuntimeDeps({
      dataDir: path.join(os.tmpdir(), 'michi-delegation-wake-deps'),
      historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
      agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined },
      chatPermissions: { getMode: () => 'trust', hasGrant: () => false, grant: () => {} },
    });
    const catalog = new AgentCapabilityCatalog([], () => true);
    executor = new ScriptedExecutor();
    parent = new ParentChat();
    wakes = agentRunWakeHarness({ hub: parent.hub, ensureSession: async () => parent.session });
    assembly = createAgentRunAssembly({
      enabled: true,
      dataDir,
      defaultCwd: repositoryCwd,
      definitionService: new AgentDefinitionService({
        capabilityCatalog: catalog,
        repository: new AgentDefinitionsRepository({ capabilityCatalog: catalog }),
        runtimeReadiness: { validate: () => {} },
      }),
      executor,
      wakes: wakes.port,
      chatHub: parent.hub,
      activeTurns: { resolve: () => ({ turnId: callingTurn, messageId: 'parent-message', toolCallId: null }) },
      platformPermissionPolicy: PLATFORM,
      heartbeatIntervalMs: 0,
      maintenanceIntervalMs: 0,
    });
    wakes.connect(assembly);
    await assembly.start();
    tools = assembly.createToolInvoker({ kind: 'conversation', ownerUserId: OWNER, workspaceId: WORKSPACE, parentNodeId: PARENT });
  });

  afterEach(async () => {
    wakes?.dispatcher.stop();
    await assembly?.shutdown();
    __resetRuntimeDeps();
    assembly = null;
    closeDb();
    delete process.env.MICHI_CLOUD;
    delete process.env.MICHI_DATA_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** spawn_agent as the Parent's model calls it under the policy. */
  async function delegate(title: string, completionMode: string | null = 'wake') {
    const result = await tools.invoke('spawn_agent', { taskClass: 'exec', title, task: `${title}: make the change`, ...(completionMode ? { completionMode } : {}) },
      { runtimeToolCallId: `spawn-${title}` });
    const runId = (result.run as { id: string }).id;
    await waitFor(() => executor.specs.get(runId), `${title} to start`);
    return { runId, watchId: result.watchId as string, delegation: result.delegation as { taskClass: string; access: string } };
  }

  const status = (runId: string) => assembly!.repository.getRun(OWNER, runId)?.status;
  const delivery = (watchId: string) => (getDb().prepare('SELECT status, delivery_status FROM agent_run_watches WHERE id = ?')
    .get(watchId) as { status: string; delivery_status: string });
  test('Runs a chat delegates in one turn wake it once, after the last one ends, with every result', async () => {
    const lanes = [await delegate('Lane one'), await delegate('Lane two'), await delegate('Lane three')];
    assert.deepEqual(lanes.map((lane) => lane.delegation.taskClass), ['exec', 'exec', 'exec']);
    assert.ok(lanes.every((lane) => executor.specs.get(lane.runId)!.executionEnvironment.kind === 'git_worktree'));
    assert.equal(new Set(lanes.map((lane) => lane.watchId)).size, 1, 'the turn\'s Runs share one wake');

    executor.settle(lanes[0].runId, completed('Lane one done'));
    executor.settle(lanes[1].runId, completed('Lane two done'));
    await waitFor(() => status(lanes[1].runId) === AgentRunStatus.Completed, 'two Runs to end');
    await settleBackground();
    assert.deepEqual(parent.selfTurns(), [], 'no wake while a Run is still working');

    executor.settle(lanes[2].runId, completed('Lane three done'));
    await waitFor(() => delivery(lanes[0].watchId).delivery_status === 'delivered', 'the wake');
    const [wake, ...more] = parent.selfTurns();
    assert.deepEqual(more, []);
    assert.equal(wake.turnId, `agent-watch-${lanes[0].watchId}`);
    for (const lane of ['Lane one done', 'Lane two done', 'Lane three done']) assert.match(wake.text, new RegExp(lane));
  });

  for (const mode of [null, 'notify', 'detach', 'wake']) {
    test(`a delegated permission is denied in ${mode ?? 'wait'} mode and never starts a parent review`, async () => {
      const { runId, watchId } = await delegate('Tested lane', mode);
      const busy = await parent.busyUserTurn('busy-parent');
      try {
        await executor.emit(runId, { type: AgentRunEventType.InteractionRequested, payload: { version: 1, kind: 'permission', request: PERMISSION } });
        const staleAnswer = await tools.invoke('send_agent_input', { runId, text: 'allow' });
        assert.equal(staleAnswer.accepted, false);
        executor.settle(runId, { status: 'waiting', kind: 'permission', request: PERMISSION });
        await waitFor(() => executor.inputs.length, 'denial while the parent is busy');
        assert.deepEqual(executor.inputs, [{ runId, text: 'deny' }]);
        assert.equal(status(runId), AgentRunStatus.Running);
        assert.ok(assembly!.repository.listInteractions(OWNER, runId).every((i) => i.status !== 'pending'));
        assert.ok(!assembly!.repository.listEvents(OWNER, runId).some((e) => e.type === AgentRunEventType.InteractionRequested));
        for (const tool of ['check_agent', 'wait_agent'] as const) {
          const view = (await tools.invoke(tool, { runId, timeoutMs: 0 })).run as { lastDeniedPermission: { tool: string; reason: string } };
          assert.equal(view.lastDeniedPermission.tool, 'bash');
          assert.match(view.lastDeniedPermission.reason, /cannot leave its sandbox or ask for approval/);
          assert.equal('pendingPermission' in view, false);
        }
        const finished = completed('Used a cached report');
        assert.ok(finished.status === 'completed');
        finished.resultBundle.permissionDenial = { tool: 'older call', reason: 'Earlier broker denial' };
        executor.settle(runId, finished);
        await waitFor(() => status(runId) === AgentRunStatus.Completed, 'worker completion');
        assert.equal(assembly!.repository.getRun(OWNER, runId)?.resultBundle?.permissionDenial?.tool, 'bash');
        assert.deepEqual(parent.selfTurns(), []);
      } finally { busy.release(); await busy.done; }
      if (watchId) {
        await waitFor(() => delivery(watchId).delivery_status === 'delivered', 'completion wake');
        assert.deepEqual(parent.selfTurns().map(t => t.turnId), [`agent-watch-${watchId}`]);
        assert.match(parent.selfTurns()[0].text, /Used a cached report[\s\S]*Permission denied: bash/);
      } else {
        await settleBackground();
        assert.deepEqual(parent.selfTurns(), []);
      }
    });
  }

  test('a real task question still wakes the parent, accepts its answer, then wakes it with the result', async () => {
    const { runId, watchId } = await delegate('Weekly report');
    parent.reply = async (text) => {
      if (text.includes('Which report?')) await tools.invoke('send_agent_input', { runId, text: 'Weekly' });
    };
    executor.settle(runId, { status: 'waiting', kind: 'user_input', request: { question: 'Which report?' } });
    await waitFor(() => executor.inputs.length, 'parent task answer');
    assert.deepEqual(executor.inputs, [{ runId, text: 'Weekly' }]);
    executor.settle(runId, completed('Weekly report finished'));
    await waitFor(() => delivery(watchId).delivery_status === 'delivered', 'completion');
    const [question] = assembly!.repository.listInteractions(OWNER, runId);
    assert.deepEqual(parent.selfTurns().map(t => t.turnId), [`agent-attention-${question.id}`, `agent-watch-${watchId}`]);
  });

  /** The Parent's turn the Runs are delegated from ('parent-turn', as activeTurns resolves), run to its end on the real hub. */
  async function parentTurn(text: string): Promise<void> {
    const turn = await parent.hub.startTurn({ chatId: PARENT, nodeId: PARENT, text, session: parent.session, turnId: 'parent-turn', ownerUserId: OWNER });
    await turn.done;
  }

  test('Runs delegated with the default wait wake the Parent once its turn ends before they do', async () => {
    const lanes: Array<{ runId: string; watchId: string }> = [];
    parent.reply = async (text) => {
      if (text.includes('Delegate and finish')) lanes.push(await delegate('Waited one', null), await delegate('Waited two', null));
    };
    await parentTurn('Delegate and finish');
    assert.deepEqual(lanes.map((lane) => lane.watchId), [undefined, undefined], 'wait gives no Watch at spawn');
    const watchOf = (runId: string) => assembly!.repository.listActiveWatchesForRun(runId)[0]?.id;
    const watchId = await waitFor(() => watchOf(lanes[0].runId), 'the ended turn to watch its Runs');
    assert.equal(watchOf(lanes[1].runId), watchId, 'the turn\'s Runs share one wake');
    assert.ok(lanes.every((lane) => assembly!.repository.getRun(OWNER, lane.runId)?.completionMode === 'wake'));

    executor.settle(lanes[0].runId, completed('Waited one done'));
    await waitFor(() => status(lanes[0].runId) === AgentRunStatus.Completed, 'the first Run to end');
    await settleBackground();
    assert.deepEqual(parent.selfTurns(), []);
    executor.settle(lanes[1].runId, completed('Waited two done'));
    await waitFor(() => delivery(watchId).delivery_status === 'delivered', 'the wake');
    assert.deepEqual(parent.selfTurns().map((turn) => turn.turnId), [`agent-watch-${watchId}`]);
    assert.match(parent.selfTurns()[0].text, /Waited one done[\s\S]*Waited two done/);
  });

  test('a wait Run already asking a question when the turn ends puts it to the Parent', async () => {
    let runId = '';
    parent.reply = async (text) => {
      if (text.includes('Delegate and finish')) {
        runId = (await delegate('Asking lane', null)).runId;
        executor.settle(runId, { status: 'waiting', kind: 'user_input', request: { question: 'Which report?' } });
        await waitFor(() => assembly!.repository.getRun(OWNER, runId)?.waitingReason === 'user_input', 'the question');
      } else if (text.includes('Which report?')) {
        await tools.invoke('send_agent_input', { runId, text: 'Weekly' });
      }
    };
    await parentTurn('Delegate and finish');
    await waitFor(() => executor.inputs.length, 'the Parent to answer');
    const [question] = assembly!.repository.listInteractions(OWNER, runId);
    assert.deepEqual(executor.inputs, [{ runId, text: 'Weekly' }]);
    assert.deepEqual(parent.selfTurns().map((turn) => turn.turnId), [`agent-attention-${question.id}`]);
  });

  test('a committed legacy permission request on a live attempt fails closed with only the completion wake', async () => {
    const { runId, watchId } = await delegate('Legacy worker');
    const run = assembly!.repository.getRun(OWNER, runId)!;
    const lease = getDb().prepare('SELECT lease_token FROM agent_runs WHERE id = ?').get(runId)!.lease_token as string;
    const pending = assembly!.repository.requestWaitingInteraction(OWNER, runId, run.activeAttemptId, 'permission', PERMISSION, 'legacy', lease);
    assert.ok(pending);
    assembly!.coordinator.events.publishCommitted(pending);
    await waitFor(() => delivery(watchId).delivery_status === 'delivered', 'legacy completion wake');
    assert.equal(status(runId), AgentRunStatus.Failed);
    assert.deepEqual(parent.selfTurns().map(turn => turn.turnId), [`agent-watch-${watchId}`]);
    assert.match(parent.selfTurns()[0].text, /Permission denied: bash/);
    assert.deepEqual(executor.inputs, []);
  });

  test('broker denials reach check, wait and completion wake when the worker failed without a bundle', async () => {
    const { runId, watchId } = await delegate('Denied worker');
    const denial = { tool: 'publish_report', reason: 'Publishing was outside the delegated task' };
    await executor.emit(runId, { type: AgentRunEventType.PermissionDenied, payload: { version: 1, ...denial } });
    // Read from a later turn: the turn that delegated has not seen the result, so its wake stays owed.
    callingTurn = 'later-turn';
    const wait = tools.invoke('wait_agent', { runId, untilTerminal: true, timeoutMs: 5000 });
    executor.settle(runId, { status: 'failed', error: { version: 1, category: 'terminal', code: 'blocked', message: 'Blocked', retryable: false }, recoveryEnvelope: null });
    const check = await tools.invoke('check_agent', { runId });
    for (const response of [check, await wait]) assert.deepEqual((response.run as { lastDeniedPermission: unknown }).lastDeniedPermission, denial);
    await waitFor(() => delivery(watchId).delivery_status === 'delivered', 'failed completion wake');
    assert.deepEqual(parent.selfTurns().map(t => t.turnId), [`agent-watch-${watchId}`]);
    assert.match(parent.selfTurns()[0].text, /Permission denied: publish_report — Publishing was outside the delegated task/);
    assert.deepEqual(assembly!.repository.listInteractions(OWNER, runId), []);
  });

  test('a turn that read the result of the Run it delegated is not woken with it again', async () => {
    for (const tool of ['wait_agent', 'check_agent'] as const) {
      const { runId, watchId } = await delegate(`Read with ${tool}`);
      executor.settle(runId, { status: 'failed', error: { version: 1, category: 'terminal', code: 'blocked', message: 'Blocked', retryable: false }, recoveryEnvelope: null });
      if (tool === 'check_agent') await waitFor(() => assembly!.repository.getRun(OWNER, runId)?.status === 'failed', 'the Run to fail');
      const response = await tools.invoke(tool, tool === 'wait_agent' ? { runId, untilTerminal: true, timeoutMs: 5000 } : { runId });
      assert.equal((response.run as { status: string }).status, 'failed', tool);
      const wake = getDb().prepare('SELECT state, detail FROM wakes WHERE id = ?').get(`agent-watch-${watchId}`);
      assert.deepEqual({ ...wake as object }, { state: 'withdrawn', detail: 'consumed_by_wait' }, tool);
    }
    // A wake still owed would start its turn right away.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(parent.selfTurns(), []);
  });

  const failedRun: AgentRunExecutionOutcome = { status: 'failed', recoveryEnvelope: null,
    error: { version: 1, category: 'terminal', code: 'blocked', message: 'Blocked', retryable: false } };
  const wakeRow = (watchId: string) => {
    const row = getDb().prepare('SELECT state, detail FROM wakes WHERE id = ?').get(`agent-watch-${watchId}`);
    return row ? { ...row as object } : null;
  };

  test('a turn that read its Runs\' results one by one is not woken with them again', async () => {
    const lanes = [await delegate('Read one'), await delegate('Read two')];
    const { watchId } = lanes[0];
    executor.settle(lanes[0].runId, completed('One done'));
    await tools.invoke('wait_agent', { runId: lanes[0].runId, untilTerminal: true, timeoutMs: 5000 });
    assert.equal(delivery(watchId).status, 'active', 'the other Run is still going');
    // The Parent is busy in the turn that reads them, so the wake waits for it.
    const busy = await parent.busyUserTurn('busy-parent');
    try {
      executor.settle(lanes[1].runId, completed('Two done'));
      await waitFor(() => delivery(watchId).status === 'fired', 'the Watch to fire');
      assert.deepEqual(wakeRow(watchId), { state: 'pending', detail: null });
      await tools.invoke('check_agent', { runId: lanes[1].runId });
      assert.deepEqual(wakeRow(watchId), { state: 'withdrawn', detail: 'consumed_by_wait' });
    } finally { busy.release(); await busy.done; }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(parent.selfTurns(), []);
  });

  test('results a later turn of the chat read are not brought again once that turn completed', async () => {
    const lanes = [await delegate('Later one'), await delegate('Later two')];
    const { watchId } = lanes[0];
    // The turn that delegated them read the first; the user's next turn reads the second.
    parent.reply = async (text) => {
      if (!text.includes('Read the first')) return;
      executor.settle(lanes[0].runId, completed('One done'));
      await tools.invoke('wait_agent', { runId: lanes[0].runId, untilTerminal: true, timeoutMs: 5000 });
    };
    await parentTurn('Read the first');
    callingTurn = 'later-turn';
    const later = await parent.busyUserTurn('later-turn');
    try {
      executor.settle(lanes[1].runId, completed('Two done'));
      await tools.invoke('wait_agent', { runId: lanes[1].runId, untilTerminal: true, timeoutMs: 5000 });
      await waitFor(() => delivery(watchId).status === 'fired', 'the Watch to fire');
      assert.deepEqual(wakeRow(watchId), { state: 'pending', detail: null }, 'owed until the turn that read it completes');
    } finally { later.release(); await later.done; }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(wakeRow(watchId), { state: 'withdrawn', detail: 'consumed_by_wait' });
    assert.deepEqual(parent.selfTurns(), []);
  });

  test('a later turn that was stopped, or read only some of the results, leaves the wake owed', async () => {
    for (const ending of ['stopped', 'partial'] as const) {
      const lanes = [await delegate(`${ending} one`), await delegate(`${ending} two`)];
      const { watchId } = lanes[0];
      callingTurn = `later-${ending}`;
      const later = await parent.busyUserTurn(callingTurn);
      for (const lane of lanes) executor.settle(lane.runId, failedRun);
      await waitFor(() => delivery(watchId).status === 'fired', 'the Watch to fire');
      for (const lane of ending === 'stopped' ? lanes : lanes.slice(0, 1)) await tools.invoke('check_agent', { runId: lane.runId });
      if (ending === 'stopped') await parent.hub.cancel(PARENT);
      later.release();
      await later.done.catch(() => {});
      await waitFor(() => delivery(watchId).delivery_status === 'delivered', `the wake (${ending})`);
      assert.equal(parent.selfTurns().filter((turn) => turn.turnId === `agent-watch-${watchId}`).length, 1, ending);
      callingTurn = 'parent-turn';
    }
  });

  test('an unavailable parent denies the command, whereas a genuine user question stays answerable', async () => {
    const { runId } = await delegate('Offline parent', null);
    getDb().prepare("UPDATE nodes SET status = 'archived' WHERE id = ?").run(PARENT);
    executor.settle(runId, { status: 'waiting', kind: 'permission', request: PERMISSION });
    await waitFor(() => executor.inputs.length, 'a denial');
    assert.deepEqual(executor.inputs, [{ runId, text: 'deny' }]);
    executor.settle(runId, { status: 'waiting', kind: 'user_input', request: { question: 'Which report?' } });
    await waitFor(() => assembly!.repository.getRun(OWNER, runId)?.waitingReason === 'user_input', 'the question');
    const question = assembly!.repository.listInteractions(OWNER, runId).at(-1)!;
    await assembly!.routeService.respond(OWNER, runId, question.id, { version: 1, response: { text: 'Weekly' } }, 'answer-report');
    assert.equal(executor.inputs.at(-1)?.text, 'Weekly');
    assert.equal(parent.selfTurns().length, 0);
  });
});
