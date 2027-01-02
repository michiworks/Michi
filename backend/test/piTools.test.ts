// backend/test/piTools.test.ts
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureRuntimeDeps, __resetRuntimeDeps } from "../src/agents/runtimeDeps";
import { buildPiAgentRunTools, buildPiTools, piSpawnBranches, piToolResultErrorOverride } from "../src/agents/pi/piTools";
import { loadPiTypebox } from "../src/agents/pi/piAi";
import { mapAgentEvent } from "../src/agents/pi/eventMapper";
import { SUBMIT_AGENT_RESULT_TOOL } from "../src/agents/runs/runWorkerTools";
import * as paneInspectionTools from "../src/agents/paneInspectionTools";
import { chatOwner, runOwner } from "./helpers/owners";
import * as workflowStore from "../src/services/workflows/store";
import { scriptWorkflowsFeature } from "../src/services/workflows/featureGate";
import { SUBMIT_RESULT_TOOL, checkStepSchema, openStepResult, runResultSlots, threadResultSlots } from "../src/services/workflows/structuredResult";
import { assistantToolProfile } from "../src/assistant/policy";

const baseCfg = { getAgentConfig: () => ({ runtime: "pi", provider: "x", modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => "", resolveReasoning: () => undefined };
const store = { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null };
// Minimal typebox stand-in: every builder returns a plain object.
const Type: any = new Proxy({}, { get: () => (..._a: any[]) => ({}) });
function opts() {
  return { bridge: {} as any, cwd: "/tmp", parentChatId: "p", workspaceId: null, enableFollowUps: true,
    imageQuota: { usedBytes: 0, limitBytes: 1 } as any, seenPaths: new Set<string>(), Type };
}

test('Pi provides the same offline Michi docs without a global context provider', async t => {
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/agent-runtime-test' });
  t.after(() => __resetRuntimeDeps());
  const tool = buildPiTools(opts()).find((tool: any) => tool.name === 'michi_docs');
  assert.ok(tool);
  const index = await tool.execute('docs-list', {});
  assert.ok(JSON.parse(index.content[0].text).documents.some((doc: any) => doc.id === 'permissions'));
  const read = await tool.execute('docs-read', { action: 'read', docId: 'permissions' });
  assert.match(read.content[0].text, /Always allow this tool/);
  assert.equal((await tool.execute('docs-invalid', { action: 'read', docId: '../config.json' })).isError, true);
});

describe("buildPiTools global-context gating", () => {
  afterEach(() => __resetRuntimeDeps());

  test("includes them when a provider is injected", () => {
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test",
      globalContext: { listThreads: () => ({ status: "ok", text: "" }), searchMessages: () => ({ status: "ok", text: "" }), readNode: () => ({ status: "ok", text: "" }), readNodeOverview: () => ({ status: "ok", text: "" }) } });
    const names = buildPiTools(opts() as any).map((t: any) => t.name);
    for (const n of ["list_threads", "search_messages", "read_node", "read_node_overview"]) assert.ok(names.includes(n), `${n} should be present`);
  });

  test("waits for a provider that answers later (another machine's read), passes machine on, and keeps a read that did not run an error", async () => {
    const seen: unknown[] = [];
    const later = (text: string, isError?: boolean) => new Promise<{ status: string; text: string; isError?: boolean }>((resolve) =>
      setTimeout(() => resolve({ status: isError ? "unreachable" : "ok", text, ...(isError ? { isError } : {}) }), 5));
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test",
      globalContext: {
        listThreads: (_ws, _owner, _target, _current, options) => { seen.push(options?.machine); return later("workspaces on devbox"); },
        searchMessages: (_ws, _owner, _query, _scope, _limit, options) => { seen.push(options?.machine); return later("mini is unreachable", true); },
        readNode: (_ws, _owner, nodeId) => later(`read ${nodeId}`),
        readNodeOverview: (_ws, _owner, nodeId) => later(`overview ${nodeId}`),
      } });
    const tools = buildPiTools({ ...opts(), workspaceId: "ws" } as any);
    const run = (name: string, args: Record<string, unknown>) => tools.find((t: any) => t.name === name).execute("id", args);
    assert.equal((await run("list_threads", { machine: "devbox" })).content[0].text, "workspaces on devbox");
    const search = await run("search_messages", { query: "plan", machine: "mini" });
    assert.equal(search.content[0].text, "mini is unreachable");
    assert.equal(search.isError, true);
    assert.equal((await run("read_node", { nodeId: "remote:dev:n1" })).content[0].text, "read remote:dev:n1");
    assert.equal((await run("read_node_overview", { nodeId: "remote:dev:n1" })).content[0].text, "overview remote:dev:n1");
    assert.deepEqual(seen, ["devbox", "mini"]);
  });
});

