import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WORK_TOOL, type WorkTaskDto } from 'michi-shared';
import { BOT_MAIN_TOOL_NAMES, BOT_TOOLS } from '../src/agents/botTools';
import { McpSlotRegistry, buildMcpServerForSlot, mountMcp, type McpSlot } from '../src/services/mcpServer';
import { buildPiTools, type BuildPiToolsOpts } from '../src/agents/pi/piTools';
import { chatOwner } from './helpers/owners';
import { botFixtures } from './helpers/botFixtures';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { getDb } from '../src/services/db';
import { botModeFeature } from '../src/services/bots/featureGate';
import { botRoutines } from '../src/services/bots/work/routines';
import { workTasks } from '../src/services/bots/work/tasks';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { ScheduledJobScheduler } from '../src/services/scheduledJobs/scheduler';
import { activeTurnRow } from './helpers/checkinNodes';
import { scriptWorkflowsFeature } from '../src/services/workflows/featureGate';

const T = WORK_TOOL;
const Type: any = new Proxy({}, { get: () => () => ({}) });
const piOpts = (nodeId: string): BuildPiToolsOpts => ({
  bridge: {} as never, cwd: '/tmp', parentChatId: nodeId, workspaceId: 'ws', owner: chatOwner(nodeId), ownerUserId: 'alice', enableFollowUps: true,
  imageQuota: {} as never, seenPaths: new Set(), Type, requestUserInput: async () => null, agentRunTools: { invoke: async () => ({}) },
});
const slot = (nodeId: string): McpSlot => ({ slotId: 'test', parentChatId: nodeId, nodeId, workspaceId: 'ws', ownerUserId: 'alice', cwd: '/tmp',
  owner: chatOwner(nodeId), onAskUser: async () => null, agentRuns: { invoke: async () => ({}) } }) as McpSlot;
const mcpTools = (one: McpSlot) => (buildMcpServerForSlot(one) as any)._registeredTools as Record<string, { handler: (args: unknown, extra?: unknown) => Promise<any> }>;
const both = (nodeId: string) => ({ mcp: Object.keys(mcpTools(slot(nodeId))), pi: buildPiTools(piOpts(nodeId)).map(tool => tool.name) });

/** A routine of builder's, on a scheduler that runs nothing. */
function configuredRoutine() {
  botRoutines.attachScheduler(new ScheduledJobScheduler({
    repository: new ScheduledJobsRepository(), executor: { processExitStopsExecution: true, start: async () => { throw new Error('not run here'); } }, events: new ScheduledJobEventBus(),
    workspaceExists: () => true, runtimeExists: () => true, runPolicy: botRoutines, instanceId: 'catalog-test', maxConcurrentRuns: 1,
  }));
  return botRoutines.createRoutine('alice', 'builder', { name: 'Follow up', prompt: 'x', schedule: { kind: 'every', everySeconds: 3600 } });
}

botFixtures();
let task: WorkTaskDto;
beforeEach(async () => {
  configureRuntimeDeps({
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as never,
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined } as never,
    dataDir: '/tmp/bot-tools-test',
  });
  task = await workTasks.open('alice', { botId: 'builder', title: 'Ship it', detail: '', operationId: 'one' });
  const node = getDb().prepare("INSERT INTO nodes(id,workspace_id,bot_id,parent_node_id,kind,title,created_at) VALUES(?,'ws',?,?,'chat','x',1)");
  node.run('branch', 'builder', task.nodeId); node.run('plain', null, null);
});
afterEach(__resetRuntimeDeps);

const WORK: Record<string, readonly string[]> = {
  main: [T.open, T.say, T.askBot, T.routine, T.changeRoutine, T.stop],
  task: Object.values(T).filter(name => ![T.routine, T.changeRoutine, T.stop].includes(name as never)),
  branch: [], plain: [],
};
const nodeOf = (role: string) => role === 'main' ? 'builder-main' : role === 'task' ? task.nodeId! : role;

