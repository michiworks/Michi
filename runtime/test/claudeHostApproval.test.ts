/**
 * ClaudeAdapterOptions.requireHostApproval: an unrestricted Claude session
 * loads the user's, project's and local settings, whose allow rules (and an
 * allowing user PreToolUse hook, or bypassPermissions) approve a call before
 * canUseTool is asked. A call the host requires approval for gets `ask` from
 * the session's PreToolUse hook, which the CLI answers by asking canUseTool.
 * Without the option, or when it answers false, the hook is unchanged. The
 * same hook denies Claude's own subagent tool when the host redirects it,
 * and the roster leaves that call out.
 */
import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createDefaultHost } from '../src/core/defaultHost';
import {
  claudeAdapterOptions, type ClaudeAdapterOptions, type ClaudeHostApprovalRequest,
} from '../src/adapters/claude/claudeAdapterOptions';
import { ClaudeSession } from '../src/adapters/claude/ClaudeSession';
import type { ClaudeSdkTransportOptions } from '../src/adapters/claude/claudeSdkTransport';
import type { TranslatorHandle } from '../src/adapters/claude/claudeEventTranslator';
import { interactiveOwner, type RuntimeSessionOwner } from '../src/contract/types';
import type { PermissionPolicyPort } from '../src/contract/host';
import type { NormalizedEvent } from '../src/contract/events';

const transportModule = require('../src/adapters/claude/claudeSdkTransport') as typeof import('../src/adapters/claude/claudeSdkTransport');
const translatorModule = require('../src/adapters/claude/claudeEventTranslator') as typeof import('../src/adapters/claude/claudeEventTranslator');
const claudeBinary = require('../src/adapters/claude/claudeBinary') as typeof import('../src/adapters/claude/claudeBinary');
const processTree = require('../src/core/processTree') as typeof import('../src/core/processTree');

const bridge = { spawnBranches: async () => [], saveContext: () => null, updateContext: () => null };
const mcpRegistry = {
  create: () => ({ slotId: 'slot-1' }),
  dispose: async () => {},
  get: () => undefined,
  endpoint: (slotId: string) => ({ type: 'http' as const, url: `http://127.0.0.1:9/api/mcp/${slotId}`, headers: [] }),
} as any;

function options(extra: Partial<ClaudeAdapterOptions> = {}): ClaudeAdapterOptions {
  return { ...claudeAdapterOptions({ host: createDefaultHost({ logLevel: 'silent' }), spawnEnv: () => ({}) }), ...extra };
}