describe("buildPiTools bridge gating", () => {
  afterEach(() => __resetRuntimeDeps());

  test("offers a business tool only when the bridge has its effect", () => {
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test" });
    const effects = ["spawn_branches", "save_artifact", "update_artifact"];
    const offered = (bridge: Record<string, unknown>) =>
      buildPiTools({ ...opts(), bridge } as any).map((t: any) => t.name).filter((name: string) => effects.includes(name));
    assert.deepEqual(offered({ spawnBranches: async () => [], saveContext: () => { throw new Error('unexpected artifact write'); }, updateContext: () => { throw new Error('unexpected artifact write'); } }), effects);
    assert.deepEqual(offered({ saveContext: () => { throw new Error('unexpected artifact write'); } }), ["save_artifact"]);
    assert.deepEqual(offered({}), []);
  });
});

describe("spawn_agent with surface thread on Pi", () => {
  test("opens its branches through the session's spawn_branches effect, and its details carry them to the host event", async () => {
    const calls: unknown[] = [];
    const bridge = { spawnBranches: async (args: any) => {
      calls.push(args);
      return args.topics.map((topic: any, index: number) => ({ title: topic.title, prompt: topic.prompt, chatId: `c-${index}`, nodeId: `n-${index}` }));
    } };
    const invoker = { invoke: async (_name: string, args: Record<string, unknown>, meta?: any) =>
      meta?.spawnBranches ? { runs: await meta.spawnBranches(args.topics) } : { run: "headless" } };
    const spawner = piSpawnBranches({ bridge, cwd: "/tmp/w", parentChatId: "p", enableFollowUps: false, ownerUserId: "u" } as any);
    const { Type: schemaType } = await loadPiTypebox();
    const spawnTool = (run: boolean, branches?: typeof spawner) =>
      buildPiAgentRunTools(invoker, schemaType, run, branches).find((t) => t.name === 'spawn_agent');
    const tool = spawnTool(false, spawner);
    assert.ok(tool.parameters.properties.topics);
    for (const headless of [spawnTool(true, spawner), spawnTool(false)]) {
      assert.deepEqual(headless.parameters.properties.surface.anyOf.map((choice: { const: string }) => choice.const), ['headless']);
      assert.equal(headless.parameters.properties.topics, undefined);
      assert.deepEqual(headless.parameters.required, ['task']);
    }
    const topics = [{ title: "A", prompt: "a" }];
    const result = await tool.execute("call-1", { surface: "thread", topics });
    assert.deepEqual(calls, [{ parentChatId: "p", cwd: "/tmp/w", enableFollowUps: false, ownerUserId: "u", topics }]);
    assert.deepEqual(result.details.created, [{ title: "A", prompt: "a", chatId: "c-0", nodeId: "n-0" }]);
    const mapped = [...mapAgentEvent({ type: "tool_execution_end", toolCallId: "call-1", toolName: "spawn_agent", result, isError: false },
      { cumulative: { inputTokens: 0, outputTokens: 0, totalCost: 0 }, contextWindow: 1000, runStartMs: 0 })];
    assert.deepEqual(mapped.filter((event) => event.kind === "host_event"),
      [{ kind: "host_event", type: "spawn_branches", payload: { topics: result.details.created } }]);
    const headless = await tool.execute("call-2", { agentId: "a", task: "t" });
    assert.deepEqual(headless.details, { run: "headless" }, "a headless spawn gets no spawn_branches effect");
    assert.equal(calls.length, 1);
    // Where the session may not branch, there is no effect to hand over.
    assert.equal(piSpawnBranches({ bridge, cwd: "/", parentChatId: "p", enableFollowUps: true, toolProfile: { allowedToolNames: ["spawn_agent"] } } as any), undefined);
    assert.equal(piSpawnBranches({ bridge: {}, cwd: "/", parentChatId: "p", enableFollowUps: true } as any), undefined);
  });
});

