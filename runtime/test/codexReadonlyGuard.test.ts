/**
 * A read-only workflow step (HostTurnGuard `readonly`) runs in a read-only
 * sandbox with the network off whatever the chat's mode, with `on-request`:
 * a command leaves the sandbox only when the host approves its escalation.
 * So does a read-only Agent Run (workspaceAccess), whose escalations reach
 * its permission broker.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import type { HostTurnGuard } from '../src/contract/host';
import type { AgentSession, NewAgentSessionOptions } from '../src/contract/types';
import type { McpSlot, McpSlotCallbacks, McpSlotProvider } from '../src/contract/mcp';
import { createDefaultHost } from '../src/core/defaultHost';
import type { CodexAppServerClient } from '../src/adapters/codex/CodexAppServerClient';
import { CodexRuntime } from '../src/adapters/codex/CodexRuntime';
import { codexChatTurnPolicy } from '../src/adapters/codex/codexTurnPolicy';
import { CODEX_HOST_MCP_SERVER } from '../src/adapters/codex/codexProtocol';
import { CODEX_RUN_FEATURES_OFF } from '../src/adapters/codex/codexRestrictedProfile';
import { headless } from './owners';

const READ_ONLY = { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } };

/**
 * An app-server that records each turn/start and ends a chat turn when told.
 * Its threads list Michi's MCP server, and `userServers` (name: status) too.
 */
function fakeAppServer(userServers: Record<string, string> = {}) {
  const turnStarts: Array<Record<string, any>> = [];
  const threadStarts: Array<Record<string, any>> = [];
  const handlers = new Map<string, Set<(method: string, params: Record<string, unknown>) => void>>();
  let threads = 0;
  const client = {
    ensureStarted: async () => {},
    request: async (method: string, params: Record<string, any>) => {
      if (method === 'thread/start') { threadStarts.push(params); return { threadId: `thread-${++threads}` }; }
      if (method === 'mcpServerStatus/list') {
        return { data: [{ name: CODEX_HOST_MCP_SERVER, runtimeStatus: 'connected' },
          ...Object.entries(userServers).map(([name, runtimeStatus]) => ({ name, runtimeStatus }))] };
      }
      if (method === 'model/list') return { data: [] };
      if (method === 'turn/start') { turnStarts.push(params); return { turn: { id: `turn-${turnStarts.length}` } }; }
      return {};
    },
    onNotification: (threadId: string, handler: (method: string, params: Record<string, unknown>) => void) => {
      let set = handlers.get(threadId);
      if (!set) handlers.set(threadId, (set = new Set()));
      set.add(handler);
      return () => { set.delete(handler); };
    },
    onGlobalNotification: () => () => {},
    onServerRequest: () => {},
    onExit: () => () => {},
    shutdown: async () => {},
    isRunning: () => true,
  };
  const endTurn = (threadId: string) => {
    const turn = { id: `turn-${turnStarts.length}`, status: 'completed' };
    for (const handler of handlers.get(threadId) ?? []) handler('turn/completed', { threadId, turn });
  };
  return { client: client as unknown as CodexAppServerClient, turnStarts, threadStarts, endTurn };
}

const mcpSlots = {
  create: (parentChatId: string, cwd: string, ownerUserId: string | null, cbs: McpSlotCallbacks) =>
    ({ slotId: 'slot-1', parentChatId, cwd, ownerUserId, nodeId: null, workspaceId: null, ...cbs }) as McpSlot,
  dispose: async () => {},
  endpoint: (slotId: string) => ({ type: 'http', url: `http://127.0.0.1:1/api/mcp/${slotId}`, headers: [] }),
} as unknown as McpSlotProvider;