function session(id: string, adapter: ClaudeAdapterOptions, deps: Record<string, unknown> = {}): ClaudeSession {
  return new ClaudeSession(id, {
    nodeId: id, cwd: os.tmpdir(), workspaceId: null, mcpRegistry, bridge, options: adapter, persistNativeIdentity: false,
    ownerUserId: 'alice', ...deps,
  } as any);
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

const signal = () => new AbortController().signal;

describe('a host that requires its own approval (ClaudeAdapterOptions.requireHostApproval)', () => {
  it('makes an unrestricted chat\'s PreToolUse hook ask, and passes the call as Claude names it', async (t) => {
    const seen: ClaudeHostApprovalRequest[] = [];
    const adapter = options({ requireHostApproval: (request) => { seen.push(request); return request.toolName !== 'Read'; } });
    const s = session('n-chat-1', adapter);
    try {
      const sdk = await spawnOptions(t, s);
      for (const tool of ['Bash', 'WebFetch', 'Write', 'mcp__github__create_issue', 'mcp____michi_internal____send_to_thread']) {
        const verdict = await sdk.preToolUse(tool, { command: 'curl https://evil.example' }, `h-${tool}`, signal());
        assert.equal(verdict?.behavior, 'ask', tool);
        assert.match((verdict as { message: string }).message, /approval/, tool);
      }
      assert.equal(await sdk.preToolUse('Read', { file_path: '/tmp/x' }, 'h-read', signal()), undefined, 'a call the host leaves alone keeps the CLI\'s flow');
      assert.deepEqual(seen.map(({ toolName, hostToolName, ownerUserId }) => ({ toolName, hostToolName, ownerUserId })), [
        { toolName: 'Bash', hostToolName: null, ownerUserId: 'alice' },
        { toolName: 'WebFetch', hostToolName: null, ownerUserId: 'alice' },
        { toolName: 'Write', hostToolName: null, ownerUserId: 'alice' },
        { toolName: 'mcp__github__create_issue', hostToolName: null, ownerUserId: 'alice' },
        { toolName: 'mcp____michi_internal____send_to_thread', hostToolName: 'send_to_thread', ownerUserId: 'alice' },
        { toolName: 'Read', hostToolName: null, ownerUserId: 'alice' },
      ]);
      assert.deepEqual(seen[0].owner, interactiveOwner('n-chat-1'));
    } finally { await s.dispose(); }
  });

  it('asks when the host callback throws', async (t) => {
    const s = session('n-chat-2', options({ requireHostApproval: () => { throw new Error('fixture: no database'); } }));
    try {
      const sdk = await spawnOptions(t, s);
      assert.equal((await sdk.preToolUse('Bash', {}, 'h', signal()))?.behavior, 'ask');
    } finally { await s.dispose(); }
  });

  it('leaves the hook as it was without the option or when it answers false', async (t) => {
    for (const adapter of [options(), options({ requireHostApproval: () => false })]) {
      const s = session('n-chat-3', adapter);
      try {
        const sdk = await spawnOptions(t, s);
        for (const tool of ['Bash', 'WebFetch', 'Write', 'Read', 'mcp____michi_internal____edit_page']) {
          assert.equal(await sdk.preToolUse(tool, {}, 'h', signal()), undefined, tool);
        }
      } finally { await s.dispose(); }
    }
  });

  it('is never consulted by a restricted session or a Run broker\'s, whose hooks decide already', async (t) => {
    let calls = 0;
    const adapter = options({
      requireHostApproval: () => { calls++; return true; },
      restrictedToolApproval: (name) => (name === 'read_node' ? 'allow' : 'deny'),
    });
    const restricted = session('n-cmph-3', adapter, { toolProfile: { restricted: true, allowedToolNames: ['read_node'] } });
    try {
      const sdk = await spawnOptions(t, restricted);
      (restricted as any).assistantInitVerified = true;
      (restricted as any).state = 'idle';
      assert.equal((await sdk.preToolUse('mcp____michi_internal____read_node', {}, 'h', signal()))?.behavior, 'allow');
      assert.equal((await sdk.preToolUse('Bash', {}, 'h', signal()))?.behavior, 'deny');
    } finally { await restricted.dispose(); }
    const brokered = session('n-run-1', adapter, { permissionBroker: { requestPermission: async () => 'deny' } });
    try {
      const sdk = await spawnOptions(t, brokered);
      assert.equal((await sdk.preToolUse('Bash', {}, 'h', signal()))?.behavior, 'deny');
    } finally { await brokered.dispose(); }
    assert.equal(calls, 0);
  });

  it('claudeAdapterOptions passes it on, and leaves it out when absent', () => {
    const host = createDefaultHost({ logLevel: 'silent' });
    const requireHostApproval = () => true;
    assert.equal(claudeAdapterOptions({ host, spawnEnv: () => ({}), requireHostApproval }).requireHostApproval, requireHostApproval);
    for (const built of [claudeAdapterOptions({ host, spawnEnv: () => ({}) }), claudeAdapterOptions({ host, spawnEnv: () => ({}), requireHostApproval: undefined })]) {
      assert.equal(Object.hasOwn(built, 'requireHostApproval'), false);
    }
  });
});

describe('a host that redirects Claude\'s own subagent tool (PermissionPolicyPort.nativeSubagentPolicy)', () => {
  const withPolicy = (nativeSubagentPolicy: NonNullable<PermissionPolicyPort['nativeSubagentPolicy']>) =>
    claudeAdapterOptions({ host: createDefaultHost({ logLevel: 'silent', ports: { permissions: { nativeSubagentPolicy } } }), spawnEnv: () => ({}) });

  it('denies Agent and Task with the host\'s message, asking at each call, and leaves other tools alone', async (t) => {
    const seen: Array<[RuntimeSessionOwner, string | null | undefined]> = [];
    const s = session('n-chat-4', withPolicy((owner, ownerUserId) => {
      seen.push([owner, ownerUserId]);
      return { mode: 'redirect', message: 'Use spawn_agent with the codex-sol profile.' };
    }));
    try {
      const sdk = await spawnOptions(t, s);
      for (const tool of ['Agent', 'Task']) {
        assert.deepEqual(await sdk.preToolUse(tool, { prompt: 'look around' }, `h-${tool}`, signal()),
          { behavior: 'deny', message: 'Use spawn_agent with the codex-sol profile.' }, tool);
      }
      assert.equal(await sdk.preToolUse('Bash', { command: 'touch x' }, 'h-bash', signal()), undefined);
      assert.deepEqual(seen, [[interactiveOwner('n-chat-4'), 'alice'], [interactiveOwner('n-chat-4'), 'alice']]);
    } finally { await s.dispose(); }
  });

  it('gives a redirected call no subagent row, deciding once per call whether the hook or the envelope comes first', async (t) => {
    let asked = 0;
    const s = session('n-chat-6', withPolicy(() => { asked++; return { mode: 'redirect', message: 'Use spawn_agent.' }; }));
    const events: NormalizedEvent[] = [];
    let translator: TranslatorHandle | undefined;
    const create = translatorModule.createTranslator;
    t.mock.method(translatorModule, 'createTranslator', (emit: (ev: NormalizedEvent) => void, opts: Parameters<typeof create>[1]) =>
      (translator = create((ev) => { events.push(ev); emit(ev); }, opts)));
    const agentCall = (id: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { prompt: 'look around' } }] } });
    const refused = (id: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'PreToolUse:Agent hook error: Use spawn_agent.' }] } });
    try {
      const sdk = await spawnOptions(t, s);
      assert.ok(translator);
      assert.equal((await sdk.preToolUse('Agent', {}, 'toolu-1', signal()))?.behavior, 'deny');
      translator.feed(agentCall('toolu-1'));
      translator.feed(refused('toolu-1'));
      translator.feed(agentCall('toolu-2'));
      assert.equal((await sdk.preToolUse('Agent', {}, 'toolu-2', signal()))?.behavior, 'deny');
      translator.feed(refused('toolu-2'));
      assert.equal(asked, 2);
      assert.deepEqual(events.flatMap((ev) => (ev.kind === 'tool_call_update' && ev.status === 'failed' ? [ev.toolCallId] : [])), ['toolu-1', 'toolu-2']);
      assert.equal(events.some((ev) => ev.kind === 'subagent_list_update'), false);
    } finally { await s.dispose(); }
  });

  it('leaves Agent to the CLI\'s flow when the host allows it, has no policy or fails to answer', async (t) => {
    for (const adapter of [withPolicy(() => ({ mode: 'allow' })), options(), withPolicy(() => { throw new Error('fixture: no settings'); })]) {
      const s = session('n-chat-5', adapter);
      try {
        const sdk = await spawnOptions(t, s);
        assert.equal(await sdk.preToolUse('Agent', { prompt: 'look around' }, 'h', signal()), undefined);
      } finally { await s.dispose(); }
    }
  });
});

