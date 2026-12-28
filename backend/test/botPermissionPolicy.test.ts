import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { WORK_TOOL } from 'michi-shared';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { chatPermissionMode, forcedChatDecision, resolveChatPolicy } from '../src/agents/permissionPolicy';
import { ApprovalCoordinator } from 'michi-runtime/internal/core/approvals';
import { michiPermissionPolicy } from '../src/agents/chatApprovalState';
import { callConsequence } from '../src/agents/callConsequence';
import { chatOwner } from './helpers/owners';

afterEach(__resetRuntimeDeps);

test('all Bot egress, including non-danger egress, asks under every tier and existing session trust', () => {
  configureRuntimeDeps({
    dataDir: '/tmp/bot-permissions',
    historyStore: {
      getNode: id => ({ id, workspace_id: 'ws', bot_id: id === 'bot' ? 'b1' : null, permission_mode: 'trust' }) as any,
      listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null,
    },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined },
    chatPermissions: { getMode: () => 'yolo', hasGrant: () => true, grant() {} },
  });
  const tool = 'mcp__calendar__create_event';
  assert.equal(chatPermissionMode(chatOwner('bot'), 'owner'), 'trust', 'Bot tier overrides the ordinary global setting');
  assert.equal(chatPermissionMode(chatOwner('ordinary'), 'owner'), 'yolo');
  assert.equal(michiPermissionPolicy.turnGuard!(chatOwner('bot'), 'owner'), 'egress');
  assert.equal(callConsequence({ toolName: tool }).consequence, 'egress');
  assert.equal(callConsequence({ toolName: tool }).danger, undefined);
  for (const mode of ['ask', 'trust', 'yolo'] as const) {
    assert.equal(resolveChatPolicy(chatOwner('bot'), 'owner', tool, true, mode), 'ask');
    assert.equal(forcedChatDecision(chatOwner('bot'), tool)?.decision, 'ask');
    assert.equal(forcedChatDecision(chatOwner('ordinary'), tool), null);
    if (mode !== 'ask') assert.equal(resolveChatPolicy(chatOwner('ordinary'), 'owner', tool, true, mode), 'allow');
    const coordinator = new ApprovalCoordinator({ permissions: michiPermissionPolicy });
    coordinator.accept('allow_session', chatOwner('bot'), undefined, 'owner');
    assert.equal(coordinator.policy(chatOwner('bot'), 'owner', tool, true, mode), 'ask');
    assert.equal(coordinator.policy(chatOwner('bot'), 'owner', 'Read', false, mode), 'allow');
  }
  assert.equal(resolveChatPolicy(chatOwner('bot'), 'owner', 'CronCreate', true, 'yolo'), 'deny');
});

test('a Bot moves its own tasks without a prompt in every mode; the same names on another server ask', () => {
  configureRuntimeDeps({
    dataDir: '/tmp/bot-permissions',
    historyStore: { getNode: id => ({ id, workspace_id: 'ws', bot_id: 'b1', permission_mode: 'ask' }) as any, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined },
  });
  for (const mode of ['ask', 'trust', 'yolo'] as const) {
    for (const name of Object.values(WORK_TOOL)) {
      if (name === WORK_TOOL.edit || (name === WORK_TOOL.routine && mode === 'ask')) continue;
      assert.equal(resolveChatPolicy(chatOwner('bot'), 'owner', `mcp____michi_internal____${name}`, true, mode), 'allow', `${mode} ${name}`);
    }
    assert.equal(resolveChatPolicy(chatOwner('bot'), 'owner', 'mcp__tracker__task_finish', true, mode), 'ask');
  }
});

test('edit_place uses file-edit approvals under all four Bot tiers and runtime names', () => {
  configureRuntimeDeps({
    dataDir: '/tmp/bot-permissions',
    historyStore: { getNode: id => ({ id, workspace_id: 'ws', bot_id: 'b1', permission_mode: 'ask' }) as any,
      listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => '', resolveReasoning: () => undefined },
  });
  for (const tier of ['ask', 'approve_for_me', 'trust', 'yolo'] as const) {
    const mode = tier === 'approve_for_me' ? 'ask' : tier;
    for (const [name, native, host] of [
      ['edit_place', false, false], ['edit_place', true, true],
      ['mcp____michi_internal____edit_place', true, false], ['@michi/edit_place', true, false],
    ] as const) {
      assert.equal(callConsequence({ toolName: name, hostTool: host }).consequence, 'local', name);
      assert.equal(resolveChatPolicy(chatOwner('bot'), 'owner', name, native, mode, host), mode === 'ask' ? 'ask' : 'allow', `${tier} ${name}`);
    }
  }
});