test('Claude reads the Bot tools from the start: each task turn needs them before it knows to search', async (t) => {
  const registry = new McpSlotRegistry(), app = express().use(express.json()), router = express.Router();
  mountMcp(router, registry);
  const server = app.use('/api', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const { slotId } = registry.create(task.nodeId!, '/tmp', 'alice', { owner: chatOwner(task.nodeId!), onAskUser: async () => null, agentRuns: { invoke: async () => ({}) },
    upFrontToolMeta: { 'anthropic/alwaysLoad': true } } as never, { nodeId: task.nodeId!, workspaceId: 'ws' });
  const client = new Client({ name: 'bot-tools', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp/${slotId}`)));
  const { tools } = await client.listTools().finally(() => client.close());
  const early = tools.filter(tool => tool._meta?.['anthropic/alwaysLoad']).map(tool => tool.name);
  for (const name of WORK.task) assert.ok(early.includes(name), name);
  assert.ok(!early.includes('spawn_agent'), 'the rest waits for its search');
});

test('MCP and Pi offer the same Bot tools in each role, and an ordinary conversation keeps its own', () => {
  for (const [role, expected] of Object.entries(WORK)) {
    for (const [where, names] of Object.entries(both(nodeOf(role)))) {
      assert.deepEqual(BOT_TOOLS.map(tool => tool.name).filter(name => names.includes(name)).sort(), [...expected].sort(), `${where} ${role}`);
      assert.equal(names.filter(name => name === 'list_tasks').length, 1, `${where} ${role}`);
      if (role === 'main') assert.ok(names.every(name => BOT_MAIN_TOOL_NAMES.includes(name)), `${where}: ${names.filter(name => !BOT_MAIN_TOOL_NAMES.includes(name))}`);
      if (role === 'task') {
        assert.ok(names.includes('spawn_agent'));
        assert.deepEqual(names.filter(name => ['send_to_thread', 'spawn_branches', 'create_scheduled_job', 'ask_user', 'show_blocks', 'steps'].includes(name)), [], 'one way to start work, to show steps and to ask');
      }
      if (role === 'branch' || role === 'plain') assert.ok(names.includes('ask_user'));
    }
  }
});

test('a change to a routine or a Bot asks through the conversation’s own card, on MCP and Pi alike', async () => {
  botModeFeature.apply({ enableBotMode: true });
  const { jobId } = configuredRoutine(), asked: string[] = [];
  const onAskUser = async (questions: ReadonlyArray<{ header?: string; question: string }>) => { asked.push(`${questions[0]!.header}: ${questions[0]!.question.split('\n')[0]}`); return null; };
  activeTurnRow('builder-main', 'typed', 'a-typed');
  try {
    const mcp = mcpTools({ ...slot('builder-main'), onAskUser } as never), pi = buildPiTools({ ...piOpts('builder-main'), requestUserInput: onAskUser as never });
    const calls: Array<[string, Record<string, unknown>]> = [[T.changeRoutine, { routine: jobId, name: 'Later' }], ['edit_bot', { action: 'update', fields: { charter: 'Else' } }]];
    for (const [name, args] of calls) {
      for (const result of [await mcp[name]!.handler(args, { toolCallId: 'call' }), await pi.find(tool => tool.name === name)!.execute('call', args)]) assert.match(result.content[0].text, /nothing was changed/);
    }
    assert.deepEqual(asked, ['Routine: Change routine “Follow up”?', 'Routine: Change routine “Follow up”?', 'Bot: Change Bot “builder”?', 'Bot: Change Bot “builder”?']);
  } finally { botModeFeature.apply(null); }
});

test('edit_bot is there while Bots is on, for the user’s conversations and not for a task', () => {
  assert.ok(!both('plain').mcp.includes('edit_bot') && !both('plain').pi.includes('edit_bot'));
  botModeFeature.apply({ enableBotMode: true });
  try {
    for (const role of ['main', 'task', 'plain']) for (const [where, names] of Object.entries(both(nodeOf(role)))) assert.equal(names.includes('edit_bot'), role !== 'task', `${where} ${role}`);
    for (const [where, names] of Object.entries(both('builder-main'))) {
      for (const name of ['memory_update', 'memory_delete', 'read_settings', 'update_settings']) assert.ok(names.includes(name), `${where} ${name}`);
    }
  } finally { botModeFeature.apply(null); }
});

test('script workflows are for ordinary conversations only', () => {
  scriptWorkflowsFeature.apply({ enableScriptWorkflows: true, enableAgentRuns: true });
  try {
    for (const role of ['main', 'task', 'plain']) {
      for (const [where, names] of Object.entries(both(nodeOf(role)))) assert.equal(names.includes('save_workflow'), role === 'plain', `${where} ${role}`);
    }
  } finally { scriptWorkflowsFeature.apply(null); }
});

test('a tool listed earlier is checked again when it is called', async () => {
  // The conversation was a task's when the catalog was built and is a side talk's when the call comes.
  const mcp = mcpTools(slot(task.nodeId!)), pi = buildPiTools(piOpts(task.nodeId!));
  const main = buildPiTools(piOpts('plain'));
  getDb().prepare('UPDATE tasks SET node_id=? WHERE id=?').run('plain', task.id);
  getDb().prepare("UPDATE nodes SET bot_id='builder' WHERE id='plain'").run();
  getDb().prepare("UPDATE bots SET main_node_id='plain' WHERE id='builder'").run();
  for (const result of [await mcp.task_steps!.handler({ steps: [{ title: 'x' }] }, { toolCallId: 'call' }),
    await pi.find(tool => tool.name === 'task_steps')!.execute('call', { steps: [{ title: 'x' }] }),
    await main.find(tool => tool.name === 'bash')!.execute('call', { command: 'echo unsafe' })]) {
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /not available/);
  }
  assert.equal(workTasks.tree('alice', task.id).length, 1);
});

test('a restricted Bot profile keeps its Bot tools; a Kiro group lists them only while Bots is on, and runs none without a Bot', async () => {
  const restricted = mcpTools({ ...slot('builder-main'), restricted: true });
  assert.ok(restricted.open_task);
  assert.equal(restricted.read_page, undefined);
  assert.ok(buildPiTools({ ...piOpts('builder-main'), toolProfile: { restricted: true, allowedToolNames: ['open_task'] } }).some(tool => tool.name === 'open_task'));
  const group: McpSlot = { ...slot('plain'), nodeId: null, sessionGroupCatalog: true };
  for (const tool of BOT_TOOLS) assert.equal(!!mcpTools(group)[tool.name], false, `${tool.name} listed while Bots is off`);
  botModeFeature.apply({ enableBotMode: true });
  try {
    const listed = mcpTools(group);
    for (const tool of BOT_TOOLS) assert.ok(listed[tool.name], tool.name);
    assert.equal((await listed.open_task!.handler({ title: 'x', detail: 'y' })).isError, true);
  } finally { botModeFeature.apply(null); }
});
