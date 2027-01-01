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
import fs from 'node:fs';
import path from 'node:path';
import type { HostTurnGuard } from '../src/contract/host';
import type { AgentSession, NewAgentSessionOptions } from '../src/contract/types';
import type { McpSlot, McpSlotCallbacks, McpSlotProvider } from '../src/contract/mcp';
import { createDefaultHost } from '../src/core/defaultHost';
import type { CodexAppServerClient } from '../src/adapters/codex/CodexAppServerClient';
import { CodexRuntime } from '../src/adapters/codex/CodexRuntime';
import { codexChatTurnPolicy, codexRunTurnPolicy } from '../src/adapters/codex/codexTurnPolicy';
import { CODEX_RUN_PERMISSION_PROFILE, assertCodexRunPermissionProfile } from '../src/adapters/codex/codexRunPermissionProfile';
import { CODEX_HOST_MCP_SERVER } from '../src/adapters/codex/codexProtocol';
import { CODEX_RUN_FEATURES_OFF } from '../src/adapters/codex/codexRestrictedProfile';
import { headless } from './owners';

const READ_ONLY = { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess: false } };

/**
 * An app-server that records each turn/start and ends a chat turn when told.
 * Its threads list Michi's MCP server, and `userServers` (name: status) too.
 */
function fakeAppServer(userServers: Record<string, string> = {}, opts: { activeProfile?: (params: Record<string, any>) => unknown } = {}) {
  const turnStarts: Array<Record<string, any>> = [];
  const threadStarts: Array<Record<string, any>> = [];
  const threadResumes: Array<Record<string, any>> = [];
  const handlers = new Map<string, Set<(method: string, params: Record<string, unknown>) => void>>();
  let threads = 0;
  // As codex 0.171 answers: the profile a thread's config selected, else none.
  const active = opts.activeProfile ?? ((params: Record<string, any>) => {
    const name = params.config?.default_permissions;
    return name ? { id: name, extends: params.config.permissions?.[name]?.extends ?? null } : null;
  });
  const client = {
    ensureStarted: async () => {},
    request: async (method: string, params: Record<string, any>) => {
      if (method === 'thread/start') { threadStarts.push(params); return { threadId: `thread-${++threads}`, activePermissionProfile: active(params) }; }
      if (method === 'thread/resume') { threadResumes.push(params); return { thread: { id: params.threadId }, activePermissionProfile: active(params) }; }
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
  return { client: client as unknown as CodexAppServerClient, turnStarts, threadStarts, threadResumes, endTurn };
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
    const host = createDefaultHost({ logLevel: 'silent', ports: { prompt: { stableSystemPrompt: (owner) => (owner?.mode === 'headless' ? 'Run worker prompt' : 'Chat prompt') } } });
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

  it('an Agent Run whose policy does not allow Browse starts and resumes with Codex\'s own web search off; without the flag no key is sent', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      await runSession(runtime, 'attempt-off', { workspaceAccess: 'read_only', nativeWebSearch: false });
      await runSession(runtime, 'attempt-on', { workspaceAccess: 'read_only' });
      const [off, on] = server.threadStarts;
      assert.equal(off.config.web_search, 'disabled');
      assert.equal('web_search' in on.config, false);
      await runtime.loadSession({
        sessionId: 'attempt-resume', owner: headless('attempt-resume'), cwd: os.tmpdir(), model: 'test-model', nativeResumeToken: 'thread-9',
        toolProfile: { allowedToolNames: ['submit_agent_result'] }, permissionBroker: { requestPermission: async () => 'deny' },
        workspaceAccess: 'read_only', nativeWebSearch: false,
      });
      assert.equal(server.threadResumes[0].config.web_search, 'disabled');
    } finally {
      await runtime.shutdown();
    }
  });

  it('an interactive session ignores nativeWebSearch', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      await runtime.newSession({ sessionId: 'chat-1', cwd: os.tmpdir(), model: 'test-model', nativeWebSearch: false });
      assert.equal('web_search' in server.threadStarts[0].config, false);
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

describe('a read-only Agent Run under Codex\'s permission profile (A2)', () => {
  const DENIED = ['/home-real/user/.aws', '/home-real/user/.michi', '/tmp/krb5cc_4242'];

  it('starts its thread under the profile, with no legacy sandbox, the denied paths hidden and secret-named variables dropped', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      const session = await runSession(runtime, 'attempt-ro', { workspaceAccess: 'read_only', readOnlyDeniedPaths: DENIED });
      const [start] = server.threadStarts;
      assert.equal('sandbox' in start, false, 'Codex takes a profile or a sandbox, not both');
      assert.equal(start.approvalPolicy, 'on-request');
      assert.equal(start.config.default_permissions, CODEX_RUN_PERMISSION_PROFILE);
      const profile = start.config.permissions[CODEX_RUN_PERMISSION_PROFILE];
      assert.equal(profile.extends, ':read-only');
      assert.deepEqual(profile.filesystem, Object.fromEntries(DENIED.map((denied) => [denied, 'deny'])));
      assert.deepEqual(start.config.shell_environment_policy, { ignore_default_excludes: false });
      for (let i = 0; i < 2; i += 1) {
        const params = await turn(server, session, 'thread-1');
        assert.equal(params.approvalPolicy, 'on-request');
        assert.equal('sandboxPolicy' in params, false, 'the thread keeps its profile');
      }
    } finally {
      await runtime.shutdown();
    }
  });

  it('bounds instruction discovery on start and resume inside a denied outer checkout', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-outer-repo-')));
    const project = path.join(root, 'workspaces', 'project');
    const cwd = path.join(project, 'src');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(path.join(root, '.git'));
    const denied = ['.git', 'AGENTS.md', 'data.db'].map((name) => path.join(root, name));
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    const options = { cwd, workspaceAccess: 'read_only' as const, readOnlyDeniedPaths: denied,
      toolProfile: { allowedToolNames: ['submit_agent_result'] }, permissionBroker: { requestPermission: async () => 'deny' as const } };
    try {
      await runtime.newSession({ ...options, sessionId: 'start', owner: headless('start') });
      await runtime.loadSession({ ...options, sessionId: 'resume', owner: headless('resume'), nativeResumeToken: 'thread-9' });
      for (const { config } of [server.threadStarts[0], server.threadResumes[0]]) {
        assert.deepEqual(config.project_root_markers, []);
        assert.deepEqual(config.permissions[CODEX_RUN_PERMISSION_PROFILE].filesystem, Object.fromEntries(denied.map((file) => [file, 'deny'])));
      }
      fs.mkdirSync(path.join(project, '.git'));
      await runtime.newSession({ ...options, sessionId: 'nested', owner: headless('nested') });
      assert.equal('project_root_markers' in server.threadStarts[1].config, false);
    } finally {
      await runtime.shutdown();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not start or resume when Codex does not report the profile active', async () => {
    for (const reported of [null, { id: ':read-only', extends: null }, { id: CODEX_RUN_PERMISSION_PROFILE, extends: ':workspace' }]) {
      const server = fakeAppServer({}, { activeProfile: () => reported });
      const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
      try {
        await assert.rejects(runSession(runtime, 'attempt-ro', { workspaceAccess: 'read_only', readOnlyDeniedPaths: DENIED }),
          /did not apply the read-only permission profile/, JSON.stringify(reported));
        await assert.rejects(runtime.loadSession({
          sessionId: 'attempt-resume', owner: headless('attempt-resume'), cwd: os.tmpdir(), model: 'test-model', nativeResumeToken: 'thread-9',
          toolProfile: { allowedToolNames: ['submit_agent_result'] }, permissionBroker: { requestPermission: async () => 'deny' },
          workspaceAccess: 'read_only', readOnlyDeniedPaths: DENIED,
        }), /did not apply the read-only permission profile/);
      } finally {
        await runtime.shutdown();
      }
    }
  });

  it('resumes under the profile too', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      await runtime.loadSession({
        sessionId: 'attempt-resume', owner: headless('attempt-resume'), cwd: os.tmpdir(), model: 'test-model', nativeResumeToken: 'thread-9',
        toolProfile: { allowedToolNames: ['submit_agent_result'] }, permissionBroker: { requestPermission: async () => 'deny' },
        workspaceAccess: 'read_only', readOnlyDeniedPaths: DENIED,
      });
      const [resume] = server.threadResumes;
      assert.equal('sandbox' in resume, false);
      assert.deepEqual(resume.config.permissions[CODEX_RUN_PERMISSION_PROFILE].filesystem, Object.fromEntries(DENIED.map((denied) => [denied, 'deny'])));
    } finally {
      await runtime.shutdown();
    }
  });

  it('uses the scoped roots for a writable Run and preserves them on resume', async () => {
    const roots = ['/workspace/docs', '/workspace/specs'];
    assert.deepEqual(codexRunTurnPolicy('read_write', '/workspace', false, roots), { approvalPolicy: 'on-request', sandboxPolicy: {
      type: 'workspaceWrite', writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
    } });
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      const scope = { workspaceAccess: 'read_write' as const, workspaceWritableRoots: roots, readOnlyDeniedPaths: ['/secrets'] };
      const session = await runSession(runtime, 'scoped', scope);
      await runtime.loadSession({ ...scope, sessionId: 'resumed', owner: headless('resumed'), cwd: '/workspace', model: 'test-model',
        nativeResumeToken: 'thread-9', toolProfile: { allowedToolNames: ['submit_agent_result'] }, permissionBroker: { requestPermission: async () => 'deny' } });
      for (const params of [server.threadStarts[0], server.threadResumes[0]]) {
        const profile = params.config.permissions[params.config.default_permissions];
        assert.equal(profile.extends, ':read-only');
        assert.deepEqual(profile.filesystem, { '/workspace/docs': 'write', '/workspace/specs': 'write', '/secrets': 'deny' });
      }
      assert.equal((await turn(server, session, 'thread-1')).sandboxPolicy, undefined);
    } finally { await runtime.shutdown(); }
  });

  it('a full-access Run writes its folder, home and temp, reads Michi\'s folders only, and keeps the denied paths, approval and network policy on start, turn and resume', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    const denied = ['/home/test/.ssh', '/home/test/.aws', '/home/test/.michi/data.db'];
    const roots = ['/workspace', '/home/test', '/tmp'];
    const scope = { workspaceAccess: 'read_write' as const, workspaceWritableRoots: roots, workspaceReadOnlyRoots: ['/home/test/.michi'],
      readOnlyDeniedPaths: denied, workspacePrivateLoopback: true };
    try {
      const session = await runSession(runtime, 'full', scope);
      await runtime.loadSession({ ...scope, sessionId: 'full-resume', owner: headless('full-resume'), cwd: '/workspace',
        model: 'test-model', nativeResumeToken: 'thread-9', toolProfile: { allowedToolNames: ['submit_agent_result'] },
        permissionBroker: { requestPermission: async () => 'deny' } });
      for (const params of [server.threadStarts[0], server.threadResumes[0]]) {
        const profile = params.config.permissions[params.config.default_permissions];
        assert.equal(profile.extends, ':read-only');
        assert.deepEqual(profile.filesystem, { ...Object.fromEntries(roots.map((root) => [root, 'write'])), '/home/test/.michi': 'read',
          ...Object.fromEntries(denied.map((file) => [file, 'deny'])) });
        assert.deepEqual(profile.network, { enabled: true });
        assert.equal(params.sandbox, undefined, 'the permission profile owns the sandbox');
        assert.equal(params.approvalPolicy, 'on-request');
      }
      const started = await turn(server, session, 'thread-1');
      assert.equal(started.sandboxPolicy, undefined);
      assert.equal(started.approvalPolicy, 'on-request');
    } finally { await runtime.shutdown(); }
  });

  it('a read-only Run the host names no denied paths for, and a read-write one without a profile, keep the legacy sandbox', () => {
    assert.deepEqual(codexRunTurnPolicy('read_only', '/w'), READ_ONLY);
    assert.deepEqual(codexRunTurnPolicy('read_only', '/w', true), { approvalPolicy: 'on-request' });
    assert.equal((codexRunTurnPolicy('read_write', '/w') as { sandboxPolicy?: { type?: string } }).sandboxPolicy?.type, 'workspaceWrite');
    assert.deepEqual(codexRunTurnPolicy('read_write', '/w', true), { approvalPolicy: 'on-request' });
  });

  it('a writing Run with a private loopback runs under a :workspace profile behind the network proxy, on start and resume', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      const write = { workspaceAccess: 'read_write' as const, workspacePrivateLoopback: true };
      const session = await runSession(runtime, 'loopback', write);
      await runtime.loadSession({ ...write, sessionId: 'resumed', owner: headless('resumed'), cwd: '/workspace', model: 'test-model',
        nativeResumeToken: 'thread-9', toolProfile: { allowedToolNames: ['submit_agent_result'] }, permissionBroker: { requestPermission: async () => 'deny' } });
      for (const params of [server.threadStarts[0], server.threadResumes[0]]) {
        assert.equal('sandbox' in params, false);
        assert.equal(params.config.features.network_proxy, true);
        const profile = params.config.permissions[params.config.default_permissions];
        assert.equal(profile.extends, ':workspace');
        assert.deepEqual(profile.network, { enabled: true });
        assert.equal('domains' in profile.network, false, 'no domain is allowed');
        assert.equal('filesystem' in profile, false);
      }
      assert.equal((await turn(server, session, 'thread-1')).sandboxPolicy, undefined);

      // Scoped folders keep their :read-only profile and grants, with the loopback added.
      const scoped = await runSession(runtime, 'scoped-loopback', { ...write, workspaceWritableRoots: ['/workspace/docs'] });
      const scopedStart = server.threadStarts.at(-1)!;
      const scopedProfile = scopedStart.config.permissions[scopedStart.config.default_permissions];
      assert.equal(scopedProfile.extends, ':read-only');
      assert.deepEqual(scopedProfile.filesystem, { '/workspace/docs': 'write' });
      assert.deepEqual(scopedProfile.network, { enabled: true });
      assert.ok(scoped);
    } finally { await runtime.shutdown(); }
  });

  it('a Run that writes its whole workspace in place hides the denied paths under a :workspace profile, offline or with its loopback', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      const inPlace = { workspaceAccess: 'read_write' as const, readOnlyDeniedPaths: DENIED };
      const session = await runSession(runtime, 'in-place', inPlace);
      await runtime.loadSession({ ...inPlace, sessionId: 'resumed', owner: headless('resumed'), cwd: '/home-real/user', model: 'test-model',
        nativeResumeToken: 'thread-9', toolProfile: { allowedToolNames: ['submit_agent_result'] }, permissionBroker: { requestPermission: async () => 'deny' } });
      for (const params of [server.threadStarts[0], server.threadResumes[0]]) {
        assert.equal('sandbox' in params, false, 'Codex takes a profile or a sandbox, not both');
        assert.equal(params.config.default_permissions, 'michi-run-write');
        const profile = params.config.permissions['michi-run-write'];
        assert.equal(profile.extends, ':workspace');
        assert.deepEqual(profile.filesystem, Object.fromEntries(DENIED.map((denied) => [denied, 'deny'])));
        assert.equal(profile.network, undefined, 'offline without a loopback');
        assert.equal(params.config.features?.network_proxy, undefined);
      }
      const params = await turn(server, session, 'thread-1');
      assert.equal(params.approvalPolicy, 'on-request');
      assert.equal('sandboxPolicy' in params, false, 'the thread keeps its profile');

      await runSession(runtime, 'in-place-loopback', { ...inPlace, workspacePrivateLoopback: true });
      const start = server.threadStarts.at(-1)!;
      const profile = start.config.permissions[start.config.default_permissions];
      assert.equal(profile.extends, ':workspace');
      assert.deepEqual(profile.filesystem, Object.fromEntries(DENIED.map((denied) => [denied, 'deny'])));
      assert.deepEqual(profile.network, { enabled: true });
    } finally { await runtime.shutdown(); }
    assert.throws(() => assertCodexRunPermissionProfile({ activePermissionProfile: { id: 'michi-run-write', extends: ':read-only' } }, { workspaceWrite: true }),
      /did not apply the write permission profile/);
  });

  it('the loopback is a read-write Run\'s only: a read-only Run stays offline, and an unconfirmed profile refuses to run', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      await runSession(runtime, 'ro-loopback', { workspaceAccess: 'read_only', workspacePrivateLoopback: true, readOnlyDeniedPaths: DENIED });
      const start = server.threadStarts.at(-1)!;
      assert.equal(start.config.features.network_proxy, undefined);
      assert.equal(start.config.permissions[start.config.default_permissions].network, undefined);
    } finally { await runtime.shutdown(); }
    assert.throws(() => assertCodexRunPermissionProfile({ activePermissionProfile: { id: 'michi-run-write', extends: ':read-only' } }, { privateLoopback: true }),
      /did not apply the write permission profile/);
    assertCodexRunPermissionProfile({ activePermissionProfile: { id: 'michi-run-write', extends: ':workspace' } }, { privateLoopback: true });
  });

  it('a Run given the internet allows every domain behind the proxy, read-only or writing, and keeps its denied paths', async () => {
    const server = fakeAppServer();
    const runtime = new CodexRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, mcpSlots }, { client: server.client });
    try {
      await runSession(runtime, 'ro-internet', { workspaceAccess: 'read_only', workspaceInternet: true, readOnlyDeniedPaths: DENIED });
      const ro = server.threadStarts.at(-1)!;
      assert.equal(ro.config.features.network_proxy, true);
      const roProfile = ro.config.permissions[ro.config.default_permissions];
      assert.equal(ro.config.default_permissions, 'michi-run-read-only');
      assert.equal(roProfile.extends, ':read-only', 'reading the web gives no writes');
      assert.deepEqual(roProfile.network, { enabled: true, domains: { '*': 'allow' } });
      assert.deepEqual(roProfile.filesystem, Object.fromEntries(DENIED.map((denied) => [denied, 'deny'])));

      await runSession(runtime, 'rw-internet', { workspaceAccess: 'read_write', workspacePrivateLoopback: true, workspaceInternet: true, readOnlyDeniedPaths: DENIED });
      const rw = server.threadStarts.at(-1)!;
      const rwProfile = rw.config.permissions[rw.config.default_permissions];
      assert.equal(rwProfile.extends, ':workspace');
      assert.deepEqual(rwProfile.network, { enabled: true, domains: { '*': 'allow' } });
      assert.deepEqual(rwProfile.filesystem, Object.fromEntries(DENIED.map((denied) => [denied, 'deny'])), 'a writing Run online hides the credential stores too');
      assert.equal('sandbox' in rw, false);

      // An interactive chat never takes a Run's option.
      await runSession(runtime, 'ro-offline', { workspaceAccess: 'read_only', readOnlyDeniedPaths: DENIED });
      const offline = server.threadStarts.at(-1)!;
      assert.equal(offline.config.permissions[offline.config.default_permissions].network, undefined);
    } finally { await runtime.shutdown(); }
  });
});

/** An Agent Run Attempt's session on `runtime`. */
function runSession(runtime: CodexRuntime, key: string,
  options: Pick<NewAgentSessionOptions, 'workspaceAccess' | 'workspaceWritableRoots' | 'workspacePrivateLoopback' | 'workspaceInternet' | 'nativeShell' | 'nativeWebSearch' | 'readOnlyDeniedPaths'>): Promise<AgentSession> {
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
