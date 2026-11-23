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
    { taskClass: 'simple_research', profile: 'codex-quick', access: 'read_only', when: 'one question, no design choices' },
    { taskClass: 'simple_exec', profile: 'codex-quick', access: 'git_worktree' },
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
    delegationInjector: new DelegationInjector({ isEnabled: () => state.enabled, policyFor: () => state.policy }),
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
      '- simple_research: spawn_agent {"taskClass":"simple_research","task":"…"} runs codex · openai.gpt-6.1-sol · xhigh · ultrafast, reading the workspace only. When: one question, no design choices',
      '- simple_exec: spawn_agent {"taskClass":"simple_exec","task":"…"} runs codex · openai.gpt-6.1-sol · xhigh · ultrafast, in a git worktree whose changes the user applies.',
      'Hand work of these classes to such Runs instead of doing it yourself; never use your own subagent tool for it. Give each task everything the Run needs: it does not see this conversation. Name files by their path in the workspace, not an absolute one.',
      'At most 3 of this chat\'s Runs at once.',
    ].join('\n'));
    assert.equal(await turn(hub, session), undefined);
    assert.equal(await turn(hub, session, [{ kind: 'compaction_end' }, { kind: 'turn_end', stopReason: 'end_turn' }]), undefined);
    assert.match((await turn(hub, session))!, /^Delegation policy/, 'after a compaction');
    state.policy = { ...POLICY, nativeSubagents: 'prompt', limits: undefined, revision: 2 };
    assert.match((await turn(hub, session))!, /yourself or with your own subagent tool\./);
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
