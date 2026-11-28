import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentPolicyCategory, AgentPolicyDecision, type DelegationPolicyV1 } from 'michi-shared';
import type { ActiveTurnResolver } from '../src/agents/agentRunInvocation';
import { DEFAULT_PLATFORM_POLICY } from '../src/agents/runs/effectivePermissionPolicy';
import { deriveParentPermissionSnapshot } from '../src/agents/runs/parentPermissionSnapshot';
import { resolveChatPermissionMode, writeChatPermissionSettings, writeNodePermissionMode } from '../src/services/chatPermissions';
import { closeDb, initDb } from '../src/services/db';
import { callerPermissionPort, resolveCaller, resolveCeiling, resolveExecutorProfile } from '../src/services/runs/callerContext';

const chat = { kind: 'conversation' as const, ownerUserId: 'owner', workspaceId: 'ws', parentNodeId: 'node', runtimeSessionId: 'session' };
const policy: DelegationPolicyV1 = {
  version: 1, scope: 'workspace', scopeId: 'ws', revision: 2, updatedAt: 1, nativeSubagents: 'prompt',
  profiles: { worker: { runtimeId: 'runtime', modelId: 'model', reasoning: 'high' } },
  rules: [{ taskClass: 'build', profile: 'worker', access: 'write', worktreeBase: 'head', when: 'Implement changes' }],
};

test('resolveCaller binds a chat invocation to its durable turn and prefers the runtime tool-call id', async () => {
  const turns: ActiveTurnResolver = {
    resolve(input) {
      assert.deepEqual(input, {
        ownerUserId: 'owner', workspaceId: 'ws', parentNodeId: 'node', runtimeSessionId: 'session',
        runtimeToolCallId: 'runtime-call',
      });
      return { turnId: 'turn', messageId: 'message', toolCallId: 'durable-call' };
    },
  };
  assert.deepEqual(await resolveCaller(chat, turns, 'runtime-call'), {
    ownerUserId: 'owner', workspaceId: 'ws',
    anchor: { parentNodeId: 'node', parentTurnId: 'turn', parentMessageId: 'message', parentToolCallId: 'runtime-call',
      parentRunId: null, parentAttemptId: null },
  });
  const durable = { resolve: () => ({ turnId: 'turn', messageId: 'message', toolCallId: 'durable-call' }) };
  assert.equal((await resolveCaller(chat, durable, null)).anchor.parentToolCallId, 'durable-call');
});

test('resolveCaller refuses a chat without a durable turn and message', async () => {
  for (const active of [null, { turnId: 'turn', messageId: '', toolCallId: null }]) {
    await assert.rejects(resolveCaller(chat, { resolve: () => active }, null), /active Parent turn is not durably anchored/);
  }
});

test('resolveCaller takes a parent Run and Attempt directly from the session binding', async () => {
  const caller = { kind: 'agent_run' as const, ownerUserId: 'owner', workspaceId: 'ws', parentRunId: 'run', parentAttemptId: 'attempt' };
  assert.deepEqual(await resolveCaller(caller, { resolve: () => assert.fail('a Run has no active chat turn') }, 'call'), {
    ownerUserId: 'owner', workspaceId: 'ws',
    anchor: { parentRunId: 'run', parentAttemptId: 'attempt', parentToolCallId: 'call',
      parentNodeId: null, parentTurnId: null, parentMessageId: null },
  });
});

test('resolveExecutorProfile selects a taskClass with its access, worktree base and policy revision', () => {
  assert.deepEqual(resolveExecutorProfile(policy, { taskClass: 'build' }), {
    ok: true, profile: policy.profiles.worker, access: 'write', worktreeBase: 'head', when: 'Implement changes',
    source: { scope: 'workspace', scopeId: 'ws', revision: 2, profileName: 'worker', taskClass: 'build' },
  });
});

test('resolveExecutorProfile defaults a named profile and an explicit runtime/model to read-only', () => {
  const named = resolveExecutorProfile(policy, { profile: 'worker' });
  assert.ok(named.ok);
  assert.deepEqual(named.profile, policy.profiles.worker);
  assert.equal(named.access, 'read');
  assert.equal(named.worktreeBase, undefined);
  assert.deepEqual(named.source, { scope: 'workspace', scopeId: 'ws', revision: 2, profileName: 'worker', taskClass: null });

  const explicit = { runtimeId: 'other', modelId: 'custom', providerId: 'provider' };
  assert.deepEqual(resolveExecutorProfile(null, explicit), { ok: true, profile: explicit, access: 'read', source: null });
  assert.equal(resolveExecutorProfile(null, { profile: 'worker' }).ok, false);
  assert.equal(resolveExecutorProfile(policy, { taskClass: 'missing' }).ok, false);
});

test('resolveCeiling intersects all five sources of permission and budget limits', () => {
  const ceiling = resolveCeiling({
    platform: { ...DEFAULT_PLATFORM_POLICY, maxWallTimeMs: 900 },
    workspace: { ...DEFAULT_PLATFORM_POLICY, maxAttempts: 1 },
    parent: { ...DEFAULT_PLATFORM_POLICY, categories: { [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Deny } },
    definition: { ...DEFAULT_PLATFORM_POLICY, maxTokens: 800 },
    spawn: { ...DEFAULT_PLATFORM_POLICY, maxSpendMicros: 700 },
  });
  assert.equal(ceiling.maxWallTimeMs, 900);
  assert.equal(ceiling.maxAttempts, 1);
  assert.equal(ceiling.categories[AgentPolicyCategory.ShellExec], AgentPolicyDecision.Deny);
  assert.equal(ceiling.maxTokens, 800);
  assert.equal(ceiling.maxSpendMicros, 700);
});

test('Ask, Trust and YOLO chats supply the workspace permission snapshot for a delegated Run', (t) => {
  const db = initDb();
  t.after(closeDb);
  db.prepare("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws', 'Workspace', 'owner', 1, 1)").run();
  db.prepare("INSERT INTO trees (id, workspace_id, root_node_id, last_active_at, created_at) VALUES ('tree', 'ws', 'node', 1, 1)").run();
  db.prepare("INSERT INTO nodes (id, workspace_id, tree_id, kind, title, status, created_at) VALUES ('node', 'ws', 'tree', 'chat', 'Chat', 'idle', 1)").run();
  writeChatPermissionSettings({ global: false, mode: 'ask' }, chat.ownerUserId);
  const workspacePolicy = { ...DEFAULT_PLATFORM_POLICY, maxTokens: 321 };
  const port = callerPermissionPort({ getRun: () => assert.fail('a chat has no parent Run') });
  const chatLookup = t.mock.method(port, 'getChatEffectivePolicy');
  for (const mode of ['ask', 'trust', 'yolo'] as const) {
    writeNodePermissionMode(chat.parentNodeId, mode, chat.ownerUserId);
    assert.equal(resolveChatPermissionMode(chat.parentNodeId, chat.ownerUserId), mode);
    const snapshot = deriveParentPermissionSnapshot({
      ...chat, invocationMode: 'delegated', parentRunId: null, parentAttemptId: null, workspacePolicy,
    }, port);
    assert.deepEqual(snapshot, { source: { kind: 'parent_chat', parentNodeId: 'node' }, policy: workspacePolicy }, mode);
    assert.deepEqual(chatLookup.mock.calls.at(-1)?.result, workspacePolicy, mode);
  }
  assert.equal(chatLookup.mock.callCount(), 3);
});
