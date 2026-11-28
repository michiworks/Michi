/**
 * A workflow step's structured output in the adapters (Michi Workflows, P3):
 * what each runtime declares (capabilities.structuredOutput), how a headless
 * session's outputSchema reaches Claude's outputFormat and Codex's turn
 * outputSchema, and how the value comes back on turn_end.
 */
import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { createDefaultHost } from '../src/core/defaultHost';
import type { NormalizedEvent } from '../src/contract/events';
import type { RuntimeSessionOwner } from '../src/contract/types';
import { claudeAdapterOptions } from '../src/adapters/claude/claudeAdapterOptions';
import { ClaudeSession } from '../src/adapters/claude/ClaudeSession';
import { ClaudeRuntime } from '../src/adapters/claude/ClaudeRuntime';
import { createTranslator } from '../src/adapters/claude/claudeEventTranslator';
import type { ClaudeSdkTransportOptions } from '../src/adapters/claude/claudeSdkTransport';
import { createCodexTranslator } from '../src/adapters/codex/codexEventTranslator';
import { codexTurnStartParams } from '../src/adapters/codex/codexTurnRequest';
import { strictOutputSchema } from '../src/adapters/codex/codexStructured';
import { CodexRuntime } from '../src/adapters/codex/CodexRuntime';
import { AcpAgentRuntime } from '../src/adapters/kiro/AcpAgentRuntime';
import { createCrewRuntime } from '../src/adapters/crew/index';
import type { McpSlotProvider } from '../src/contract/mcp';

const transportModule = require('../src/adapters/claude/claudeSdkTransport') as typeof import('../src/adapters/claude/claudeSdkTransport');
const claudeBinary = require('../src/adapters/claude/claudeBinary') as typeof import('../src/adapters/claude/claudeBinary');
const processTree = require('../src/core/processTree') as typeof import('../src/core/processTree');

