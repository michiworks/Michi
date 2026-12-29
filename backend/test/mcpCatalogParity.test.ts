import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import Ajv from 'ajv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveShowImage } from 'michi-runtime/internal/core/showImage';
import { McpSlotRegistry, buildMcpServerForSlot } from '../src/services/mcpServer';
import { createAgentToolBridge } from '../src/agents/toolBridge';
import { buildPiTools } from '../src/agents/pi/piTools';
import { loadPiAi, loadPiTypebox } from '../src/agents/pi/piAi';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { AGENT_RUN_TOOL_NAMES } from '../src/agents/runToolBridge';
import { RUN_EXTERNAL_TOOL_NAMES } from 'michi-runtime/internal/contract/tools';
import { scriptWorkflowsFeature } from '../src/services/workflows/featureGate';
import { stepsFeature } from '../src/agents/stepsTool';
import { chatOwner, runOwner } from './helpers/owners';

const callbacks = { onSpawnBranches: async () => [], onSaveArtifact: () => { throw new Error('unexpected artifact write'); }, onUpdateArtifact: () => { throw new Error('unexpected artifact write'); } };
const store = { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null };
const baseCfg = { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined };
async function connect(t: any, supplied: Record<string, unknown> = {}) {
  const slot = new McpSlotRegistry().create('catalog', '/tmp', null, { ...callbacks, ...supplied } as any);
  const server = buildMcpServerForSlot(slot);
  const client = new Client({ name: 'catalog-fixture', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(a); await client.connect(b);
  return client;
}
async function catalog(t: any, supplied: Record<string, unknown> = {}) {
  const client = await connect(t, supplied);
  return client.getServerCapabilities()?.tools ? (await client.listTools()).tools : [];
}
// Canonicalize equivalent native encodings while retaining all constraints.
function normalize(value: any): any {
  if (Array.isArray(value)) return value.map(normalize);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, any> = {};
  for (const [key, item] of Object.entries(value)) {
    if (['$schema', '__tool_use_purpose', '~optional'].includes(key)) continue;
    if (key === 'required') {
      const required = (item as string[]).filter(name => name !== '__tool_use_purpose').sort();
      if (required.length) out.required = required;
    } else out[key] = normalize(item);
  }
  if (out.additionalProperties && typeof out.additionalProperties === 'object' && !Object.keys(out.additionalProperties).length) out.additionalProperties = true;
  if (out.anyOf?.every((entry: any) => typeof entry.const === 'string')) {
    out.type = 'string'; out.enum = out.anyOf.map((entry: any) => entry.const); delete out.anyOf;
  }
  if (out.const !== undefined && !out.type) out.type = typeof out.const === 'number' ? 'integer' : typeof out.const;
  // Zod emits these representable integer bounds; TypeBox uses integer itself.
  if (out.type === 'integer' && out.maximum === Number.MAX_SAFE_INTEGER) delete out.maximum;
  if (out.type === 'integer' && out.minimum === Number.MIN_SAFE_INTEGER) delete out.minimum;
  return out;
}

test('real SDK catalogs and real TypeBox schemas share navigation, Agent Run and result contracts', async t => {
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/mcp-parity',
    globalContext: { listThreads: () => ({ status: 'ok', text: '' }), searchMessages: () => ({ status: 'ok', text: '' }), readNode: () => ({ status: 'ok', text: '' }), readNodeOverview: () => ({ status: 'ok', text: '' }) } });
  t.after(() => __resetRuntimeDeps());
  const pi: any = await loadPiAi();
  const owner = runOwner('run-fixture', 'attempt-fixture');
  const invoker = { invoke: async () => ({ ok: true }) } as any;
  // Both catalogs offer a Run the external tools it was granted, behind its permission broker.
  const runPermissionBroker = { requestPermission: async () => 'allow_once' } as any;
  const granted = ['submit_agent_result', ...RUN_EXTERNAL_TOOL_NAMES];
  const profile = { allowedToolNames: granted, runWorkerTools: { submitAgentResult: () => ({}) } };
  // As the MCP catalog's onSpawnBranches: spawn_agent offers surface "thread" where branches can be made.
  const commonOpts = { bridge: { spawnBranches: async () => [] } as any, cwd: '/tmp', parentChatId: 'p', workspaceId: null, enableFollowUps: true,
    imageQuota: { usedBytes: 0, limitBytes: 1 } as any, seenPaths: new Set<string>(), Type: (await loadPiTypebox()).Type, agentRunTools: invoker,
    owner: chatOwner('node-fixture') };
  const piTools = [...buildPiTools(commonOpts), ...buildPiTools({ ...commonOpts, owner, toolProfile: profile, runPermissionBroker } as any)];
  const mcpTools = await catalog(t, { agentRuns: invoker });
  const runTools = await catalog(t, { owner, onSubmitAgentResult: () => ({}), runPermissionBroker, exposedToolNames: new Set(granted) });
  for (const name of ['list_threads', 'search_messages', 'read_node', 'read_node_overview', 'read_conversation_updates', 'report_conversation_no_change', 'inspect_pane', 'read_pane_output', 'list_panes', 'wait_pane', 'send_to_thread', 'show_to_user', 'list_tasks', 'open_task_database', 'list_artifacts', 'search_artifacts', 'delete_artifact', ...AGENT_RUN_TOOL_NAMES, 'submit_agent_result']) {
    const mcp = [...mcpTools, ...runTools].find(tool => tool.name === name)!;
    const tool = piTools.find(tool => tool.name === name)!;
    assert.ok(mcp, `${name} missing in real MCP listTools`); assert.ok(tool, `${name} missing in Pi tools`);
    assert.equal(tool.description, mcp.description, name);
    assert.deepEqual(normalize(JSON.parse(JSON.stringify(tool.parameters))), normalize(mcp.inputSchema), name);
  }
  for (const schema of [mcpTools.find(tool => tool.name === 'propose_delegation_policy')!.inputSchema,
    piTools.find(tool => tool.name === 'propose_delegation_policy')!.parameters]) {
    const accepts = new Ajv({ strict: false }).compile(schema);
    const upsert = { taskClass: 'review', profile: { runtimeId: 'codex', modelId: 'model' }, access: 'read' };
    for (const change of [{ upsert }, { upsert: { ...upsert, profile: 'existing' } }, { remove: 'review' }]) {
      assert.equal(accepts({ change, __tool_use_purpose: 'Change the review rule' }), true);
    }
    for (const change of [{}, { upsert, remove: 'review' }, { upsert, limits: {} },
      { upsert: { ...upsert, profile: { runtimeId: 'codex' } } }]) {
      assert.equal(accepts({ change, __tool_use_purpose: 'Change the review rule' }), false);
    }
    assert.equal(accepts({ policy: {}, __tool_use_purpose: 'Change the review rule' }), false);
  }
  const search = mcpTools.find(tool => tool.name === 'search_messages')!;
  const ajv = new Ajv({ strict: false }); const validate = ajv.compile(search.inputSchema);
  assert.equal(validate({ query: 'x', limit: 50 }), true);
  for (const limit of [0, 1.5, 51]) assert.equal(validate({ query: 'x', limit }), false);
  const piSearch = piTools.find(tool => tool.name === 'search_messages');
  const piArgs = (limit: unknown) => pi.validateToolArguments(piSearch, { name: piSearch.name, arguments: { query: 'x', limit, __tool_use_purpose: 'search' } });
  for (const limit of [0, 51]) assert.throws(() => piArgs(limit));
  // Pi 1.5 (pi-schema) coerces loose arguments before validating: a fractional
  // integer is truncated instead of rejected, so it can never exceed the bounds.
  assert.equal(piArgs(1.5).limit, 1);
});

