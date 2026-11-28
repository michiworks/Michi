/**
 * Pi chat work modes (Default / Plan), the contract Claude's chats have
 * (claudeSessionModes.test.ts): Plan refuses every call that is not read-only
 * until the user approves a plan with exit_plan_mode, in every approval mode.
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PiSession } from '../src/agents/pi/PiSession';
import { PiSdkSession } from '../src/agents/pi/PiSdkSession';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { PLAN_MODE_BLOCKED, PLAN_REJECTED } from '../src/agents/pi/piModes';
import { loadPiAi } from '../src/agents/pi/piAi';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { chatOwner, runOwner } from './helpers/owners';

type ApprovalMode = 'ask' | 'trust' | 'yolo';
const bridge = { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null };
const model = { id: 'pi-model', provider: 'deepseek', contextWindow: 1000 };

interface StubAgent { options: any; state: any; controller: AbortController; emit(event: any): void }
type Script = (agent: StubAgent) => Promise<void>;

async function waitFor<T>(read: () => T | undefined, label: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** Michi's host gate for one tool call, as pi-agent-core (and the SDK's tool_call handler) reach it. */
async function gate(agent: StubAgent, name: string, args: unknown): Promise<{ block?: boolean; reason?: string } | undefined> {
  return agent.options.beforeToolCall({ toolCall: { name, id: `call-${name}` }, args }, agent.controller.signal);
}

async function fixture(
  t: TestContext, script: Script, overrides: Record<string, unknown> = {},
  { mode = 'ask', sdk = false }: { mode?: ApprovalMode; sdk?: boolean } = {},
) {
  const realAi: any = await loadPiAi();
  configureRuntimeDeps({
    dataDir: process.env.MICHI_DATA_DIR,
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    providerKeys: { getProviderApiKey: () => 'fake-key' },
    agentConfig: { getAgentConfig: () => ({ provider: 'deepseek' } as any), resolveModel: () => 'pi-model', resolveReasoning: () => undefined },
  });
  t.after(__resetRuntimeDeps);
  t.mock.method(require('../src/agents/permissionPolicy'), 'chatPermissionMode', () => mode);
  t.mock.method(require('../src/services/piMcpConfig'), 'readPiMcpServers', () => []);
  t.mock.method(require('../src/agents/pi/piAi'), 'loadPiAi', async () => ({ ...realAi, clampThinkingLevel: () => 'off' }));
  t.mock.method(require('../src/agents/pi/piProviders'), 'resolvePiModel', async () => model);
  const agents: StubAgent[] = [];
  class Agent implements StubAgent {
    state: any;
    controller = new AbortController();
    prompts: string[] = [];
    subscriber: ((event: any) => void) | undefined;
    constructor(public options: any) { this.state = { ...options.initialState }; agents.push(this); }
    subscribe(fn: (event: any) => void) { this.subscriber = fn; return () => { this.subscriber = undefined; }; }
    emit(event: any) { this.subscriber?.(event); }
    abort() { this.controller.abort(); }
    async prompt(text: string) {
      this.prompts.push(text);
      this.controller = new AbortController();
      await script(this);
      this.emit({ type: 'agent_end' });
    }
  }
  t.mock.method(require('../src/agents/pi/piAi'), 'loadPiAgentCore', async () => ({ Agent }));
  // The SDK kind differs only in its harness; its tool_call handler reaches the same beforeToolCall.
  if (sdk) t.mock.method(PiSdkSession.prototype as any, 'createHarness', async (core: any, options: any) => new core.Agent(options));
  const Kind = sdk ? PiSdkSession : PiSession;
  const session = new Kind('pi-modes-node', {
    bridge, preamble: 'Host prompt.', cwd: '/tmp', workspaceId: null, ownerUserId: null, enableFollowUps: false,
    requestedProvider: 'deepseek', requestedModel: 'pi-model', owner: chatOwner('pi-modes-node'), ...overrides,
  });
  t.after(() => session.dispose().catch(() => {}));
  return { session, agents };
}

