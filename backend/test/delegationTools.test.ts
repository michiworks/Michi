import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunStatus, type AgentRunDtoV1, type AgentRunListQueryV1, type DelegationPolicyBodyV1 } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { effectiveDelegationPolicyForChat, proposeDelegationPolicy, readDelegationDraft, writeDelegationPolicy } from '../src/services/delegationPolicies';
import { createAgentRunToolBridge } from '../src/agents/runToolBridge';
import type { AgentRunCaller } from '../src/agents/agentRunInvocation';

// isolateUserDirs (the test preload) points MICHI_DATA_DIR at a temporary directory for this file.

const LOCAL = 'local-user';
const CHAT: AgentRunCaller = { kind: 'conversation', ownerUserId: LOCAL, workspaceId: 'ws-a', parentNodeId: 'n-a' };
const POLICY: DelegationPolicyBodyV1 = {
  nativeSubagents: 'redirect',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'git_worktree' },
  ],
};

const HASH = 'a'.repeat(64);
/** A snapshot that names the runtime and access it was asked for. */
const SNAPSHOT = (runtimeId: string, writes: boolean) => ({ version: 1 as const, entries: [{
  id: `${runtimeId}-${writes ? 'writes' : 'reads'}`, kind: 'tool' as const, revision: 'test', schemaHash: HASH, contentHash: HASH,
  configHash: HASH, publicConfig: {}, credentialBindingIds: [],
}] });

function bridge(caller: AgentRunCaller = CHAT, activeRuns: Array<Partial<AgentRunDtoV1>> = []) {
  const spawned: any[] = [];
  const invoker = createAgentRunToolBridge({
    caller,
    activeTurns: { resolve: () => ({ turnId: 'turn-a', messageId: 'message-a', toolCallId: null }) },
    definitions: { discoverEnabled: () => [] },
    coordinator: {
      events: { subscribeAll: () => () => {} },
      async spawn(input: any) {
        spawned.push(input);
        return { id: 'run-1', effectiveDefinition: input.ephemeralDefinition, definitionId: null, definitionRevision: null, task: input.task, status: AgentRunStatus.Queued } as never;
      },
      async start() { return null; },
    } as never,
    repository: { listRuns: (_owner: string, query: AgentRunListQueryV1) => activeRuns.filter((run) => !query.statuses || query.statuses.includes(run.status!)) } as never,
    watches: { watchSpawnedRun: () => null } as never,
    delegation: {
      runtimeIds: () => ['claude', 'codex'],
      effective: effectiveDelegationPolicyForChat,
      propose: proposeDelegationPolicy,
    },
    defaultCapabilities: (_owner, _workspace, runtimeId, writes) => SNAPSHOT(runtimeId, writes),
  });
  return Object.assign(invoker, { spawned });
}

