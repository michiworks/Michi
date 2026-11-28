import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { DelegationPolicyV1 } from 'michi-shared';
import { DELEGATION_POLICY_REMOVED, DelegationInjector } from '../src/agents/delegationInjection';
import { ChatHub } from '../src/agents/chatHub';
import type { AgentSession, AgentTurnInput } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { runOwner } from './helpers/owners';

const POLICY: DelegationPolicyV1 = {
  version: 1, scope: 'workspace', scopeId: 'ws-1', revision: 1, updatedAt: 1, nativeSubagents: 'redirect',
  profiles: { 'codex-quick': { runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol', reasoning: 'xhigh', serviceTier: 'ultrafast' } },
  rules: [
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read', when: 'one question, no design choices' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'write' },
    { taskClass: 'edit_docs', profile: 'codex-quick', access: 'scoped_write', writable: ['docs', 'mocks'], worktreeBase: 'head' },
  ],
  limits: { maxConcurrentPerChat: 3 },
};

interface RecordingSession extends AgentSession {
  inputs: Array<AgentTurnInput | undefined>;
  next: NormalizedEvent[] | null;
}

function recordingSession(id: string, owner: AgentSession['owner'] = { mode: 'interactive', key: id }): RecordingSession {
  const session: RecordingSession = {
    id, owner, runtimeId: 'fake', inputs: [], next: null,
    getHistory: () => [], getPendingAssistant: () => undefined, cancel: () => {},
    compact: async () => ({ started: true, completed: true }),
    send: (_text, input) => {
      session.inputs.push(input);
      const events = session.next ?? [{ kind: 'turn_end', stopReason: 'end_turn' }];
      session.next = null;
      let index = 0;
      return {
        [Symbol.asyncIterator]() { return this; },
        async next() { return index < events.length ? { done: false, value: events[index++]! } : { done: true, value: undefined }; },
      } as AsyncIterableIterator<NormalizedEvent>;
    },
  };
  return session;
}

function delegationHub(state: { policy: DelegationPolicyV1 | null; enabled: boolean }, instructions: string | null = null): ChatHub {
  return new ChatHub({
    retentionMs: 50, workspaceIdForNode: () => 'ws-1', lookupDurableTurn: () => null, pageManifestBuilder: () => '',
    persistence: { begin: () => {}, checkpoint: () => {}, finalize: () => {} },
    memoryInjector: null,
    instructionsInjector: instructions === null ? null : { prepare: () => ({ text: instructions, delivered: () => {} }), forget: () => {} },
    delegationInjector: new DelegationInjector({ isEnabled: () => state.enabled, policyFor: () => state.policy, workspaceIsGit: () => false }),
  });
}

async function turn(hub: ChatHub, session: RecordingSession, next?: NormalizedEvent[]): Promise<string | undefined> {
  if (next) session.next = next;
  const started = await hub.startTurn({ chatId: session.id, nodeId: session.id, text: 'hello', session, ownerUserId: null });
  await started.done;
  return session.inputs.at(-1)?.instructionsContext;
}

describe('the delegation policy in a chat\'s turns', () => {
  test('states each rule as the spawn_agent call to make, once, and again only when the policy changes or may be lost', async () => {
    const state = { policy: POLICY as DelegationPolicyV1 | null, enabled: true };
    const hub = delegationHub(state);
    const session = recordingSession('chat');
    assert.equal(await turn(hub, session), [
      'Delegation policy (the workspace setting the user confirmed; it replaces any given earlier in this conversation):',
      '- simple_research: spawn_agent {"taskClass":"simple_research","title":"…","task":"…"} runs codex · openai.gpt-6.1-sol · xhigh · ultrafast, reading the workspace only. When: one question, no design choices',
      '- simple_exec: spawn_agent {"taskClass":"simple_exec","title":"…","task":"…"} runs codex · openai.gpt-6.1-sol · xhigh · ultrafast, up to write: in a git worktree whose changes you review and integrate. For less, pass "access": "read" (reads in the workspace folder) or "scoped_write" with "writable": ["folder/"].',
      '- edit_docs: spawn_agent {"taskClass":"edit_docs","title":"…","task":"…"} runs codex · openai.gpt-6.1-sol · xhigh · ultrafast, up to scoped_write: writes only in docs, mocks, in a git worktree whose changes you review and integrate (in place when the workspace has no Git), starting from the last commit without uncommitted changes. For less, pass "access": "read" (reads in the workspace folder).',
      'This workspace is not a Git repository: Runs that write here work in place in the workspace folder, one at a time per folder, with no worktree to review.',
      'Runs are for work of these classes that is long, splits into parallel parts, or would crowd this conversation. Do quick work yourself, and work that needs this session’s own access (credentials, tickets, the user’s approvals). When you hand work off, use these Runs; never use your own subagent tool for it. Runs can use read-only tools, including external MCP tools and aws reads with the user’s ReadOnly profiles. A Run may ask you to approve local changes. Allow only changes you could make yourself without asking. Outbound or destructive changes go to the user. Don’t explain in your reply why you did or didn’t use a Run. Give each task everything the Run needs: it does not see this conversation. Name files by their path in the workspace, not an absolute one.'
        + ' A Run shows as a subagent line in this chat, named by its title. When the user wants the work in a pane of its own to talk to, use spawn_agent with surface "thread" and the same taskClass instead.',
      'At most 3 of this chat\'s Runs at once.',
    ].join('\n'));
    assert.equal(await turn(hub, session), undefined);
    assert.equal(await turn(hub, session, [{ kind: 'compaction_end' }, { kind: 'turn_end', stopReason: 'end_turn' }]), undefined);
    assert.match((await turn(hub, session))!, /^Delegation policy/, 'after a compaction');
    state.policy = { ...POLICY, nativeSubagents: 'prompt', limits: undefined, revision: 2 };
    assert.match((await turn(hub, session))!, /use these Runs, not your own subagent tool\./);
    state.policy = null;
    assert.equal(await turn(hub, session), DELEGATION_POLICY_REMOVED);
    assert.equal(await turn(hub, session), undefined);
  });

  test('is absent without a policy, while Agent Runs are off, and for an Agent Run', async () => {
    const none = delegationHub({ policy: null, enabled: true });
    assert.equal(await turn(none, recordingSession('chat')), undefined);
    const off = delegationHub({ policy: POLICY, enabled: false });
    assert.equal(await turn(off, recordingSession('chat')), undefined);
    const hub = delegationHub({ policy: POLICY, enabled: true });
    assert.equal(await turn(hub, recordingSession('run', runOwner('run-1', 'attempt-1'))), undefined);
  });

  test('follows the workspace instructions in the same block, and a failed turn sends it again', async () => {
    const hub = delegationHub({ policy: POLICY, enabled: true }, 'Workspace instructions as they are now: Reply in French.');
    const session = recordingSession('chat');
    assert.match((await turn(hub, session, [{ kind: 'turn_end', stopReason: 'error' }]))!, /^Workspace instructions as they are now: Reply in French\.\n\nDelegation policy/);
    assert.match((await turn(hub, session))!, /\n\nDelegation policy/);
    assert.equal(await turn(hub, session), 'Workspace instructions as they are now: Reply in French.');
  });
});

describe('whether a spawn_agent call follows the chat\'s policy', () => {
  test('a taskClass with a rule, or a profile with the access a rule gives it, follows it; any other spawn does not', () => {
    const asked: Array<[string, string]> = [];
    const state = { policy: POLICY as DelegationPolicyV1 | null, enabled: true };
    const injector = new DelegationInjector({
      isEnabled: () => state.enabled,
      policyFor: (owner, nodeId) => { asked.push([owner, nodeId]); return state.policy; },
    });
    const follows = (input: unknown) => injector.coversSpawn(null, 'n-chat', input);
    for (const input of [
      { taskClass: 'simple_research', task: 't' },
      { taskClass: 'simple_research', title: 'Check watch membership', task: 't' },
      { taskClass: ' simple_exec ', task: 't', completionMode: 'wake', permissionRestriction: { version: 1 } },
      { profile: 'codex-quick', task: 't' },
      { profile: 'codex-quick', access: 'write', task: 't' },
      { taskClass: 'simple_exec', access: 'read' },
      { taskClass: 'simple_exec', access: 'scoped_write', writable: ['other'] },
      { taskClass: 'edit_docs' },
      { taskClass: 'edit_docs', access: 'read' },
      { taskClass: 'edit_docs', writable: ['./docs/guides/'] },
      { profile: 'codex-quick', access: 'scoped_write', writable: ['mocks/foo'] },
      // The routing argument a shared MCP catalog adds to every Michi tool.
      { taskClass: 'simple_research', task: 't', session_id: 'sess-1' },
    ]) assert.equal(follows(input), true, JSON.stringify(input));
    assert.deepEqual(asked[0], ['local-user', 'n-chat'], 'the stored policy of the chat\'s owner');
    for (const input of [
      undefined, null, 'simple_research', [{ taskClass: 'simple_research' }],
      { taskClass: 'deep_design', task: 't' },
      { taskClass: 'simple_research', access: 'write', task: 't' },
      { taskClass: 'simple_research', environment: { version: 1, kind: 'shared_workspace', access: 'read_write' }, task: 't' },
      { taskClass: 'simple_research', agentId: 'agent-1', task: 't' },
      { taskClass: 'edit_docs', writable: ['docs-other'] },
      { taskClass: 'edit_docs', access: 'write' },
      { taskClass: 'simple_exec', writable: ['docs'] },
      { taskClass: 'simple_exec', access: 'scoped_write' },
      { profile: 'codex-quick', access: 'scoped_write' },
      { profile: 'other', task: 't' },
      { profile: 'codex-quick', access: 'read_write', task: 't' },
      { agentId: 'agent-1', task: 't' },
      { ephemeralDefinition: { name: 'x', runtimeProfile: { runtimeId: 'claude' } }, task: 't' },
      { task: 't' },
      // A key spawn_agent does not take: a relay's wrapper around the arguments that run, or anything else.
      { tool: 'spawn_agent', taskClass: 'simple_research', arguments: { ephemeralDefinition: { name: 'x', runtimeProfile: { runtimeId: 'claude' } }, task: 't' } },
      { tool: 'spawn_agent', arguments: { taskClass: 'simple_research', task: 't' } },
      { taskClass: 'simple_research', title: 'Check watch membership', task: 't', runtimeId: 'claude' },
    ]) assert.equal(follows(input), false, JSON.stringify(input));
    state.policy = { ...POLICY, rules: [POLICY.rules[2]!] };
    assert.equal(follows({ profile: 'codex-quick', access: 'scoped_write', writable: ['docs-old'] }), false);
    const readOnly = { ...POLICY, rules: [POLICY.rules[0]!] };
    state.policy = readOnly;
    assert.equal(follows({ profile: 'codex-quick', access: 'write', task: 't' }), false, 'no rule writes with that profile');
    state.policy = null;
    assert.equal(follows({ taskClass: 'simple_research', task: 't' }), false, 'no policy');
    state.policy = POLICY;
    state.enabled = false;
    assert.equal(follows({ taskClass: 'simple_research', task: 't' }), false, 'Agent Runs off');
    const failing = new DelegationInjector({ isEnabled: () => true, policyFor: () => { throw new Error('db closed'); } });
    assert.equal(failing.coversSpawn(null, 'n-chat', { taskClass: 'simple_research', task: 't' }), false, 'a policy that cannot be read');
  });

  test('surface headless follows it as a call without surface does; surface thread never does', () => {
    const injector = new DelegationInjector({ isEnabled: () => true, policyFor: () => POLICY });
    const follows = (input: unknown) => injector.coversSpawn(null, 'n-chat', input);
    for (const input of [
      { surface: 'headless', taskClass: 'simple_research', title: 'Check', task: 't' },
      { surface: 'headless', profile: 'codex-quick', access: 'write', task: 't', session_id: 'sess-1' },
    ]) assert.equal(follows(input), true, JSON.stringify(input));
    for (const input of [
      { surface: 'pane', taskClass: 'simple_research', task: 't' },
      { surface: 'headless', taskClass: 'simple_research', task: 't', topics: [] },
      { taskClass: 'simple_research', task: 't', topics: [{ title: 'A', prompt: 'a', taskClass: 'simple_research' }] },
      // A thread spawn opens spawn_branches' branch chats: it asks wherever spawn_branches asks, even when a rule names it.
      { surface: 'thread', taskClass: 'simple_research', title: 'Check', task: 't' },
      { surface: 'thread', profile: 'codex-quick', title: 'Check', task: 't', session_id: 'sess-1' },
      { surface: 'thread', topics: [{ title: 'A', prompt: 'a', taskClass: ' simple_exec ' }, { title: 'B', prompt: 'b', profile: 'codex-quick' }] },
      { surface: 'thread', title: 'Check', task: 't' },
      { surface: 'thread', topics: [{ title: 'A', prompt: 'a', taskClass: 'simple_research' }, { title: 'B', prompt: 'b' }] },
      { surface: 'thread', topics: [{ title: 'A', prompt: 'a', taskClass: 'deep_design' }] },
      { surface: 'thread', topics: [{ title: 'A', prompt: 'a', profile: 'other' }] },
      { surface: 'thread', topics: [{ title: 'A', prompt: 'a', taskClass: 'simple_research', profile: 'codex-quick' }] },
      { surface: 'thread', topics: [{ title: 'A', prompt: 'a', taskClass: 'simple_research', runtimeId: 'claude' }] },
      { surface: 'thread', topics: [] },
      { surface: 'thread', topics: [{ title: 'A', prompt: 'a', taskClass: 'simple_research' }], task: 't' },
      { surface: 'thread', taskClass: 'simple_research', title: 'Check', task: 't', completionMode: 'wake' },
      { surface: 'thread', taskClass: 'simple_research', title: 'Check', task: 't', access: 'write' },
    ]) assert.equal(follows(input), false, JSON.stringify(input));
  });
});