/** Collects a turn's events in the background so the test can answer mid-turn. */
function run(session: PiSession, text = 'go') {
  const events: NormalizedEvent[] = [];
  const done = (async () => {
    for await (const event of session.send(text)) events.push(event);
    return events;
  })();
  const review = () => waitFor(() => events.find((event): event is Extract<NormalizedEvent, { kind: 'permission_request' }> =>
    event.kind === 'permission_request'), 'permission_request');
  return { events, done, review };
}

const noScript: Script = async () => {};
const states = (events: NormalizedEvent[]) => events.filter((event): event is Extract<NormalizedEvent, { kind: 'session_state' }> =>
  event.kind === 'session_state');

/** What Plan mode refuses and what it leaves to the approval policy. */
const WRITES: Array<[string, unknown]> = [
  ['write', { path: 'a.txt', content: 'x' }],
  ['edit', { path: 'a.txt', edits: [{ oldText: 'a', newText: 'b' }] }],
  ['bash', { command: 'rm x' }],
  ['bash', { command: 'git commit -m wip' }],
  ['save_artifact', { name: 'plan', content: 'x' }],
];
const READS: Array<[string, unknown]> = [
  ['read', { path: 'a.txt' }],
  ['grep', { pattern: 'a', path: '.' }],
  ['ls', { path: '.' }],
  ['find', { pattern: '*.ts' }],
  ['bash', { command: 'git log --oneline' }],
  ['ask_user', { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }],
];

test('the Pi runtime offers Default and Plan where Kiro lists its agents', async () => {
  const runtime = new PiRuntime(bridge as any);
  assert.equal(runtime.capabilities.modes, true);
  assert.deepEqual((await runtime.listModes('')).map((mode) => [mode.id, mode.label]), [['default', 'Default'], ['plan', 'Plan']]);
});

test('a chat reports its mode and catalog; switching to Plan notifies state listeners', async (t) => {
  const { session } = await fixture(t, noScript);
  const state = session.getSessionState();
  assert.equal(session.currentModeId, 'default');
  assert.deepEqual(state.availableModes?.map((mode) => [mode.id, mode.name]), [['default', 'Default'], ['plan', 'Plan']]);
  assert.equal('modelId' in state || 'reasoning' in state, false, 'the node keeps its model and reasoning');
  const notified: Array<string | null | undefined> = [];
  session.onSessionState(() => notified.push(session.getSessionState().currentModeId));
  await session.setMode('plan');
  assert.equal(session.currentModeId, 'plan');
  assert.deepEqual(notified, ['plan']);
  assert.ok(session.getSessionState().version! > state.version!);
  await session.setMode('plan');
  assert.deepEqual(notified, ['plan'], 'no change, no notification');
  await assert.rejects(session.setMode('acceptEdits'), /Unknown Pi mode/);
});

for (const mode of ['ask', 'trust', 'yolo'] as const) {
  for (const sdk of [false, true]) {
    test(`${mode}${sdk ? ' (SDK session)' : ''}: Plan refuses writes and mutating commands and leaves reads to the policy`, async (t) => {
      const { session, agents } = await fixture(t, noScript, {}, { mode, sdk });
      await session.setMode('plan');
      await run(session).done;
      const agent = agents[0];
      for (const [name, args] of WRITES) {
        assert.deepEqual(await gate(agent, name, args), { block: true, reason: PLAN_MODE_BLOCKED }, `${name} ${JSON.stringify(args)}`);
      }
      for (const [name, args] of READS) {
        const outcome = await gate(agent, name, args);
        // Ask mode asks for every shell command, as in Default; no turn is live to answer it here.
        if (mode === 'ask' && name === 'bash') assert.notEqual(outcome?.reason, PLAN_MODE_BLOCKED, `${name} ${JSON.stringify(args)}`);
        else assert.equal(outcome, undefined, `${name} ${JSON.stringify(args)}`);
      }
      // Back in Default the same writes reach the approval policy again (no plan refusal).
      await session.setMode('default');
      const write = await Promise.race([gate(agent, 'write', WRITES[0][1]), Promise.resolve('pending')]);
      assert.notDeepEqual(write, { block: true, reason: PLAN_MODE_BLOCKED });
    });
  }
}

