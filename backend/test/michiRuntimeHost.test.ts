import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { assertHostPorts, createDefaultHost } from 'michi-runtime';
import { createMichiRuntimeHost } from '../src/agents/michiRuntimeHost';
import * as agentConfig from '../src/services/agentConfig';
import * as agentOwner from '../src/services/agentOwner';
import * as backgroundSubagentRegistry from '../src/services/backgroundSubagentRegistry';
import * as dbRepository from '../src/services/dbRepository';
import * as logger from '../src/services/logger';
import * as titleGeneration from '../src/services/titleGeneration';
import * as workflowRunHub from '../src/services/workflowRunHub';
import * as assistantPolicy from '../src/assistant/policy';
import { michiPermissionPolicy } from '../src/agents/chatApprovalState';
import { chatHub } from '../src/agents/chatHub';
import * as kiroHostText from '../src/agents/hostText/kiro';
import { CLAUDE_RESTRICTED_DISALLOWED_TOOLS, claudeSpawnPolicy } from 'michi-runtime/internal/adapters/claude/claudeRestrictedProfile';
import {
  CODEX_RESTRICTED_FEATURES_OFF, CODEX_RESTRICTED_TURN_POLICY, codexRestrictedMcpCheck, codexRestrictedThreadConfig, codexThreadSandbox,
} from 'michi-runtime/internal/adapters/codex/codexRestrictedProfile';
import * as permissionPolicy from '../src/agents/permissionPolicy';
import * as preamble from '../src/agents/preamble';
import * as runtimeDeps from '../src/agents/runtimeDeps';
import * as sessionRegistry from '../src/agents/sessionRegistry';
import { TurnMetadataState } from '../src/agents/turnMetadataState';
import type { AgentSession, RuntimeSessionOwner } from '../src/agents/types';
import { chatOwner, runOwner } from './helpers/owners';

type AnyFn = (...args: any[]) => any;
const chat: RuntimeSessionOwner = chatOwner('n1');
const run: RuntimeSessionOwner = runOwner('r1', 'a1');

/**
 * Stubs `target[name]` with a function returning a unique value, invokes the
 * port, and checks the stub got exactly `args` (and `thisArg`, for instance
 * methods) and the port returned the stub's value.
 */
function expectDelegation(
  t: TestContext,
  target: object,
  name: string,
  invoke: () => unknown,
  args: unknown[],
  thisArg?: unknown,
): void {
  const result = Symbol(name);
  const stub = t.mock.method(target as Record<string, AnyFn>, name, () => result);
  const returned = invoke();
  assert.equal(stub.mock.callCount(), 1);
  assert.deepEqual(stub.mock.calls[0].arguments, args);
  if (thisArg !== undefined) assert.equal(stub.mock.calls[0].this, thisArg);
  assert.equal(returned, result);
}

describe('createMichiRuntimeHost', () => {
  it('provides every port an adapter can require, without an interaction broker', () => {
    const host = createMichiRuntimeHost();
    assertHostPorts(host, [
      'config', 'prompt', 'profile', 'bindings', 'sessions', 'permissions', 'principal', 'observability', 'title',
      'backgroundTurns', 'workflows', 'backgroundSubagents', 'onSessionStateChanged', 'bindings.crewMemory',
    ], 'test');
    assert.equal(host.interaction, undefined);
  });
});

describe('config', () => {
  const { config } = createMichiRuntimeHost();

  it('titleModel disables sidecar titles for runtimes titleModelConfig does not know', () => {
    for (const runtimeId of ['crew', 'pi']) {
      assert.deepEqual(config.titleModel(runtimeId), { model: null, timeoutMs: titleGeneration.DEFAULT_TITLE_TIMEOUT_MS });
    }
  });

  it('onDefaultModelChanged → agentConfigEvents model_changed', () => {
    const events = agentConfig.agentConfigEvents;
    const seen: unknown[] = [];
    const before = events.listenerCount('model_changed');
    const off = config.onDefaultModelChanged((event) => seen.push(event));
    assert.equal(events.listenerCount('model_changed'), before + 1);
    events.emit('model_changed', { runtime: 'claude', model: 'opus' });
    off();
    assert.equal(events.listenerCount('model_changed'), before);
    events.emit('model_changed', { runtime: 'claude', model: 'sonnet' });
    assert.deepEqual(seen, [{ runtime: 'claude', model: 'opus' }]);
  });

  it('features.nativeMemory is off for every runtime and user: Michi Memory is the one store', () => {
    for (const runtimeId of ['claude', 'codex', 'kiro', 'crew']) {
      assert.equal(config.features.nativeMemory?.(runtimeId, 'u1'), false);
      assert.equal(config.features.nativeMemory?.(runtimeId, null), false);
    }
  });
});