describe("buildPiTools send_to_thread", () => {
  afterEach(() => __resetRuntimeDeps());

  test("refuses before asking when the session has no workspace binding", async () => {
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test" });
    let asked = 0;
    const tool = buildPiTools({
      ...opts(),
      owner: chatOwner("n-a"),
      requestUserInput: async () => { asked += 1; return []; },
    } as any).find((t: any) => t.name === "send_to_thread");
    const result = await tool.execute("call-1", { nodeId: "n-b", text: "hi" });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /^SOURCE_UNAVAILABLE/);
    assert.equal(asked, 0);
  });
});

describe("Pi tool result error propagation", () => {
  test("does not override successful or already-failed tool executions", () => {
    assert.equal(piToolResultErrorOverride({ result: { isError: false }, isError: false }), undefined);
    assert.equal(piToolResultErrorOverride({ result: { isError: true }, isError: true }), undefined);
  });
});

describe("Pi session-bound Agent tools", () => {
  afterEach(() => __resetRuntimeDeps());

  test("registers generic Agent tools only from the supplied session invoker", () => {
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test" });
    const invoker = { invoke: async () => ({ ok: true }) };
    const enabled = buildPiTools({ ...opts(), agentRunTools: invoker } as any).map((tool: any) => tool.name);
    const disabled = buildPiTools(opts() as any).map((tool: any) => tool.name);
    assert.ok(enabled.includes("spawn_agent"));
    assert.ok(!disabled.includes("spawn_agent"));
    // No user confirms a delegation policy card in a Run.
    const run = buildPiTools({ ...opts(), owner: runOwner("run-a", "attempt-a"), agentRunTools: invoker } as any).map((tool: any) => tool.name);
    assert.ok(enabled.includes("propose_delegation_policy"));
    assert.ok(run.includes("spawn_agent") && !run.includes("propose_delegation_policy"));
  });

  test("submit_agent_result is Run-only and forwards the exact Attempt owner", async () => {
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test" });
    const owner = runOwner("run-a", "attempt-a");
    const submissions: any[] = [];
    const profile = {
      allowedToolNames: [SUBMIT_AGENT_RESULT_TOOL],
      runWorkerTools: { submitAgentResult: (actualOwner: unknown, payload: unknown) => {
        submissions.push([actualOwner, payload]);
        return payload;
      } },
    };
    const runTools = buildPiTools({ ...opts(), owner, toolProfile: profile } as any);
    const chatTools = buildPiTools({ ...opts(), owner: chatOwner("node-a"), toolProfile: profile } as any);
    const submit = runTools.find((tool: any) => tool.name === SUBMIT_AGENT_RESULT_TOOL);
    assert.ok(submit);
    assert.equal(chatTools.some((tool: any) => tool.name === SUBMIT_AGENT_RESULT_TOOL), false);
    await submit.execute("tool-call-a", { version: 1, status: "completed" });
    assert.deepEqual(submissions, [[owner, { version: 1, status: "completed" }]]);
  });
});