test('Plan adds no asks: a read runs unasked in YOLO and Trust, and todo and set_title still run', async (t) => {
  for (const mode of ['yolo', 'trust'] as const) {
    const { session, agents } = await fixture(t, noScript, {}, { mode });
    await session.setMode('plan');
    const turn = run(session);
    await turn.done;
    for (const [name, args] of [['read', { path: 'a' }], ['todo', { todos: [] }], ['set_title', { title: 'x' }]] as const) {
      assert.equal(await gate(agents.at(-1)!, name, args), undefined, `${mode} ${name}`);
    }
    assert.equal(turn.events.some((event) => event.kind === 'permission_request'), false);
  }
});

test('a switch during a turn judges the next call and reaches the stream; outside a turn listeners carry it', async (t) => {
  const outcomes: unknown[] = [];
  const { session, agents } = await fixture(t, async (agent) => {
    outcomes.push(await gate(agent, 'write', { path: 'a.txt', content: 'x' }));
    await session.setMode('plan');
    outcomes.push(await gate(agent, 'write', { path: 'a.txt', content: 'x' }));
    await session.setMode('default');
    outcomes.push(await gate(agent, 'write', { path: 'a.txt', content: 'x' }));
  }, {}, { mode: 'yolo' });
  const events = await run(session).done;
  assert.deepEqual(outcomes, [undefined, { block: true, reason: PLAN_MODE_BLOCKED }, undefined]);
  assert.deepEqual(states(events).map((event) => event.state.currentModeId), ['plan', 'default']);
  assert.ok(states(events)[1].state.version! > states(events)[0].state.version!);

  let notified = 0;
  session.onSessionState(() => { notified++; });
  await session.setMode('plan');
  assert.equal(notified, 1);
  assert.equal(agents.length, 1);
});