describe('prompt', () => {
  const { prompt } = createMichiRuntimeHost();

  it('firstTurnPrefix passes the artifact tools of the profile', () => {
    const manifest = { cwd: '/w', contextManifest: [{ name: 'spec', filePath: '.contexts/spec.md' }], artifactCount: 3 };
    assert.doesNotMatch(prompt.firstTurnPrefix({ ...manifest, toolProfile: { assistant: true } }), /list_artifacts|search_artifacts/);
  });

  it('a first-turn manifest names no lookup tool a primary Agent lacks', () => {
    const manifest = { cwd: '/w', contextManifest: [{ name: 'spec', filePath: '.contexts/spec.md' }], artifactCount: 4 };
    assert.match(prompt.firstTurnPrefix(manifest), /`list_artifacts` to browse them and `search_artifacts`/);
    const primary = prompt.firstTurnPrefix({ ...manifest, toolProfile: { allowedToolNames: ['read'] } });
    assert.match(primary, /- spec — \.contexts\/spec\.md/);
    assert.doesNotMatch(primary, /list_artifacts|search_artifacts/);
  });

  it('preamble names no artifact tools for an allow-list without them (an Agent Run)', () => {
    const input = { cwd: '/w', enableFollowUps: true };
    assert.match(prompt.preamble(input), /`list_artifacts` —/);
    assert.doesNotMatch(prompt.preamble({ ...input, toolProfile: { allowedToolNames: ['save_artifact'] } }), /list_artifacts|search_artifacts|delete_artifact/);
  });

  it('a native fork parent is named by its stored title in both first-turn prompts', (t) => {
    t.mock.method(dbRepository, 'getNode', (id: string) => (id === 'p' ? { id: 'p', title: 'Parent chat' } : undefined));
    const input = { cwd: '/w', nativeForkParentNodeId: 'p' };
    assert.match(prompt.firstTurnPrefix(input), /a branch of the thread "Parent chat" \(node p\)/);
    assert.match(prompt.preamble({ ...input, enableFollowUps: true }), /a branch of the thread "Parent chat" \(node p\)/);
  });

  it('a check-in\'s closed profile gets the check-in head, never V\'s; V\'s open profile and a closed profile without nothing_to_do keep the assistant\'s', () => {
    const checkin = assistantPolicy.assistantToolProfile('checkin');
    assert.equal(assistantPolicy.isCompanionProfile(checkin), true);
    for (const profile of [assistantPolicy.assistantToolProfile('main'),
      { ...assistantPolicy.assistantToolProfile(), restricted: true, allowedToolNames: assistantPolicy.MAIN_TOOL_NAMES }, undefined]) {
      assert.equal(assistantPolicy.isCompanionProfile(profile), false, JSON.stringify(profile));
    }
    // Claude and Codex: the stable system prompt; Kiro: the first message's preamble.
    assert.equal(prompt.stableSystemPrompt(chat, 'sentinel', false, false, true, checkin),
      preamble.buildStableSystemPrompt('sentinel', false, false, 'companion', []));
    assert.equal(prompt.stableSystemPrompt(chat, 'sentinel', false, false, true, assistantPolicy.assistantToolProfile('main')),
      preamble.buildStableSystemPrompt('sentinel', false, false, 'assistant', []));
    assert.equal(prompt.preamble({ cwd: '/w', enableFollowUps: false, toolProfile: checkin }),
      preamble.buildPreamble({ cwd: '/w', enableFollowUps: false, artifactTools: [], toolCapabilities: 'companion' }));
    assert.equal(prompt.preamble({ cwd: '/w', enableFollowUps: false, toolProfile: assistantPolicy.assistantToolProfile('main') }),
      preamble.buildPreamble({ cwd: '/w', enableFollowUps: false, artifactTools: [], toolCapabilities: 'assistant' }));
  });

  it('stableSystemPrompt matches the direct calls byte for byte', () => {
    // ClaudeSessionManager.ts:232-233 and CodexRuntime.ts:662.
    assert.equal(prompt.stableSystemPrompt(chat, 'sentinel', true, false, true), preamble.buildStableSystemPrompt('sentinel', true, false, 'assistant'));
    assert.equal(prompt.stableSystemPrompt(chat, 'sentinel', true, true), preamble.buildStableSystemPrompt('sentinel', true, true));
    assert.equal(prompt.stableSystemPrompt(chat, 'sentinel-followups-tool-overview', false, false, false), preamble.buildStableSystemPrompt('sentinel-followups-tool-overview', false, false, 'michi'));
    assert.equal(prompt.stableSystemPrompt(null), preamble.buildStableSystemPrompt());
  });

  it('gives a Run the worker prompt, whatever the adapter asks for, over a chat\'s own', () => {
    for (const text of [prompt.stableSystemPrompt(run, 'sentinel', true, true), preamble.buildPreamble({ cwd: '/w', enableFollowUps: true, owner: run })]) {
      assert.match(text, /^You are the worker of a Michi Agent Run/);
      assert.doesNotMatch(text, /\[(?:TITLE|FOLLOW-UP|BRANCH-OVERVIEW)[ :]/);
    }
    assert.match(prompt.stableSystemPrompt(chat), /\[FOLLOW-UP 1\/3:/);
  });

  it('turnSuffix carries the Kiro and Crew protocol text', () => {
    const tools = prompt.turnSuffix({ metadataChannel: 'tools', userTurnCount: 2, enableFollowUps: true, owner: chat });
    assert.equal(tools, preamble.followUpReminder(2, true));
    assert.match(tools, /last line.*\[BRANCH-OVERVIEW:/i);
    assert.doesNotMatch(tools, /set_branch_overview|MICHI_METADATA_DONE|\[TITLE:/);
    const disabled = prompt.turnSuffix({ metadataChannel: 'tools', userTurnCount: 3, enableFollowUps: false, owner: chat });
    assert.match(disabled, /\[BRANCH-OVERVIEW:/);
    assert.doesNotMatch(disabled, /FOLLOW-UP/);
    assert.equal(prompt.turnSuffix({ metadataChannel: 'inline', userTurnCount: 1, enableFollowUps: false, owner: chat }), kiroHostText.crewTurnFormat(false));
    assert.equal(prompt.turnSuffix({ metadataChannel: 'inline', userTurnCount: 1, enableFollowUps: true, owner: run }), '');
    assert.equal(prompt.turnSuffix({ metadataChannel: 'tools', userTurnCount: 3, enableFollowUps: false, owner: run }), '');
  });

  it('mcpSessionReminder routes tools without naming retired metadata tools', () => {
    const reminder = prompt.mcpSessionReminder!('sid-1');
    assert.equal(reminder, kiroHostText.kiroMcpSessionReminder('sid-1'));
    assert.doesNotMatch(reminder, /set_branch_overview|set_follow_ups/);
    const skill = prompt.mcpSessionReminder!('sid-1', { skill: true });
    assert.ok(skill.includes('"sid-1"') && skill.includes('session_id'));
    assert.equal(/set_branch_overview|set_follow_ups/.test(skill), false);
  });

  it('followUpsTurnReminder → followUpsExperiment.followUpsTurnReminder', () => {
    assert.equal(prompt.followUpsTurnReminder(3, true, 'sentinel'), preamble.FOLLOW_UPS_REMINDER);
    assert.equal(prompt.followUpsTurnReminder(3, true, 'sentinel', false), '');
    assert.equal(prompt.followUpsTurnReminder(3, false, 'sentinel', false), '');
  });

  it('turnMetadata → a new TurnMetadataState', () => {
    const sentinel = prompt.turnMetadata('sentinel');
    assert.ok(sentinel instanceof TurnMetadataState);
    assert.notEqual(prompt.turnMetadata('sentinel'), sentinel);
  });
});

describe('profile', () => {
  const { profile } = createMichiRuntimeHost();
  const toolProfile = { allowedToolNames: ['list_threads'], restricted: true };

  it('honors generic restricted profiles and both legacy Meta agent toolsets', () => {
    assert.equal(profile.isRestricted(toolProfile), true);
    assert.equal(profile.isRestricted({ assistant: true }), false);
    assert.equal(profile.isRestricted({ maintenance: true }), true);
    assert.equal(profile.isRestricted(undefined), false);
    assert.equal(profile.isRestricted({ allowedToolNames: [] }), false);
  });

  it('unsupportedError → new AssistantRuntimeUnsupportedError(runtimeId)', () => {
    const error = profile.unsupportedError('kiro');
    assert.ok(error instanceof assistantPolicy.AssistantRuntimeUnsupportedError);
    assert.equal(error.message, new assistantPolicy.AssistantRuntimeUnsupportedError('kiro').message);
  });

  it('the adapters and the default host lock a restricted session down exactly as Michi locks its assistant', () => {
    const fallback = createDefaultHost().profile;
    const restricted = { ...assistantPolicy.assistantToolProfile(), restricted: true };
    for (const ownerMode of ['interactive', 'headless'] as const) {
      for (const permissionMode of ['yolo', 'ask', undefined] as const) {
        for (const toolProfile of [restricted, { restricted: true }, { maintenance: true as const }, undefined, { allowedToolNames: ['read'] }]) {
          const input = { ownerMode, permissionMode, toolProfile };
          // The Claude adapter gets the host's verdict: Michi's isRestricted is isAssistantProfile.
          assert.deepEqual(claudeSpawnPolicy(profile.isRestricted(toolProfile), input), assistantPolicy.claudeSpawnPolicy(input));
        }
      }
    }
    assert.deepEqual([...CLAUDE_RESTRICTED_DISALLOWED_TOOLS], [...assistantPolicy.CLAUDE_ASSISTANT_DISALLOWED_TOOLS]);
    assert.equal(fallback.isRestricted(restricted), assistantPolicy.isAssistantProfile(restricted));
    // The Codex adapter: sandbox, turn policy and approvals; its thread config and MCP check are Michi's own (re-exported).
    for (const toolProfile of [restricted, { restricted: true }, { maintenance: true as const }, undefined, { allowedToolNames: ['read'] }]) {
      assert.equal(codexThreadSandbox(profile.isRestricted(toolProfile)), assistantPolicy.codexThreadSandbox(toolProfile));
    }
    assert.deepEqual(CODEX_RESTRICTED_TURN_POLICY, assistantPolicy.CODEX_ASSISTANT_TURN_POLICY);
    assert.equal(assistantPolicy.codexAssistantApproval(), 'decline', 'the adapter declines every approval of a restricted session');
    assert.equal(assistantPolicy.codexAssistantThreadConfig, codexRestrictedThreadConfig);
    assert.equal(assistantPolicy.codexAssistantMcpCheck, codexRestrictedMcpCheck);
    assert.equal(assistantPolicy.CODEX_ASSISTANT_FEATURES_OFF, CODEX_RESTRICTED_FEATURES_OFF);
    assert.equal(assistantPolicy.CODEX_MICHI_MCP_SERVER, '__michi_internal__');
  });
});

describe('bindings', () => {
  const { bindings } = createMichiRuntimeHost();

  it('recordNativeSessionId → dbRepository.setNodeExternalSessionId', (t) => {
    expectDelegation(t, dbRepository, 'setNodeExternalSessionId', () => bindings.recordNativeSessionId(chat, 'native-1'), ['n1', 'native-1']);
  });

  it('recordNativeSessionId fails closed for an Agent Run owner, without touching the store', (t) => {
    const store = t.mock.method(dbRepository, 'setNodeExternalSessionId', () => {});
    assert.throws(() => bindings.recordNativeSessionId(run, 'native-1'), /Only a chat session records a native session id/);
    assert.equal(store.mock.callCount(), 0);
  });

  it('recordNativeSessionId rethrows the store failure unchanged', (t) => {
    const failure = new Error('Cannot bind native session: node n1 does not exist');
    t.mock.method(dbRepository, 'setNodeExternalSessionId', () => { throw failure; });
    assert.throws(() => bindings.recordNativeSessionId(chat, 'native-1'), (error: unknown) => error === failure);
  });
});

describe('sessions', () => {
  const { sessions } = createMichiRuntimeHost();
  const session: AgentSession = {
    id: 'n1', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
    async *send() {}, cancel: () => {},
  };

  it('is the process-wide registry: the app reads what an adapter registers through the port', () => {
    try {
      sessions.registerSession(session, 'u1', chat);
      assert.equal(sessionRegistry.getSession('n1'), session);
      assert.equal(sessionRegistry.getSessionForOwner('n1', chat, 'u1'), session);
      assert.equal(createMichiRuntimeHost().sessions.getSession('n1'), session);
      sessions.dropSession('n1');
      assert.equal(sessionRegistry.getSession('n1'), undefined);
    } finally {
      sessionRegistry.clearAllSessions();
    }
  });
});

describe('permissions', () => {
  const { permissions } = createMichiRuntimeHost();

  it('is the port the sessions\' ChatApprovalState uses, with the delegation policy\'s native subagent rule', () => {
    for (const [key, method] of Object.entries(michiPermissionPolicy)) assert.equal(permissions[key as keyof typeof permissions], method, key);
    assert.deepEqual(Object.keys(permissions).filter((key) => !(key in michiPermissionPolicy)), ['nativeSubagentPolicy']);
  });

  it('forced → permissionPolicy.forcedChatDecision, its reason only (D19)', (t) => {
    const call = { input: { command: 'git push' } };
    const forced = t.mock.method(permissionPolicy, 'forcedChatDecision',
      () => ({ decision: 'ask' as const, reason: 'Leaves this machine.', verdict: { consequence: 'egress' as const } }));
    assert.deepEqual(permissions.forced!({ owner: chat, ownerUserId: 'u1', toolName: 'Bash', nativeRequest: true, hostTool: false, call }),
      { reason: 'Leaves this machine.' });
    assert.deepEqual(forced.mock.calls[0].arguments, [chat, 'Bash', call, true, false]);
    forced.mock.mockImplementation(() => null);
    assert.equal(permissions.forced!({ owner: chat, ownerUserId: null, toolName: 'Read' }), null);
    assert.deepEqual(forced.mock.calls[1].arguments, [chat, 'Read', {}, false, false]);
  });

  it('turnGuard → permissionPolicy.chatTurnGuard: none, egress, or work for Michi\'s own', (t) => {
    const guard = (michiDriven: boolean) => ({ michiDriven, outsideContent: true, outsideSourced: false, background: false });
    const read = t.mock.method(permissionPolicy, 'chatTurnGuard', () => null);
    assert.equal(permissions.turnGuard!(chat, 'u1'), 'none');
    read.mock.mockImplementation(() => guard(false));
    assert.equal(permissions.turnGuard!(chat, 'u1'), 'egress');
    read.mock.mockImplementation(() => guard(true));
    assert.equal(permissions.turnGuard!(chat, 'u1'), 'work');
    assert.deepEqual(read.mock.calls[0].arguments, [chat]);
  });

  it('resetToken → runtimeDeps chatPermissions.resetToken for the chat owner', (t) => {
    const resetToken = t.mock.fn((_nodeId: string, _userId?: string | null) => 'token-1');
    t.mock.method(runtimeDeps, 'getRuntimeDeps', () => ({ chatPermissions: { resetToken } }));
    t.mock.method(permissionPolicy, 'permissionOwnerUserId', () => 'owner-u');
    assert.equal(permissions.resetToken!(chat, undefined), 'token-1');
    assert.deepEqual(resetToken.mock.calls[0].arguments, ['n1', 'owner-u']);
  });

  it('resetToken is undefined for Agent Runs and without configured runtime deps', (t) => {
    const getDeps = t.mock.method(runtimeDeps, 'getRuntimeDeps', () => { throw new Error('runtime deps not configured'); });
    assert.equal(permissions.resetToken!(run, 'u1'), undefined);
    assert.equal(getDeps.mock.callCount(), 0);
    assert.equal(permissions.resetToken!(chat, 'u1'), undefined);
    assert.equal(getDeps.mock.callCount(), 1);
  });
});

describe('principal', () => {
  const { principal } = createMichiRuntimeHost();

  it('resolve → ownerUserId ?? LOCAL_AGENT_OWNER_ID', () => {
    assert.equal(principal.resolve('u1'), 'u1');
    assert.equal(principal.resolve(null), agentOwner.LOCAL_AGENT_OWNER_ID);
    assert.equal(principal.resolve(undefined), agentOwner.LOCAL_AGENT_OWNER_ID);
  });

  it('enforceUserOwnership → process.env.MICHI_CLOUD === "1", read on every call', () => {
    const original = process.env.MICHI_CLOUD;
    try {
      process.env.MICHI_CLOUD = '1';
      assert.equal(principal.enforceUserOwnership(), true);
      process.env.MICHI_CLOUD = '0';
      assert.equal(principal.enforceUserOwnership(), false);
      delete process.env.MICHI_CLOUD;
      assert.equal(principal.enforceUserOwnership(), false);
    } finally {
      if (original === undefined) delete process.env.MICHI_CLOUD;
      else process.env.MICHI_CLOUD = original;
    }
  });
});

describe('title', () => {
  const { title } = createMichiRuntimeHost();

  it('enabled is true for every runtime, as Michi titles every chat today', () => {
    for (const runtimeId of ['kiro', 'crew', 'codex', 'claude', 'pi']) assert.equal(title.enabled(runtimeId), true);
  });
});

describe('backgroundTurns', () => {
  const { backgroundTurns } = createMichiRuntimeHost();

  it('consume → chatHub.startSelfTurn, on the chat node the owner stands for', (t) => {
    const events = (async function* () {})();
    const turn = { chatId: 'n1', owner: chat, ownerUserId: null, events };
    expectDelegation(t, chatHub, 'startSelfTurn', () => backgroundTurns!.consume(turn),
      [{ chatId: 'n1', nodeId: 'n1', ownerUserId: null, events }], chatHub);
  });

  it('consume cancels and drains a turn whose owner is not a chat', async (t) => {
    const start = t.mock.method(chatHub, 'startSelfTurn', () => {});
    let warned!: () => void;
    const logged = new Promise<void>((resolve) => { warned = resolve; });
    const warn = t.mock.method(logger.log, 'warn', () => { warned(); });
    let cancelled = false;
    let drained!: () => void;
    const done = new Promise<void>((resolve) => { drained = resolve; });
    const events = (async function* () { yield { kind: 'chunk', text: 'a' } as const; drained(); })();
    backgroundTurns!.consume({ chatId: 'a1', owner: run, events, cancel: () => { cancelled = true; } });
    await done;
    await logged;
    assert.equal(cancelled, true);
    assert.equal(start.mock.callCount(), 0);
    assert.deepEqual(warn.mock.calls.map((call) => call.arguments),
      [['chat', 'background turn discarded: its owner is not a chat', { chatId: 'a1', mode: 'headless' }]]);
  });
});

describe('workflows', () => {
  const { workflows } = createMichiRuntimeHost();
  const hub = workflowRunHub.workflowRunHub;
  const context = { ownerUserId: 'u1', workspaceId: 'w1', owner: chat };
  const mutate = (run: any) => run;

  it('update → workflowRunHub.update, on the chat node the owner stands for (none for an Agent Run)', (t) => {
    expectDelegation(t, hub, 'update', () => workflows!.update(context, 'kiro', 'wf1', mutate),
      [{ ownerUserId: 'u1', workspaceId: 'w1', nodeId: 'n1' }, 'kiro', 'wf1', mutate], hub);
    t.mock.restoreAll();
    expectDelegation(t, hub, 'update', () => workflows!.update({ ...context, owner: run }, 'claude', 'task1', mutate),
      [{ ownerUserId: 'u1', workspaceId: 'w1', nodeId: null }, 'claude', 'task1', mutate], hub);
  });
});

describe('backgroundSubagents', () => {
  const { backgroundSubagents } = createMichiRuntimeHost();
  const registry = backgroundSubagentRegistry.backgroundSubagentRegistry;
  const context = { ownerUserId: 'u1', workspaceId: 'w1', owner: chat };
  const michiContext = { ownerUserId: 'u1', workspaceId: 'w1', nodeId: 'n1' };

  it('report → backgroundSubagentRegistry.report, for the chat node the owner stands for', (t) => {
    const ids = ['s1'];
    expectDelegation(t, registry, 'report', () => backgroundSubagents!.report(context, 'claude:1', ids), [michiContext, 'claude:1', ids], registry);
  });

  it('report passes on which of the ids still run', (t) => {
    const ids = ['s1', 's2'];
    const running = ['s2'];
    expectDelegation(t, registry, 'report', () => backgroundSubagents!.report(context, 'claude:1', ids, running), [michiContext, 'claude:1', ids, running], registry);
  });

  it('end → backgroundSubagentRegistry.end, for the chat node the owner stands for', (t) => {
    const ends = [{ sessionId: 's1', outcome: 'stopped' }] as never[];
    expectDelegation(t, registry, 'end', () => backgroundSubagents!.end(context, 'codex:1', ends), [michiContext, 'codex:1', ends], registry);
  });

  it('an Agent Run owner reports no background subagents', (t) => {
    const report = t.mock.method(registry, 'report', () => {});
    const end = t.mock.method(registry, 'end', () => {});
    backgroundSubagents!.report({ ...context, owner: run }, 'claude:1', ['s1']);
    backgroundSubagents!.end({ ...context, owner: run }, 'claude:1', []);
    assert.equal(report.mock.callCount() + end.mock.callCount(), 0);
  });
});