test('with Workflows on, MCP and Pi give the pane tools the same workflow run fields', async t => {
  scriptWorkflowsFeature.apply({ enableScriptWorkflows: true, enableAgentRuns: true });
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/mcp-parity' });
  t.after(() => {
    __resetRuntimeDeps();
    scriptWorkflowsFeature.apply(null);
  });
  const piTools = buildPiTools({ bridge: {} as any, cwd: '/tmp', parentChatId: 'p', workspaceId: null, enableFollowUps: true,
    imageQuota: { usedBytes: 0, limitBytes: 1 } as any, seenPaths: new Set<string>(), Type: (await loadPiTypebox()).Type, owner: chatOwner('node-fixture') });
  const mcpTools = await catalog(t);
  for (const [name, fields] of [['inspect_pane', ['workflowRunId', 'stepId']], ['read_pane_output', ['workflowRunId', 'stepId', 'part']], ['wait_pane', ['workflowRunId', 'stepId']]] as const) {
    const mcp = mcpTools.find(tool => tool.name === name)!;
    const tool = piTools.find(tool => tool.name === name)!;
    assert.equal(tool.description, mcp.description, name);
    assert.deepEqual(normalize(JSON.parse(JSON.stringify(tool.parameters))), normalize(mcp.inputSchema), name);
    for (const field of fields) assert.ok(field in (mcp.inputSchema.properties as object), `${name}.${field}`);
  }
  const until = (mcpTools.find(tool => tool.name === 'wait_pane')!.inputSchema.properties as any).until;
  assert.deepEqual(normalize(until).enum, ['changed', 'terminal', 'step_settled', 'run_terminal', 'needs_input']);
});