describe("Pi submit_result", () => {
  const SCHEMA = { type: "object", properties: { verdict: { type: "string" } }, required: ["verdict"] };
  const submitOf = (extra: Record<string, unknown>) =>
    buildPiTools({ ...opts(), ...extra } as any).find((tool: any) => tool.name === SUBMIT_RESULT_TOOL);
  const open = (slots: typeof runResultSlots, key: string) => {
    const checked = checkStepSchema(SCHEMA);
    assert.ok(checked.ok);
    const step = openStepResult(checked.schema, checked.validate, "tool");
    slots.open(key, step);
    return step;
  };
  const branches = new Set<string>();
  const patched = workflowStore as unknown as { isScriptRunBranch: (nodeId: string) => boolean };
  const original = patched.isScriptRunBranch;

  afterEach(() => {
    __resetRuntimeDeps();
    scriptWorkflowsFeature.apply(null);
    patched.isScriptRunBranch = original;
    branches.clear();
  });
  const setup = () => {
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test" });
    patched.isScriptRunBranch = (nodeId) => branches.has(nodeId);
  };

  test("a Run offers it only when its allow-list has it, and the step is looked up per call", async () => {
    setup();
    const owner = runOwner("run-s", "attempt-s");
    assert.equal(submitOf({ owner, toolProfile: { allowedToolNames: [SUBMIT_AGENT_RESULT_TOOL] } }), undefined);
    const tool = submitOf({ owner, toolProfile: { allowedToolNames: [SUBMIT_RESULT_TOOL] } });
    assert.ok(tool);
    assert.equal(tool.name, SUBMIT_RESULT_TOOL);

    const none = await tool.execute("c0", { value: { verdict: "ok" } });
    assert.equal(none.isError, true);
    assert.match(none.content[0].text, /No workflow step here/);

    const step = open(runResultSlots, owner.key);
    try {
      const bad = await tool.execute("c1", { value: { verdict: 1 } });
      assert.equal(bad.isError, true);
      assert.match(bad.content[0].text, /does not match the schema/);
      assert.equal(step.done, false);
      const good = await tool.execute("c2", { value: { verdict: "APPROVED" } });
      assert.equal(good.isError, undefined);
      assert.match(good.content[0].text, /Result accepted/);
      assert.deepEqual(good.details, { accepted: true });
      assert.equal(step.done, true);
      assert.deepEqual(step.value, { verdict: "APPROVED" });
    } finally {
      runResultSlots.close(owner.key, step);
    }
  });

  test("a script workflow's branch chat offers it with the feature on; the slot is checked per call", async () => {
    setup();
    branches.add("branch-1");
    const owner = chatOwner("branch-1");
    assert.equal(submitOf({ owner }), undefined, "the feature is off");
    scriptWorkflowsFeature.apply({ enableAgentRuns: true });
    const tool = submitOf({ owner });
    assert.ok(tool);
    assert.equal(submitOf({ owner: chatOwner("plain-chat") }), undefined);
    assert.equal(submitOf({}), undefined);

    const none = await tool.execute("c0", { value: { verdict: "ok" } });
    assert.equal(none.isError, true);
    assert.match(none.content[0].text, /No workflow step here is asking for a result now/);

    const step = open(threadResultSlots, "branch-1");
    try {
      assert.match((await tool.execute("c1", { value: { verdict: "ok" } })).content[0].text, /Result accepted/);
      assert.equal(step.done, true);
    } finally {
      threadResultSlots.close("branch-1", step);
    }
  });

  test("the assistant and maintenance catalogs never carry it", () => {
    setup();
    scriptWorkflowsFeature.apply({ enableAgentRuns: true });
    branches.add("branch-1");
    const owner = chatOwner("branch-1");
    assert.equal(submitOf({ owner, toolProfile: assistantToolProfile("main") }), undefined);
    assert.equal(submitOf({ owner, toolProfile: assistantToolProfile("checkin") }), undefined);
    assert.equal(submitOf({ owner, toolProfile: { maintenance: true } }), undefined);
    assert.equal(submitOf({ owner: runOwner("run-m", "attempt-m"), toolProfile: { maintenance: true, allowedToolNames: [SUBMIT_RESULT_TOOL] } }), undefined);
  });
});

describe("Pi task tools", () => {
  afterEach(() => __resetRuntimeDeps());

  test("a chat gets open_task_database and list_tasks; opening the task database runs one call at a time", () => {
    configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: "/tmp/agent-runtime-test" });
    const tools = buildPiTools({ ...opts(), owner: { mode: "interactive", key: "node-a" } } as any);
    const open = tools.find((tool: any) => tool.name === "open_task_database");
    const list = tools.find((tool: any) => tool.name === "list_tasks");
    assert.ok(tools.find((tool: any) => tool.name === "read_home"));
    assert.equal(tools.find((tool: any) => tool.name === "edit_home")?.executionMode, "sequential");
    for (const name of ["create_database", "configure_database"]) {
      assert.equal(tools.find((tool: any) => tool.name === name)?.executionMode, "sequential");
    }
    assert.ok(open, "open_task_database");
    assert.ok(list, "list_tasks");
    assert.equal(open.executionMode, "sequential");
    assert.equal(list.executionMode, undefined);
  });
});