test('Plan puts its instruction ahead of the turn text and Default does not', async (t) => {
  const { session, agents } = await fixture(t, noScript);
  await session.setMode('plan');
  await run(session, 'make a plan').done;
  const agent = agents[0] as any;
  assert.match(agent.prompts[0], /^\[Plan mode is on\..*exit_plan_mode/s);
  assert.match(agent.prompts[0], /make a plan/);
  await session.setMode('default');
  await run(session, 'now do it').done;
  assert.doesNotMatch(agent.prompts[1], /Plan mode/);
});

test('exit_plan_mode shows the plan with two options; approving ends Plan mode', async (t) => {
  let result: any;
  const { session } = await fixture(t, async (agent) => {
    const tool = agent.state.tools.find((candidate: { name: string }) => candidate.name === 'exit_plan_mode');
    assert.equal(await gate(agent, 'exit_plan_mode', { plan: 'Create hello.txt.' }), undefined);
    result = await tool.execute('call-1', { plan: 'Create hello.txt.' }, agent.controller.signal);
  }, {}, { mode: 'yolo' });
  await session.setMode('plan');
  const turn = run(session);
  const review = await turn.review();
  assert.equal(review.title, 'Approve the plan?');
  assert.equal(review.detail, 'Create hello.txt.');
  assert.deepEqual(review.options.map((option) => [option.optionId, option.name, option.kind]),
    [['reject_once', 'Keep planning', 'reject_once'], ['allow_once', 'Approve plan', 'allow_once']]);
  session.respondToPermission(review.requestId, 'allow_once');
  const events = await turn.done;
  assert.equal(result.content[0].text, 'Plan approved; proceed.');
  assert.equal(session.currentModeId, 'default');
  assert.equal(states(events).at(-1)?.state.currentModeId, 'default');
});

test('exit_plan_mode: rejecting, a timeout and Stop keep planning', async (t) => {
  const results: string[] = [];
  const { session } = await fixture(t, async (agent) => {
    const tool = agent.state.tools.find((candidate: { name: string }) => candidate.name === 'exit_plan_mode');
    for (let i = 0; i < 2; i++) results.push((await tool.execute(`call-${i}`, { plan: 'P' }, agent.controller.signal)).content[0].text);
  }, {}, { mode: 'yolo' });
  t.mock.method(require('../src/agents/approveTimeout'), 'approveTimeoutMs', () => 30);
  await session.setMode('plan');
  const turn = run(session);
  const review = await turn.review();
  session.respondToPermission(review.requestId, 'reject_once');
  const events = await turn.done;
  assert.deepEqual(results, [PLAN_REJECTED, PLAN_REJECTED], 'the second review times out');
  assert.equal(events.filter((event) => event.kind === 'permission_request').length, 2);
  assert.ok(events.some((event) => event.kind === 'permission_resolved'));
  assert.equal(session.currentModeId, 'plan');
});

test('exit_plan_mode answers to the user alone: no session grant or other approval covers it', async (t) => {
  const outcomes: unknown[] = [];
  const { session } = await fixture(t, async (agent) => {
    const tool = agent.state.tools.find((candidate: { name: string }) => candidate.name === 'exit_plan_mode');
    const exit = tool.execute('call-exit', { plan: 'P' }, agent.controller.signal);
    outcomes.push(await gate(agent, 'mcp__docs__lookup', { q: 'x' }));
    assert.equal(session.currentModeId, 'plan', 'the grant did not approve the plan');
    outcomes.push((await exit).content[0].text);
  }, {}, { mode: 'ask' });
  await session.setMode('plan');
  const turn = run(session);
  const exitReview = await turn.review();
  assert.equal(exitReview.title, 'Approve the plan?');
  const other = await waitFor(() => turn.events.find((event): event is Extract<NormalizedEvent, { kind: 'permission_request' }> =>
    event.kind === 'permission_request' && event.requestId !== exitReview.requestId), 'the other tool ask');
  session.respondToPermission(other.requestId, 'allow_session');
  await waitFor(() => outcomes.length === 1 ? true : undefined, 'the other tool to finish');
  assert.equal((session as any).pendingPermissions.size, 1, 'the plan review is still waiting');
  session.respondToPermission(exitReview.requestId, 'reject_once');
  await turn.done;
  assert.deepEqual(outcomes, [undefined, PLAN_REJECTED]);
  assert.equal(session.currentModeId, 'plan');
});

test('outside Plan, exit_plan_mode says so and asks nothing', async (t) => {
  let text = '';
  const { session } = await fixture(t, async (agent) => {
    const tool = agent.state.tools.find((candidate: { name: string }) => candidate.name === 'exit_plan_mode');
    text = (await tool.execute('call-1', { plan: 'P' }, agent.controller.signal)).content[0].text;
  });
  const events = await run(session).done;
  assert.equal(text, 'Not in plan mode');
  assert.equal(events.some((event) => event.kind === 'permission_request'), false);
});

test('Agent Runs, broker sessions and restricted profiles have no Plan mode and no exit_plan_mode tool', async (t) => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['a Run owner', { owner: runOwner('run', 'pi-modes-node') }],
    ['a broker session', { permissionBroker: { requestPermission: async () => 'allow' } }],
    ['a restricted profile', { toolProfile: { restricted: true, allowedToolNames: ['read'] } }],
    ['an assistant profile', { toolProfile: { assistant: true, allowedToolNames: ['read'] } }],
    ['a maintenance profile', { toolProfile: { maintenance: true, allowedToolNames: ['read'] } }],
  ];
  for (const [label, overrides] of cases) {
    const { session, agents } = await fixture(t, noScript, overrides);
    assert.equal(session.currentModeId, null, label);
    assert.deepEqual(session.getSessionState().availableModes, [], label);
    await session.setMode('default');
    await assert.rejects(session.setMode('plan'), /Plan mode is available only in Pi chats, not in Agent Runs or restricted sessions/, label);
    await assert.rejects(session.setMode('bogus'), /Unknown Pi mode/, label);
    assert.equal(session.currentModeId, null, label);
    await run(session).done.catch(() => {});
    const names = (agents[0]?.state.tools ?? []).map((tool: { name: string }) => tool.name);
    assert.equal(names.includes('exit_plan_mode'), false, label);
  }
});