test('with Steps on, a chat has the same steps tool on MCP and Pi, and an Agent Run has none', async t => {
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/mcp-parity' });
  t.after(() => { __resetRuntimeDeps(); stepsFeature.apply(null); });
  const run = runOwner('run-fixture', 'attempt-fixture');
  const Type = (await loadPiTypebox()).Type;
  const pi = (owner: ReturnType<typeof chatOwner>) => buildPiTools({ bridge: {} as any, cwd: '/tmp', parentChatId: 'p', workspaceId: null, enableFollowUps: true,
    imageQuota: { usedBytes: 0, limitBytes: 1 } as any, seenPaths: new Set<string>(), Type, owner, todoList: { items: [] } as any });
  const names = (tools: Array<{ name: string }>) => tools.map(tool => tool.name).filter(name => name === 'steps' || name === 'todo');
  assert.deepEqual([names(await catalog(t)), names(pi(chatOwner('node-fixture')))], [[], ['todo']], 'off: nothing new');

  stepsFeature.apply({ enableSteps: true });
  const mcp = (await catalog(t)).find(tool => tool.name === 'steps')!;
  const tool = pi(chatOwner('node-fixture')).find(tool => tool.name === 'steps')!;
  assert.equal(tool.description, mcp.description);
  assert.deepEqual(normalize(JSON.parse(JSON.stringify(tool.parameters))), normalize(mcp.inputSchema));
  assert.deepEqual(names(pi(chatOwner('node-fixture'))), ['steps'], 'one list per reply: not Pi’s own too');
  assert.deepEqual(names(pi(run)), ['todo']);
  assert.deepEqual(names(await catalog(t, { owner: run, onSubmitAgentResult: () => ({}) })), []);
  assert.deepEqual(names(await catalog(t, { exposedToolNames: new Set(['read_node']) })), [], 'an allow-list has to name it');

  const args = { steps: [{ text: 'Find the cause', status: 'in_progress' }, { text: 'Fix it', status: 'pending' }] };
  const answer: any = await (await connect(t)).callTool({ name: 'steps', arguments: args });
  assert.deepEqual([answer.content, (await tool.execute('call', args)).content], [[{ type: 'text', text: 'Shown.' }], [{ type: 'text', text: 'Shown.' }]]);
});