before(() => {
  closeDb();
  initDb();
  getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-a', 'A', NULL, 1, 1);
    INSERT INTO nodes (id, workspace_id) VALUES ('n-a', 'ws-a');`);
});
beforeEach(() => { getDb().exec('DELETE FROM delegation_policies; DELETE FROM delegation_policy_drafts;'); });
after(() => closeDb());

describe('propose_delegation_policy', () => {
  test('returns the card\'s draft for the workspace and writes no policy', async () => {
    const result = await bridge().invoke('propose_delegation_policy', { policy: POLICY });
    assert.equal(result.status, 'delegation_policy_proposed');
    assert.equal(result.scope, 'workspace');
    assert.equal(result.scopeId, 'ws-a');
    assert.match(result.note as string, /nothing applies until they confirm/);
    assert.equal(readDelegationDraft(LOCAL, result.draftId as string)?.draft.status, 'pending');
    assert.equal(effectiveDelegationPolicyForChat(LOCAL, 'n-a'), null);
  });

  test('refuses a policy with every problem and its fix, and a runtime that runs no Agent Runs here', async () => {
    await assert.rejects(() => bridge().invoke('propose_delegation_policy', { policy: { ...POLICY, rules: [{ taskClass: 'Simple', profile: 'x', access: 'write' }] } }),
      (error: Error) => /rules\[0\]\.taskClass: .*Fix: Use lowercase snake_case/.test(error.message) && /rules\[0\]\.profile: .*Fix: Use one of: codex-quick/.test(error.message));
    await assert.rejects(() => bridge().invoke('propose_delegation_policy', { policy: { ...POLICY, profiles: { 'codex-quick': { runtimeId: 'gemini' } } } }),
      /profiles\.codex-quick\.runtimeId: Runtime "gemini" cannot run Agent Runs here\. Fix: Use one of: claude, codex/);
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM delegation_policy_drafts').get()!.n, 0);
  });

  test('is a chat\'s only: an Agent Run has no user to confirm it', async () => {
    await assert.rejects(() => bridge({ kind: 'agent_run', ownerUserId: LOCAL, workspaceId: 'ws-a', parentRunId: 'run-a', parentAttemptId: 'attempt-a' })
      .invoke('propose_delegation_policy', { policy: POLICY }), /is for a chat/);
  });
});

describe('spawn_agent under the chat\'s delegation policy', () => {
  const confirmed = (body: DelegationPolicyBodyV1 = POLICY) => {
    const written = writeDelegationPolicy(LOCAL, { scope: 'workspace', workspaceId: 'ws-a' }, body, null, 5);
    assert.ok(written.ok);
    return written.policy;
  };

  test('a taskClass picks the rule\'s profile and access, and the Run keeps what it resolved', async () => {
    confirmed();
    const tools = bridge();
    const result = await tools.invoke('spawn_agent', { taskClass: 'simple_research', task: 'Where is the session registry?' });
    const input = tools.spawned[0];
    const { runtimeId, modelId, reasoning, serviceTier } = input.ephemeralDefinition.runtimeProfile;
    assert.deepEqual([runtimeId, modelId, reasoning, serviceTier], ['codex', 'openai.gpt-6.1-sol', 'xhigh', 'ultrafast']);
    assert.deepEqual(input.ephemeralDefinition.capabilitySnapshot, SNAPSHOT('codex', false));
    assert.equal(input.ephemeralDefinition.permissionPolicy.preset, 'research');
    // Codex reads files through its shell; the Run's read-only sandbox and broker keep it offline.
    assert.deepEqual(input.ephemeralDefinition.permissionPolicy.categories, { shell_exec: 'allow' });
    assert.equal(input.ephemeralDefinition.permissionPolicy.maxDelegationDepth, 0);
    assert.deepEqual(input.environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
    const delegation = {
      version: 1, scope: 'workspace', scopeId: 'ws-a', revision: 1, taskClass: 'simple_research', profileName: 'codex-quick',
      profile: POLICY.profiles['codex-quick'], access: 'read_only',
    };
    assert.deepEqual(input.delegation, delegation);
    assert.deepEqual(result.delegation, delegation);

    await tools.invoke('spawn_agent', { taskClass: 'simple_exec', task: 'Rename the helper' });
    assert.deepEqual(tools.spawned[1].environment, { version: 1, kind: 'git_worktree' });
    assert.equal(tools.spawned[1].ephemeralDefinition.permissionPolicy.preset, 'build');
    assert.match(tools.spawned[1].ephemeralDefinition.instructions, /Change files only here, never in the workspace itself/);
    assert.deepEqual(tools.spawned[1].ephemeralDefinition.capabilitySnapshot, SNAPSHOT('codex', true));
  });

  test('a profile reads only unless the call asks for a worktree', async () => {
    confirmed();
    const tools = bridge();
    await tools.invoke('spawn_agent', { profile: 'codex-quick', task: 'Summarize the README' });
    await tools.invoke('spawn_agent', { profile: 'codex-quick', access: 'git_worktree', task: 'Fix the typo' });
    assert.deepEqual(tools.spawned.map((input) => [input.environment.kind, input.delegation.taskClass]), [['shared_workspace', null], ['git_worktree', null]]);
  });

  test('calls the policy cannot resolve fail with what to do instead', async () => {
    await assert.rejects(() => bridge().invoke('spawn_agent', { taskClass: 'simple_research', task: 'x' }),
      /this chat has no delegation policy\. Fix: Propose one with propose_delegation_policy/);
    confirmed();
    await assert.rejects(() => bridge().invoke('spawn_agent', { taskClass: 'deep_design', task: 'x' }),
      /no rule for taskClass "deep_design"\. Fix: Use one of: simple_research, simple_exec/);
    await assert.rejects(() => bridge().invoke('spawn_agent', { taskClass: 'simple_research', agentId: 'agent-a', task: 'x' }),
      /taskClass and agentId name more than one target/);
    await assert.rejects(() => bridge().invoke('spawn_agent', { taskClass: 'simple_research', environment: { version: 1, kind: 'git_worktree' }, task: 'x' }),
      /environment is set by the delegation policy/);
    await assert.rejects(() => bridge({ kind: 'agent_run', ownerUserId: LOCAL, workspaceId: 'ws-a', parentRunId: 'run-a', parentAttemptId: 'attempt-a' })
      .invoke('spawn_agent', { taskClass: 'simple_research', task: 'x' }), /taskClass and profile resolve through a chat's delegation policy\. Fix: Pass agentId/);
  });

  test('the policy\'s per-chat limit counts the chat\'s active Runs', async () => {
    confirmed({ ...POLICY, limits: { maxConcurrentPerChat: 1 } });
    const busy = bridge(CHAT, [{ parentNodeId: 'n-a', status: AgentRunStatus.Running }, { parentNodeId: 'n-other', status: AgentRunStatus.Running }]);
    await assert.rejects(() => busy.invoke('spawn_agent', { taskClass: 'simple_research', task: 'x' }), /already has 1 active Agent Runs \(limit 1, the delegation policy's\)\. Fix: wait_agent/);
    const idle = bridge(CHAT, [{ parentNodeId: 'n-a', status: AgentRunStatus.Completed }]);
    await idle.invoke('spawn_agent', { taskClass: 'simple_research', task: 'x' });
    assert.equal(idle.spawned.length, 1);
  });

  test('parallel calls in one message share the per-chat limit until their Runs exist', async () => {
    confirmed({ ...POLICY, limits: { maxConcurrentPerChat: 1 } });
    const tools = bridge();
    const results = await Promise.allSettled([
      tools.invoke('spawn_agent', { taskClass: 'simple_research', task: 'x' }),
      tools.invoke('spawn_agent', { taskClass: 'simple_research', task: 'y' }),
    ]);
    assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected']);
    await tools.invoke('spawn_agent', { taskClass: 'simple_research', task: 'z' });
    assert.equal(tools.spawned.length, 2);
  });
});

describe('spawn_agent arguments', () => {
  test('an ephemeral definition needs a name and a runtime; Michi fills the rest for the runtime', async () => {
    const tools = bridge();
    await tools.invoke('spawn_agent', { ephemeralDefinition: { name: 'Scout', runtimeProfile: { runtimeId: 'claude' } }, task: 'Look around' });
    const definition = tools.spawned[0].ephemeralDefinition;
    assert.equal(definition.description, 'Scout');
    assert.deepEqual(definition.capabilitySnapshot, SNAPSHOT('claude', false));
    assert.equal(definition.permissionPolicy.preset, 'research');
    assert.deepEqual(definition.permissionPolicy.categories, { shell_exec: 'allow' });
    // Its shell would make an automatic environment a worktree: it reads in the workspace.
    assert.deepEqual(tools.spawned[0].environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
    assert.equal(definition.contextPolicy.version, 1);
    assert.equal(tools.spawned[0].delegation, null);
  });

  test('a malformed call names the field and the fix instead of failing later', async () => {
    await assert.rejects(() => bridge().invoke('spawn_agent', { ephemeralDefinition: { name: 'Scout' }, task: 'x' }),
      /spawn_agent\.ephemeralDefinition\.runtimeProfile: must be an object\. Fix: Give ephemeralDefinition a name and runtimeProfile\.runtimeId/);
    await assert.rejects(() => bridge().invoke('spawn_agent', { agentId: 'agent-a', task: 'x', environment: { kind: 'git_worktree' } }),
      /spawn_agent\.environment\.version: must be 1\. Fix: Leave environment out/);
  });
});