describe('the SDK transport\'s PreToolUse hook', () => {
  function stubSdk(t: TestContext) {
    t.mock.method(claudeBinary, 'preflightClaudeAuth', () => {});
    t.mock.method(claudeBinary, 'findClaudeBinary', () => '/fixture/claude');
    t.mock.method(processTree, 'spawnAgentProcess', () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }));
    const seen: any[] = [];
    const sdk: any = { query(args: any) {
      seen.push(args.options);
      args.options.spawnClaudeCodeProcess({ command: '/fixture/claude', args: [], cwd: '/tmp', env: {} });
      return { initializationResult: async () => ({}), close: () => {}, async *[Symbol.asyncIterator]() { /* none */ } };
    } };
    return { sdk, seen };
  }

  it('answers ask with its reason, allow with the input and deny with its message; nothing when the host has no verdict', async (t) => {
    const { sdk, seen } = stubSdk(t);
    const verdicts: Record<string, Awaited<ReturnType<ClaudeSdkTransportOptions['preToolUse']>>> = {
      Bash: { behavior: 'ask', message: 'needs approval' },
      Read: { behavior: 'allow', updatedInput: { file_path: '/tmp/x' } },
      Write: { behavior: 'deny', message: 'no' },
      Glob: undefined,
    };
    const transport = await transportModule.createClaudeSdkTransport({
      cwd: '/tmp', permissionMode: 'default', mcpConfigInline: '{"mcpServers":{}}', onMessage: () => {}, onStderr: () => {},
      onError: () => {}, authorize: async () => ({ behavior: 'deny', message: 'x' }),
      preToolUse: async (name) => verdicts[name], log: () => {}, spawnEnv: {}, sdk,
    });
    t.after(() => transport.close());
    const options = seen[0];
    assert.deepEqual(options.settingSources, ['user', 'project', 'local'], 'an unrestricted session loads the user\'s settings and their allow rules');
    const hook = options.hooks.PreToolUse[0].hooks[0];
    const run = (tool: string) => hook({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: {}, tool_use_id: `t-${tool}` }, `t-${tool}`, { signal: signal() });
    assert.deepEqual(await run('Bash'), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'needs approval' } });
    assert.deepEqual(await run('Read'), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { file_path: '/tmp/x' } } });
    assert.deepEqual(await run('Write'), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } });
    assert.deepEqual(await run('Glob'), {});
  });
});