const SCHEMA = {
  type: 'object',
  properties: { verdict: { enum: ['APPROVED', 'CHANGES_REQUESTED'] }, findings: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
};

const runOwner: RuntimeSessionOwner = { mode: 'headless', key: 'attempt-1', hostRef: { runId: 'run-1' } } as RuntimeSessionOwner;
const bridge = { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null };
const mcpRegistry = {
  create: () => ({ slotId: 'slot-1' }),
  dispose: async () => {},
  get: () => undefined,
  endpoint: (slotId: string) => ({ type: 'http' as const, url: `http://127.0.0.1:9/api/mcp/${slotId}`, headers: [] }),
} as any;

function claudeSession(id: string, deps: Record<string, unknown> = {}): ClaudeSession {
  const options = claudeAdapterOptions({ host: createDefaultHost({ logLevel: 'silent' }), spawnEnv: () => ({}) });
  return new ClaudeSession(id, { nodeId: id, cwd: os.tmpdir(), workspaceId: null, mcpRegistry, bridge, options, persistNativeIdentity: false, ...deps } as any);
}

/** The transport options a session's spawn passes; the spawn then fails before any process starts. */
async function spawnOptions(t: TestContext, s: ClaudeSession): Promise<ClaudeSdkTransportOptions> {
  let captured: ClaudeSdkTransportOptions | undefined;
  t.mock.method(transportModule, 'createClaudeSdkTransport', async (args: ClaudeSdkTransportOptions) => {
    captured = args;
    throw new Error('fixture: no CLI');
  });
  await assert.rejects(s.spawnFresh(), /fixture: no CLI/);
  t.mock.restoreAll();
  assert.ok(captured);
  return captured;
}

describe('what each runtime declares for a workflow step\'s structured output', () => {
  const host = createDefaultHost({ logLevel: 'silent' });
  const slots = {} as McpSlotProvider;

  it('Claude and Codex hold the turn to the schema natively; kiro-cli takes submit_result; Crew has no verified way', () => {
    assert.equal(new ClaudeRuntime({ ...claudeAdapterOptions({ host, spawnEnv: () => ({}) }), bridge, mcpSlots: slots } as any).capabilities.structuredOutput, 'native');
    assert.equal(new CodexRuntime({ host, bridge, mcpSlots: slots } as any).capabilities.structuredOutput, 'native');
    assert.equal(new AcpAgentRuntime({ host, bridge, mcpSlots: slots } as any).capabilities.structuredOutput, 'tool');
    const crew = createCrewRuntime({ host, bridge, mcpSlots: slots, crew: { home: '/nonexistent-crew-home' } } as any);
    assert.equal(crew.capabilities.structuredOutput, undefined);
    assert.equal(crew.capabilities.workflowLane, false, 'Crew runs no workflow step at all');
  });
});

describe('Claude: a headless outputSchema is the CLI\'s outputFormat, its value comes back on turn_end', () => {
  it('a Run session spawns with the schema; a chat session never does', async (t) => {
    const run = await spawnOptions(t, claudeSession('attempt-1', { owner: runOwner, outputSchema: SCHEMA }));
    assert.deepEqual(run.outputSchema, SCHEMA);
    const chat = await spawnOptions(t, claudeSession('n-chat-1', { outputSchema: SCHEMA }));
    assert.equal(chat.outputSchema, undefined);
  });

  it('the SDK gets outputFormat json_schema only when the transport has a schema', async (t) => {
    t.mock.method(claudeBinary, 'preflightClaudeAuth', () => {});
    t.mock.method(claudeBinary, 'findClaudeBinary', () => '/fixture/claude');
    const { EventEmitter } = require('node:events') as typeof import('node:events');
    const { PassThrough } = require('node:stream') as typeof import('node:stream');
    t.mock.method(processTree, 'spawnAgentProcess', () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }));
    const seen: any[] = [];
    const sdk: any = { query(args: any) {
      seen.push(args.options);
      args.options.spawnClaudeCodeProcess({ command: '/fixture/claude', args: [], cwd: '/tmp', env: {} });
      return { initializationResult: async () => ({}), close: () => {}, async *[Symbol.asyncIterator]() { /* none */ } };
    } };
    const base = {
      cwd: '/tmp', permissionMode: 'default' as const, mcpConfigInline: '{"mcpServers":{}}', onMessage: () => {}, onStderr: () => {},
      onError: () => {}, authorize: async () => ({ behavior: 'deny' as const, message: 'x' }), preToolUse: async () => undefined,
      log: () => {}, spawnEnv: { PATH: '/usr/bin' }, sdk,
    };
    (await transportModule.createClaudeSdkTransport({ ...base, outputSchema: SCHEMA })).close();
    (await transportModule.createClaudeSdkTransport(base)).close();
    assert.deepEqual(seen[0].outputFormat, { type: 'json_schema', schema: SCHEMA });
    assert.equal('outputFormat' in seen[1], false);
  });

  it('a Run with a schema may call the CLI\'s StructuredOutput tool; without one it is not enabled', async () => {
    const profile = { allowedToolNames: ['Read'] };
    const signal = new AbortController().signal;
    const withSchema = claudeSession('attempt-2', { owner: runOwner, toolProfile: profile, outputSchema: SCHEMA });
    const without = claudeSession('attempt-3', { owner: runOwner, toolProfile: profile });
    const value = { verdict: 'APPROVED' };
    assert.deepEqual(await (withSchema as any).enforceSdkPolicy('StructuredOutput', value, 'tool-1', signal), { behavior: 'allow', updatedInput: value });
    assert.equal((await (without as any).enforceSdkPolicy('StructuredOutput', value, 'tool-2', signal)).behavior, 'deny');
  });

  it('turn_end carries the result envelope\'s structured_output, and nothing when it has none', () => {
    const events: NormalizedEvent[] = [];
    const translator = createTranslator((event) => events.push(event));
    translator.feed({ type: 'result', subtype: 'success', result: '{"verdict":"APPROVED"}', structured_output: { verdict: 'APPROVED' } });
    translator.feed({ type: 'result', subtype: 'success', result: 'plain answer' });
    const ends = events.filter((event) => event.kind === 'turn_end');
    assert.deepEqual(ends, [
      { kind: 'turn_end', stopReason: 'end_turn', structuredOutput: { verdict: 'APPROVED' } },
      { kind: 'turn_end', stopReason: 'end_turn' },
    ]);
  });
});

describe('Codex: a headless outputSchema is every turn\'s outputSchema, the final message its value', () => {
  it('turn/start carries the strict form of the schema, and nothing without one', () => {
    const base = { policy: {}, threadId: 't-1', input: [], effort: null, modeId: null, modelId: 'm' };
    assert.deepEqual(codexTurnStartParams({ ...base, outputSchema: SCHEMA }).outputSchema, strictOutputSchema(SCHEMA));
    assert.equal('outputSchema' in codexTurnStartParams(base), false);
  });

  it('turn_end reports the last agent message as JSON (null when it is none), only when the session asks', () => {
    const run = (structuredOutput: boolean, messages: Array<[string, string]>) => {
      const events: NormalizedEvent[] = [];
      const translator = createCodexTranslator((event) => events.push(event), { structuredOutput });
      translator.feed('turn/started', { turn: { id: 'turn-1' } });
      for (const [itemId, delta] of messages) translator.feed('item/agentMessage/delta', { itemId, delta });
      translator.feed('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
      return events.filter((event) => event.kind === 'turn_end');
    };
    assert.deepEqual(run(true, [['m1', 'Let me check the files.'], ['m2', '{"verdict":'], ['m2', '"APPROVED"}']]),
      [{ kind: 'turn_end', stopReason: 'completed', structuredOutput: { verdict: 'APPROVED' } }]);
    assert.deepEqual(run(true, [['m1', 'no json here']]), [{ kind: 'turn_end', stopReason: 'completed', structuredOutput: null }]);
    assert.deepEqual(run(false, [['m1', '{"verdict":"APPROVED"}']]), [{ kind: 'turn_end', stopReason: 'completed' }]);
  });
});