test('a chat with a tool allow-list can still leave Plan mode', async (t) => {
  const { session, agents } = await fixture(t, noScript, { toolProfile: { allowedToolNames: ['read', 'grep'] } });
  await run(session).done;
  assert.ok(agents[0].state.tools.some((tool: { name: string }) => tool.name === 'exit_plan_mode'));
  await session.setMode('plan');
  assert.equal(await gate(agents[0], 'exit_plan_mode', { plan: 'P' }), undefined);
});

// ---------------------------------------------------------------------------
// Approve for me (piApproveForMe.ts): the deterministic tier, judged per call.
// ---------------------------------------------------------------------------

// Captured at load: the mocks of the tests above may still stand on the module.
const REAL_CHAT_APPROVE_FOR_ME = require('../src/agents/permissionPolicy').chatApproveForMe;
const GUARD_OFF = { michiDriven: false, outsideContent: false, outsideSourced: false, background: false };

async function approveFixture(t: TestContext, mode: ApprovalMode, { approve = true, guard = GUARD_OFF }: { approve?: boolean; guard?: Record<string, unknown> } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-afm-session-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The switch is read per call, as the chat store does; the guard likewise.
  const state = { approve, guard };
  t.mock.method(require('../src/agents/permissionPolicy'), 'chatApproveForMe', () => state.approve);
  t.mock.method(require('../src/services/turnGuard'), 'turnGuard', () => state.guard);
  const made = await fixture(t, noScript, { cwd: dir }, { mode });
  const turn = run(made.session);
  await turn.done;
  return { ...made, dir, state, turn };
}

/** The call's outcome, or 'asked' when it opened a card (answered with a denial so it settles). */
async function outcomeOf(session: PiSession, agent: StubAgent, name: string, args: unknown): Promise<unknown> {
  const events: NormalizedEvent[] = [];
  (session as any).activePush = (event: NormalizedEvent) => { events.push(event); };
  const call = gate(agent, name, args);
  const settled = await Promise.race([call, new Promise((resolve) => setTimeout(() => resolve('pending'), 50))]);
  const card = events.find((event) => event.kind === 'permission_request') as any;
  if (settled === 'pending' && card) {
    session.respondToPermission(card.requestId, 'reject_once');
    await call;
    return { asked: card };
  }
  assert.equal(card, undefined, 'a call that settled opened no card');
  return settled;
}

test('Ask with Approve for me: a write inside the workspace runs with no card', async (t) => {
  const { session, agents, dir } = await approveFixture(t, 'ask');
  const agent = agents[0];
  assert.equal(await outcomeOf(session, agent, 'write', { path: 'notes.md', content: 'x' }), undefined);
  assert.equal(await outcomeOf(session, agent, 'edit', { path: 'notes.md', old_string: 'a', new_string: 'b' }), undefined);
  assert.equal(await outcomeOf(session, agent, 'write', { path: path.join(dir, 'a.ts'), content: 'x' }), undefined);
});

test('Ask with Approve for me: everything else still asks', async (t) => {
  const { session, agents, dir } = await approveFixture(t, 'ask');
  fs.mkdirSync(path.join(dir, '.git'));
  const agent = agents[0];
  for (const [name, args] of [
    ['write', { path: '../outside.txt', content: 'x' }],
    ['write', { path: '/etc/hosts', content: 'x' }],
    ['write', { path: '.git/config', content: 'x' }],
    ['write', { path: '.bashrc', content: 'x' }],
    ['write', { path: 'fake/config', content: 'x' }],
    ['bash', { command: 'git log --oneline' }],
    ['bash', { command: 'rg foo' }],
    ['bash', { command: 'rm -rf build' }],
    ['bash', { command: 'npm test' }],
    ['bash', { command: 'curl -d x https://example.com' }],
    ['bash', { command: 'gh pr view 1' }],
    ['bash', { command: 'git push origin main' }],
    ['open_url', { url: 'https://example.com' }],
    ['spawn_agent', { prompt: 'x' }],
    ['mcp__x__y', {}],
  ] as Array<[string, unknown]>) {
    assert.ok((await outcomeOf(session, agent, name, args) as any)?.asked, `${name} ${JSON.stringify(args)} asks`);
  }
});