test('unsupported optional MCP capabilities are absent even when explicitly allowlisted', async t => {
  const tools = await catalog(t, { exposedToolNames: new Set(['show_image', 'ask_user']) });
  for (const name of ['show_image', 'ask_user']) assert.equal(tools.some(tool => tool.name === name), false, name);
  const enabled = await catalog(t, { exposedToolNames: new Set(['show_image', 'ask_user']),
    onShowImage: () => ({ error: 'fixture' }), onAskUser: async () => ({}) });
  assert.deepEqual(enabled.map(tool => tool.name).sort(), ['ask_user', 'show_image']);
});

test('invalid arguments get the same text from the SDK McpServer as from the host', async t => {
  const client = await connect(t);
  const invalid: any = await client.callTool({ name: 'save_artifact', arguments: { name: 'bad', body: 7 } });
  assert.equal(invalid.isError, true);
  // mcpMountEndToEnd's text for the host: zod's issues as JSON, as with MCP SDK 1.29
  // (1.32's McpServer would say "Invalid input: expected string, received number at body").
  assert.equal(invalid.content.map((part: any) => part.text).join(''), 'MCP error -32602: Input validation error: Invalid arguments for tool save_artifact: '
    + JSON.stringify([{ expected: 'string', code: 'invalid_type', path: ['body'], message: 'Invalid input: expected string, received number' }], null, 2));
});

test('side-effect tools answer the model the same on MCP and Pi', async t => {
  configureRuntimeDeps({ historyStore: store as any, agentConfig: baseCfg, dataDir: '/tmp/mcp-parity' });
  t.after(() => __resetRuntimeDeps());
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'side-effect-parity-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'shot.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  let stored = true;
  const branches = (topics: Array<{ title: string; prompt: string }>) => topics.map((topic, i) => ({ ...topic, chatId: `child-${i}`, nodeId: `child-${i}` }));
  const artifact = (name: string) => stored ? { id: 'ctx-1', name, filePath: `/tmp/${name}.md`, size: 4 } : { error: { code: 'NOT_FOUND', message: `artifact @${name} does not exist. Fix: create it with save_artifact` } };
  const client = await connect(t, {
    onSpawnBranches: async (topics: any) => branches(topics),
    onSaveArtifact: (name: string) => artifact(name),
    onUpdateArtifact: (name: string) => artifact(name),
    onShowImage: (input: string) => {
      const r = resolveShowImage(cwd, input);
      return r.ok ? { relPath: r.relPath, mimeType: r.mimeType, size: r.size } : { error: r.error };
    },
  });
  const piTools = buildPiTools({
    bridge: {
      spawnBranches: async (args: any) => branches(args.topics),
      saveContext: (args: any) => artifact(args.name),
      updateContext: (args: any) => artifact(args.name),
    } as any,
    cwd, parentChatId: 'p', workspaceId: null, enableFollowUps: true, imageQuota: { usedBytes: 0, limitBytes: 1 } as any,
    seenPaths: new Set<string>(), Type: (await loadPiTypebox()).Type, owner: chatOwner('node-fixture'),
  });
  const text = (result: any) => result.content.map((part: any) => part.text).join('');
  const viaPi = async (name: string, args: Record<string, unknown>) => {
    try { return text(await piTools.find((tool: any) => tool.name === name).execute('call-1', args)); }
    catch (error) { return (error as Error).message; }
  };
  const viaMcp = async (name: string, args: Record<string, unknown>) => text(await client.callTool({ name, arguments: args }));
  const calls: Array<[string, Record<string, unknown>]> = [
    ['spawn_branches', { topics: [{ title: 'A', prompt: 'Explore A' }, { title: 'B', prompt: 'Explore B' }] }],
    ['spawn_branches', { topics: [{ title: 'A', prompt: 'Explore A' }] }],
    ['save_artifact', { name: ' notes ', body: 'text' }],
    ['save_artifact', { name: 'notes', body: 'text', path: 'notes.md' }],
    ['update_artifact', { name: ' notes ', body: 'more' }],
    ['show_image', { path: 'shot.png' }],
    ['show_image', { path: 'missing.png' }],
  ];
  for (const [name, args] of calls) assert.equal(await viaPi(name, args), await viaMcp(name, args), `${name} ${JSON.stringify(args)}`);
  stored = false;
  for (const [name, args] of [['save_artifact', { name: 'notes', body: 'text' }], ['update_artifact', { name: 'gone', body: 'more' }]] as const) {
    assert.equal(await viaPi(name, args), await viaMcp(name, args), `${name} when the bridge refuses`);
  }
});