test('Pi file tools read skill folders outside the workspace but never write them', async (t) => {
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/agent-runtime-test' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-skill-roots-'));
  t.after(() => { __resetRuntimeDeps(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const workspace = path.join(tmp, 'workspace');
  const library = path.join(tmp, 'skills');
  const skillFile = path.join(library, 'notes', 'SKILL.md');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.dirname(skillFile), { recursive: true });
  fs.writeFileSync(skillFile, '---\nname: notes\ndescription: Notes\n---\nKEEP-NOTES-4512\n');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'SECRET');
  fs.writeFileSync(path.join(workspace, 'own.md'), 'own');
  const seenPaths = new Set<string>();
  const tools = buildPiTools({ ...opts(), cwd: workspace, seenPaths, skillReadRoots: () => [library] });
  const run = (name: string, args: object) => tools.find((tool: any) => tool.name === name).execute(`${name}-call`, args);

  assert.match((await run('read', { path: skillFile })).content[0].text, /KEEP-NOTES-4512/);
  assert.equal(seenPaths.size, 0, 'a skill file read unlocks no write');
  assert.match((await run('ls', { path: path.dirname(skillFile) })).content[0].text, /SKILL\.md/);
  assert.match((await run('grep', { pattern: 'KEEP-NOTES', path: library })).content[0].text, /^notes\/SKILL\.md:5:KEEP-NOTES-4512/);
  assert.match((await run('find', { pattern: '**/SKILL.md', path: library })).content[0].text, /^notes\/SKILL\.md$/);
  await run('read', { path: 'own.md' });
  assert.deepEqual([...seenPaths], [path.join(workspace, 'own.md')], 'workspace reads behave as before');

  for (const outside of [path.join(tmp, 'secret.txt'), `${library}/notes/../../secret.txt`]) {
    assert.match((await run('read', { path: outside })).content[0].text, /outside the workspace/);
  }
  assert.match((await run('write', { path: skillFile, content: 'replaced' })).content[0].text, /outside the workspace/);
  assert.match((await run('edit', { path: skillFile, old_string: 'KEEP', new_string: 'LOSE' })).content[0].text, /outside the workspace/);
  assert.match(fs.readFileSync(skillFile, 'utf8'), /KEEP-NOTES-4512/);
});

test('Pi forwards arbitrary artifact paths to the bridge', async (t) => {
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/agent-runtime-test' });
  t.after(() => __resetRuntimeDeps());
  let received: any;
  const tool = buildPiTools({ ...opts(), bridge: { saveContext: (args: any) => {
    received = args;
    return { name: args.name, filePath: args.path, size: 5 };
  } } }).find((tool: any) => tool.name === 'save_artifact');
  assert.ok(tool);
  await tool.execute('save-file', { name: 'shot', path: '.attachments/shot.png' });
  assert.equal(received.path, '.attachments/shot.png');
  assert.equal(received.body, undefined);
});

test('Pi passes workflowRunId, stepId and part on to the pane tools', async (t) => {
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/agent-runtime-test' });
  const tools = paneInspectionTools as unknown as Record<string, unknown>;
  const originals = { inspectPaneTool: tools.inspectPaneTool, readPaneOutputTool: tools.readPaneOutputTool, waitPaneTool: tools.waitPaneTool };
  const seen: Record<string, Record<string, unknown>> = {};
  for (const [fn, name] of [['inspectPaneTool', 'inspect_pane'], ['readPaneOutputTool', 'read_pane_output'], ['waitPaneTool', 'wait_pane']]) {
    tools[fn] = (_binding: unknown, args: Record<string, unknown>) => {
      seen[name] = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
      return { content: [{ type: 'text', text: 'ok' }] };
    };
  }
  t.after(() => { Object.assign(tools, originals); __resetRuntimeDeps(); });
  const piTools = buildPiTools({ ...opts(), owner: chatOwner('n-a') } as any);
  const run = (name: string, args: object) => piTools.find((tool: any) => tool.name === name).execute(`${name}-call`, args);

  await run('inspect_pane', { workflowRunId: 'wfr_1', stepId: 'review' });
  await run('read_pane_output', { workflowRunId: 'wfr_1', stepId: 'review', part: 'inputs', pageCursor: '3', limitBytes: 100 });
  await run('wait_pane', { workflowRunId: 'wfr_1', stepId: 'review', until: 'step_settled', cursor: 'r41', timeoutMs: 500 });
  assert.deepEqual(seen, {
    inspect_pane: { workflowRunId: 'wfr_1', stepId: 'review' },
    read_pane_output: { workflowRunId: 'wfr_1', stepId: 'review', part: 'inputs', pageCursor: '3', limitBytes: 100 },
    wait_pane: { workflowRunId: 'wfr_1', stepId: 'review', until: 'step_settled', cursor: 'r41', timeoutMs: 500 },
  });
});