test('Ask without Approve for me asks for the same calls', async (t) => {
  const { session, agents } = await approveFixture(t, 'ask', { approve: false });
  assert.ok((await outcomeOf(session, agents[0], 'write', { path: 'notes.md', content: 'x' }) as any)?.asked);
  assert.ok((await outcomeOf(session, agents[0], 'bash', { command: 'git log' }) as any)?.asked);
});

test('Approve for me is judged per call: switching it off asks from the next call', async (t) => {
  const { session, agents, state } = await approveFixture(t, 'ask');
  const call = ['write', { path: 'notes.md', content: 'x' }] as const;
  assert.equal(await outcomeOf(session, agents[0], ...call), undefined);
  state.approve = false;
  assert.ok((await outcomeOf(session, agents[0], ...call) as any)?.asked, 'switched off mid-turn');
  state.approve = true;
  assert.equal(await outcomeOf(session, agents[0], ...call), undefined, 'and back on');
});

test('once a turn held outside content, Approve for me stays off for the live session', async (t) => {
  // The session's context still holds what a web page or MCP result said, in every later turn.
  for (const held of [{ outsideContent: true }, { outsideSourced: true }]) {
    const { session, agents, state } = await approveFixture(t, 'ask');
    const call = ['write', { path: 'notes.md', content: 'x' }] as const;
    assert.equal(await outcomeOf(session, agents[0], ...call), undefined);
    state.guard = { ...GUARD_OFF, ...held };
    assert.ok((await outcomeOf(session, agents[0], ...call) as any)?.asked, `a turn that holds it: ${JSON.stringify(held)}`);
    state.guard = GUARD_OFF;
    assert.ok((await outcomeOf(session, agents[0], ...call) as any)?.asked, 'a later turn of the same session still asks');
  }
});

test('a forced ask keeps its card with Approve for me on', async (t) => {
  const { session, agents } = await approveFixture(t, 'ask', { guard: { ...GUARD_OFF, michiDriven: true, outsideContent: true, outsideSourced: true } });
  const outcome = await outcomeOf(session, agents[0], 'bash', { command: 'git push origin main' }) as any;
  assert.ok(outcome?.asked, 'the card opens');
  assert.deepEqual(outcome.asked.options.map((option: any) => option.optionId), ['reject_once', 'allow_once'], 'a forced card answers this one call only');
});

test('Plan mode still blocks a write that Approve for me would allow', async (t) => {
  const { session, agents } = await approveFixture(t, 'ask');
  await session.setMode('plan');
  assert.deepEqual(await gate(agents[0], 'write', { path: 'notes.md', content: 'x' }), { block: true, reason: PLAN_MODE_BLOCKED });
  assert.deepEqual(await gate(agents[0], 'bash', { command: 'rm x' }), { block: true, reason: PLAN_MODE_BLOCKED });
});

test('Trust is unaffected by the Approve for me switch', async (t) => {
  for (const approve of [true, false]) {
    const { session, agents } = await approveFixture(t, 'trust', { approve });
    assert.equal(await outcomeOf(session, agents[0], 'bash', { command: 'npm test' }), undefined);
    assert.equal(await outcomeOf(session, agents[0], 'write', { path: '../x', content: 'x' }), undefined);
  }
});

test('chatApproveForMe, which Pi reads on every call, is off in a turn Michi drives or a workflow step', (t) => {
  configureRuntimeDeps({
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    chatPermissions: { getMode: () => 'ask', getApproveForMe: () => true, hasGrant: () => false, grant: () => {} },
  } as any);
  t.after(__resetRuntimeDeps);
  const chatApproveForMe = REAL_CHAT_APPROVE_FOR_ME;
  let guard: Record<string, unknown> = GUARD_OFF;
  t.mock.method(require('../src/services/turnGuard'), 'turnGuard', () => guard);
  assert.equal(chatApproveForMe(chatOwner('pi-modes-node'), null), true);
  guard = { ...GUARD_OFF, michiDriven: true };
  assert.equal(chatApproveForMe(chatOwner('pi-modes-node'), null), false);
  guard = { ...GUARD_OFF, workflowStep: { access: 'write', autonomy: 'ask', runId: 'r', stepId: 's' } };
  assert.equal(chatApproveForMe(chatOwner('pi-modes-node'), null), false);
});