test('artifact refusals give a working fix and branch refusals preserve partial success', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-errors-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'workspace');
  fs.mkdirSync(cwd);
  const outside = path.join(dir, 'design.xlsx');
  fs.writeFileSync(outside, 'data');
  fs.writeFileSync(path.join(cwd, 'hotels.xlsx'), 'data');
  const bridge = createAgentToolBridge({ createChild: async ({ title }) => {
    if (title === 'B') throw new Error('private database details');
    return { chatId: 'child-a', nodeId: 'node-a' };
  } });
  const client = await connect(t, {
    onSaveArtifact: (name: string, body?: string, path?: string) => bridge.saveContext({ cwd, name, body, path }),
    onUpdateArtifact: (name: string, body: string) => bridge.updateContext({ cwd, name, body }),
    onSpawnBranches: (topics: Array<{ title: string; prompt: string }>) => bridge.spawnBranches({ parentChatId: 'parent', cwd, enableFollowUps: true, topics }),
  });
  const check = async (name: string, args: Record<string, unknown>, text: string, isError = true) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(result.isError), isError);
    assert.deepEqual(result.content, [{ type: 'text', text }]);
  };
  await t.test('existing spreadsheet with a Chinese name', () => check('save_artifact', { name: '云岛花园123处-20000101', path: 'hotels.xlsx' },
    'Saved artifact: @云岛花园123处-20000101', false));
  await t.test('name with a space', () => check('save_artifact', { name: 'hotel list', path: 'hotels.xlsx' },
    'INVALID_ARGUMENT: name "hotel list" may contain only letters of any language, digits, _ and -, with no spaces or other punctuation. Fix: rename it, for example to "hotel-list"'));
  const externalError = `INVALID_ARGUMENT: path "${outside}" is outside this workspace (${cwd}). Fix: copy the file into the workspace and pass that path`;
  const args = { name: 'garden-metrics-design', path: outside };
  await t.test('absolute external path', () => check('save_artifact', args, externalError));
  await t.test('agent follows the copy-and-retry instruction', async () => {
    await check('save_artifact', args, externalError);
    fs.copyFileSync(outside, path.join(cwd, 'design.xlsx'));
    await check('save_artifact', { ...args, path: 'design.xlsx' }, 'Saved artifact: @garden-metrics-design', false);
  });
  await t.test('missing document', () => check('update_artifact', { name: 'x', body: 'v2' },
    'NOT_FOUND: artifact @x does not exist. Fix: create it with save_artifact'));
  const topics = ['A', 'B'].map(title => ({ title, prompt: 'Go' }));
  await t.test('partial branch creation', () => check('spawn_branches', { topics },
    'Spawned 1 of 2 branches:\n- A (chatId: child-a)\nNot created:\n- "B" — UNAVAILABLE: child creation failed. Fix: retry this topic', false));
  await t.test('all branches failed', () => check('spawn_branches', { topics: topics.slice(1) },
    'UNAVAILABLE: Spawned 0 of 1 branch:\nNot created:\n- "B" — UNAVAILABLE: child creation failed. Fix: retry this topic'));
});