describe('Codex under a read-only turn guard', () => {
  it('runs read-only and offline, asking only on escalation, in every mode', () => {
    for (const mode of ['ask', 'trust', 'yolo'] as const) {
      assert.deepEqual(codexChatTurnPolicy(mode, '/workspace', 'readonly'), READ_ONLY, mode);
    }
  });

  it("a YOLO chat's guarded turn starts read-only; its next unguarded turn runs on YOLO again", async () => {
    let guard: HostTurnGuard = 'readonly';
    const host = createDefaultHost({ logLevel: 'silent', permissionMode: 'yolo', ports: { permissions: { turnGuard: () => guard } } });
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host, bridge: {}, mcpSlots }, { client: server.client });
    try {
      const session = await runtime.newSession({ sessionId: 'chat-1', cwd: os.tmpdir(), model: 'test-model' });
      const guarded = await turn(server, session, 'thread-1');
      assert.deepEqual({ approvalPolicy: guarded.approvalPolicy, sandboxPolicy: guarded.sandboxPolicy }, READ_ONLY);
      guard = 'none';
      assert.deepEqual((await turn(server, session, 'thread-1')).sandboxPolicy, { type: 'dangerFullAccess' });
    } finally {
      await runtime.shutdown();
    }
  });

  it('an Agent Run starts without plugins or browser tools; a read-only one runs read-only, a read-write one in its cwd offline; a denied shell is off', async () => {
    const host = createDefaultHost({ logLevel: 'silent', ports: { prompt: { headlessSystemPrompt: () => 'Run worker prompt' } } });
    const server = fakeAppServer({ 'user-mcp': 'disabled' });
    const runtime = new CodexRuntime({ host, bridge: {}, mcpSlots }, { client: server.client });
    try {
      const readOnly = await runSession(runtime, 'attempt-ro', { workspaceAccess: 'read_only', nativeShell: false });
      const writable = await runSession(runtime, 'attempt-rw', { workspaceAccess: 'read_write' });
      const [roStart, rwStart] = server.threadStarts;
      assert.deepEqual([roStart.sandbox, roStart.approvalPolicy, roStart.developerInstructions], ['read-only', 'on-request', 'Run worker prompt']);
      assert.deepEqual([roStart.config.features.shell_tool, roStart.config.features.unified_exec], [false, false]);
      assert.deepEqual([roStart.config.features.plugins, roStart.config.features.apps], [false, false]);
      assert.equal(rwStart.sandbox, 'workspace-write');
      assert.deepEqual(rwStart.config.features, { goals: false, ...CODEX_RUN_FEATURES_OFF });
      for (let i = 0; i < 2; i += 1) {
        const ro = await turn(server, readOnly, 'thread-1');
        assert.deepEqual({ approvalPolicy: ro.approvalPolicy, sandboxPolicy: ro.sandboxPolicy }, READ_ONLY);
      }
      const rw = await turn(server, writable, 'thread-2');
      assert.deepEqual([rw.approvalPolicy, rw.sandboxPolicy], ['on-request', {
        type: 'workspaceWrite', writableRoots: [os.tmpdir()], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
      }], 'not config.toml\'s workspace-write');
    } finally {
      await runtime.shutdown();
    }
  });

  it('an Agent Run does not start while its thread lists a server of the user\'s open', async () => {
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots },
      { client: fakeAppServer({ 'plugin-mcp': 'connected' }).client });
    try {
      await assert.rejects(runSession(runtime, 'attempt-ro', { workspaceAccess: 'read_only' }), /Agent Run.*plugin-mcp/);
      await assert.rejects(runSession(runtime, 'attempt-rw', { workspaceAccess: 'read_write' }), /Agent Run.*plugin-mcp/);
    } finally {
      await runtime.shutdown();
    }
  });
});

/** An Agent Run Attempt's session on `runtime`. */
function runSession(runtime: CodexRuntime, key: string, options: Pick<NewAgentSessionOptions, 'workspaceAccess' | 'nativeShell'>): Promise<AgentSession> {
  return runtime.newSession({
    sessionId: key, owner: headless(key), cwd: os.tmpdir(), model: 'test-model', toolProfile: { allowedToolNames: ['submit_agent_result'] },
    permissionBroker: { requestPermission: async () => 'deny' }, ...options,
  });
}

/** One turn of `session` on `threadId`, ended once it started; its turn/start params. */
async function turn(server: ReturnType<typeof fakeAppServer>, session: AgentSession, threadId: string): Promise<Record<string, any>> {
  const started = server.turnStarts.length;
  const drained = (async () => { for await (const _event of session.send('review this')) { /* drain */ } })();
  for (let i = 0; i < 200 && server.turnStarts.length === started; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  server.endTurn(threadId);
  await drained;
  return server.turnStarts.at(-1)!;
}
