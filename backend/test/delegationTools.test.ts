import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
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
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'write' },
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
beforeEach(() => {
  getDb().prepare('UPDATE workspaces SET cwd = ? WHERE id = ?').run(__dirname, 'ws-a');
  getDb().exec('DELETE FROM delegation_policies; DELETE FROM delegation_policy_drafts;');
});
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
      profile: POLICY.profiles['codex-quick'], access: 'read',
    };
    assert.deepEqual(input.delegation, delegation);
    assert.deepEqual(result.delegation, delegation);

    await tools.invoke('spawn_agent', { taskClass: 'simple_exec', task: 'Rename the helper' });
    assert.deepEqual(tools.spawned[1].environment, { version: 1, kind: 'git_worktree' });
    assert.equal(tools.spawned[1].ephemeralDefinition.permissionPolicy.preset, 'build');
    assert.match(tools.spawned[1].ephemeralDefinition.instructions, /Change files only here, never in the workspace itself/);
    assert.deepEqual(tools.spawned[1].ephemeralDefinition.capabilitySnapshot, SNAPSHOT('codex', true));
  });

  function confirmScoped() {
    confirmed({ ...POLICY, rules: [...POLICY.rules, { taskClass: 'edit_docs', profile: 'codex-quick', access: 'scoped_write', writable: ['docs', 'mocks'], worktreeBase: 'head' }] });
  }

  test('a scoped rule supplies folders and base, and records only the access requested', async () => {
    confirmScoped();
    const tools = bridge();
    const args = { taskClass: 'edit_docs', task: 'Edit the docs' };
    await tools.invoke('spawn_agent', args);
    await tools.invoke('spawn_agent', { ...args, writable: ['./docs/guides/', 'docs/guides/examples'], baseRef: 'feat/docs' });
    await tools.invoke('spawn_agent', { ...args, access: 'read' });
    const [full, narrowed, read] = tools.spawned;
    assert.deepEqual(full.environment, { version: 1, kind: 'git_worktree', base: 'head', writable: ['docs', 'mocks'] });
    assert.match(full.ephemeralDefinition.instructions, /git worktree.*Write only in these folders: docs, mocks\. Everything else is read-only\./);
    assert.deepEqual(narrowed.environment, { version: 1, kind: 'git_worktree', base: 'head', baseRef: 'feat/docs', writable: ['docs/guides'] });
    assert.deepEqual(narrowed.delegation.writable, ['docs/guides']);
    assert.equal(narrowed.delegation.access, 'scoped_write');
    assert.equal(narrowed.ephemeralDefinition.permissionPolicy.preset, 'build');
    assert.deepEqual(read.environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
    assert.equal(read.delegation.access, 'read');
    assert.equal(read.delegation.writable, undefined);
  });

  test('read reviews, folder-limited edits and whole-folder edits under a write rule run in a plain workspace', async () => {
    confirmScoped();
    const cwd = path.parse(__dirname).root;
    getDb().prepare('UPDATE workspaces SET cwd = ? WHERE id = ?').run(cwd, 'ws-a');
    const tools = bridge();
    const args = { taskClass: 'simple_exec', task: 'Review a change' };
    await tools.invoke('spawn_agent', { ...args, access: 'read' });
    assert.deepEqual(tools.spawned[0].environment, { version: 1, kind: 'shared_workspace', access: 'read_only' });
    for (const target of [{ taskClass: 'simple_exec' }, { taskClass: 'edit_docs' }, { profile: 'codex-quick' }]) {
      await tools.invoke('spawn_agent', { task: 'Edit', ...target, access: 'scoped_write', writable: ['docs/'] });
      const input = tools.spawned.at(-1);
      assert.deepEqual(input.environment, { version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'] });
      assert.match(input.ephemeralDefinition.instructions, /You work in the workspace:.*Write only in these folders: docs\./);
      assert.deepEqual(input.ephemeralDefinition.capabilitySnapshot, SNAPSHOT('codex', true));
    }
    await tools.invoke('spawn_agent', args);
    const whole = tools.spawned.at(-1);
    assert.deepEqual(whole.environment, { version: 1, kind: 'shared_workspace', access: 'read_write' });
    assert.equal(whole.delegation.access, 'write');
    assert.equal(whole.ephemeralDefinition.permissionPolicy.preset, 'build');
    assert.match(whole.ephemeralDefinition.instructions, /^You work in the workspace: your current directory\. Change only what the task asks for\.$/);
    await assert.rejects(() => tools.invoke('spawn_agent', { ...args, taskClass: 'edit_docs', baseRef: 'main' }), /baseRef requires a Git workspace.*Fix: Leave baseRef out/);
  });

  test('malformed grants and asks above the ceiling get a fix before the Run starts', async () => {
    confirmScoped();
    const tools = bridge();
    const refused: Array<[Record<string, unknown>, RegExp]> = [
      [{ taskClass: 'simple_research', access: 'write' }, /allows at most read.*Fix: Pass access at most read/],
      [{ taskClass: 'simple_research', access: 'scoped_write', writable: ['docs'] }, /allows at most read.*Fix:/],
      [{ taskClass: 'edit_docs', access: 'write' }, /allows at most scoped_write in docs, mocks.*Fix:/],
      [{ taskClass: 'edit_docs', writable: ['docs2'] }, /allows at most scoped_write in docs, mocks.*Fix:/],
      [{ taskClass: 'simple_exec', access: 'scoped_write' }, /Fix: Pass writable: the folders it may write/],
      [{ profile: 'codex-quick', access: 'scoped_write' }, /Fix: Pass writable/],
      [{ taskClass: 'edit_docs', access: 'read', writable: ['docs'] }, /writable requires scoped_write.*Fix:/],
      [{ taskClass: 'simple_exec', writable: ['docs'] }, /writable requires scoped_write.*Fix:/],
      [{ taskClass: 'simple_exec', access: 'bad' }, /unknown delegation access.*Fix:/],
      [{ taskClass: 'edit_docs', writable: ['..'] }, /leaves the workspace.*Fix:/],
    ];
    for (const [target, message] of refused) {
      await assert.rejects(() => tools.invoke('spawn_agent', { ...target, task: 'Edit' }), message);
    }
    assert.equal(tools.spawned.length, 0);
  });

  test('a worktree rule accepts a named base and a read-only rule refuses it', async () => {
    confirmed({ ...POLICY, rules: POLICY.rules.map(rule => rule.access === 'write' ? { ...rule, worktreeBase: 'checkout' } : rule) });
    const tools = bridge();
    const args = { task: 'Review the branch', baseRef: 'feat/review' };
    await tools.invoke('spawn_agent', { ...args, taskClass: 'simple_exec' });
    assert.deepEqual(tools.spawned[0].environment, { version: 1, kind: 'git_worktree', base: 'head', baseRef: args.baseRef });
    await tools.invoke('spawn_agent', { ...args, taskClass: 'simple_exec', baseRef: 'another-branch' });
    assert.notEqual(tools.spawned[0].operationId, tools.spawned[1].operationId);
    await assert.rejects(() => tools.invoke('spawn_agent', { ...args, taskClass: 'simple_research' }), /baseRef requires git_worktree access.*Fix:/);
  });

  test('a profile reads only unless the call asks for a worktree', async () => {
    confirmed();
    const tools = bridge();
    await tools.invoke('spawn_agent', { profile: 'codex-quick', task: 'Summarize the README' });
    await tools.invoke('spawn_agent', { profile: 'codex-quick', access: 'write', task: 'Fix the typo' });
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
  test('accepts an explicit head worktree environment', async () => {
    const tools = bridge();
    const environment = { version: 1, kind: 'git_worktree', base: 'head' };
    await tools.invoke('spawn_agent', { ephemeralDefinition: { name: 'Builder', runtimeProfile: { runtimeId: 'codex' } }, task: 'Edit', environment });
    assert.deepEqual(tools.spawned[0].environment, environment);
  });

  test('an explicit worktree accepts baseRef and incompatible environments give a fix', async () => {
    const tools = bridge();
    const args = { ephemeralDefinition: { name: 'Builder', runtimeProfile: { runtimeId: 'codex' } }, task: 'Edit', baseRef: 'feat/review' };
    const environment = { version: 1, kind: 'git_worktree' };
    await tools.invoke('spawn_agent', { ...args, environment });
    assert.deepEqual(tools.spawned[0].environment, { ...environment, base: 'head', baseRef: args.baseRef });
    await assert.rejects(() => tools.invoke('spawn_agent', { ...args, environment: { ...environment, base: 'checkout' } }), /baseRef.*checkout.*Fix:/);
    for (const env of [undefined, { version: 1, kind: 'auto' }, { version: 1, kind: 'shared_workspace', access: 'read_only' }]) {
      await assert.rejects(() => tools.invoke('spawn_agent', { ...args, environment: env }), /baseRef requires git_worktree access.*Fix:/);
    }
  });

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
