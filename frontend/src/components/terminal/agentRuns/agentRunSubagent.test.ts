import { describe, expect, it } from 'vitest';
import { AgentRunCompletionMode, AgentRunEventType, AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type AgentRunEventV1 } from 'michi-shared';
import { backendEntityId, mapBackendPayload } from '../../../config/backendIdentity';
import { agentResourceKey, type LocatedAgentResource } from '../../../state/agentIdentity';
import {
  agentRunConversationId, agentRunIdentityOfSession, agentRunRosterByMessage, agentRunSessionId, agentRunTimeline,
  linkRunsToSpawnCalls, projectAgentRunSubagent, selectConversationAgentRuns,
} from './agentRunSubagent';

function located(id: string, overrides: Partial<AgentRunDtoV1> = {}, backendConnectionId = 'local'): LocatedAgentResource<AgentRunDtoV1> {
  return { backendConnectionId, value: {
    id, title: undefined, workspaceId: 'ws', definitionId: null, parentNodeId: 'node-1', parentRunId: null, invocationMode: AgentRunInvocationMode.Delegated,
    parentMessageId: 'm-1', parentToolCallId: `call-${id}`, createdAt: 10, startedAt: 10, completedAt: null,
    effectiveDefinition: { name: 'exec', runtimeProfile: { runtimeId: 'codex', modelId: 'gpt-6.2-astra' } },
    executionEnvironment: { kind: 'git_worktree' }, status: AgentRunStatus.Running, waitingReason: null,
    task: 'Move Steer left of Stop\nThen update the tests.', resultBundle: null, latestEventSeq: 0,
    ...overrides,
  } as AgentRunDtoV1 };
}

function tool(seq: number, type: AgentRunEventType, payload: Record<string, unknown>): AgentRunEventV1 {
  return { version: 1, runId: 'run-1', seq, attemptId: 'a', type, createdAt: 100 + seq, payload: { version: 1, ...payload } as AgentRunEventV1['payload'] };
}

describe('Agent Runs as subagents', () => {
  it('names a Run in a session id it can be found back by, on any backend', () => {
    const identity = { backendConnectionId: 'remote:a b', id: 'run-1' };
    expect(agentRunIdentityOfSession(agentRunSessionId(identity))).toEqual(identity);
    expect(agentRunIdentityOfSession('claude-session-1')).toBeNull();
  });

  it('says what the Run does now, its steps in the chat\'s words, and its task as the prompt', () => {
    const events = [
      tool(1, AgentRunEventType.ToolCall, { toolCallId: 't1', title: 'Read a.ts', status: 'in_progress', kindType: 'read', inputJson: '{"file_path":"src/a.ts"}' }),
      tool(2, AgentRunEventType.ToolCallUpdate, { toolCallId: 't1', status: 'completed' }),
      tool(3, AgentRunEventType.ToolCall, { toolCallId: 't2', title: "/bin/zsh -lc 'npm test'", status: 'in_progress', kindType: 'execute', inputJson: '{"command":"npm test"}' }),
      tool(4, AgentRunEventType.Usage, { totalTokens: 1200 }),
    ];
    const entry = projectAgentRunSubagent(located('run-1', { title: 'Steer button redesign' }), events);
    expect(entry).toMatchObject({
      sessionId: 'agent-run:local:run-1', sessionName: 'Steer button redesign', agentName: 'Exec', status: 'working',
      parentToolCallId: 'call-run-1', prompt: 'Move Steer left of Stop\nThen update the tests.', model: 'gpt-6.2-astra', source: 'codex',
      usage: { toolUses: 2, totalTokens: 1200 },
    });
    expect(entry.activity?.map((step) => [step.status, step.endedAt !== undefined])).toEqual([['completed', true], ['in_progress', false]]);
    expect(entry.currentTool).toBeTruthy();
    expect(entry.currentTool).not.toContain('/bin/zsh');
  });

  it('leaves a chat\'s metadata lines out of what the Run wrote, however they were streamed', () => {
    const say = (seq: number, text: string) => tool(seq, AgentRunEventType.Assistant, { text });
    const events = [say(1, 'All read.\n\n[FOL'), say(2, 'LOW-UP 1/3: Why?]\n[FOLLOW-UP 2/3: How?]\n[FOLLOW-UP 3/3: When?]\n[BRANCH-OVER'), say(3, 'VIEW: Read it all.]')];
    expect(agentRunTimeline(events).map((item) => item.kind === 'text' && item.text.trim())).toEqual(['All read.']);
  });

  it('is named by its agent when it has no title, and ends in the subagent words for done, failed and stopped', () => {
    const handoff = { conclusion: 'Moved it; tests pass.', artifactsOrChanges: '3 files', unresolvedIssues: '' };
    const done = projectAgentRunSubagent(located('run-1', { status: AgentRunStatus.Completed, completedAt: 20, resultBundle: { handoff } as AgentRunDtoV1['resultBundle'] }));
    expect(done).toMatchObject({ sessionName: 'Exec', initialQuery: 'Move Steer left of Stop', status: 'terminated', outcome: 'completed', result: 'Moved it; tests pass.\n\n3 files', endedAt: 20 });
    expect(done.currentTool).toBeUndefined();
    const failed = projectAgentRunSubagent(located('run-1', { status: AgentRunStatus.Failed, completedAt: 20, resultBundle: { handoff: { ...handoff, unresolvedIssues: 'typecheck fails' } } as AgentRunDtoV1['resultBundle'] }));
    expect(failed).toMatchObject({ outcome: 'failed', error: 'typecheck fails' });
    expect(failed.result).toBeUndefined();
    expect(projectAgentRunSubagent(located('run-1', { status: AgentRunStatus.Cancelled, completedAt: 20 }))).toMatchObject({ outcome: 'cancelled' });
    const waiting = projectAgentRunSubagent(located('run-1', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission }));
    expect(waiting.status).toBe('working');
    expect(waiting.statusMessage).toBeUndefined();
  });

  it('is a background subagent when its parent did not wait for it, and only then', () => {
    for (const mode of [AgentRunCompletionMode.Wake, AgentRunCompletionMode.Notify, AgentRunCompletionMode.Detach]) {
      expect(projectAgentRunSubagent(located('run-1', { completionMode: mode })).background).toBe(true);
    }
    expect(projectAgentRunSubagent(located('run-1', { completionMode: AgentRunCompletionMode.Wait })).background).toBeUndefined();
    // Ended, it still says it outlived its turn, with the outcome that ended it.
    expect(projectAgentRunSubagent(located('run-1', { completionMode: AgentRunCompletionMode.Wake, status: AgentRunStatus.Completed, completedAt: 20 })))
      .toMatchObject({ background: true, status: 'terminated', outcome: 'completed' });
  });

  it('keeps the cleared marker in the conversation roster and skips missing history', () => {
    const run = located('run-1', { status: AgentRunStatus.Completed, completedAt: 20, eventsClearedAt: 123 });
    const [entry] = selectConversationAgentRuns({ run }, {}, 'node-1', 'local');
    expect(entry.subagent.eventsClearedAt).toBe(123);
    expect(entry.needsHistory).toBe(false);
  });

  it('says why a failed Run stopped, from its last Attempt, before the fallback words', () => {
    const stopReason = { code: 'runtime_auth', message: 'unexpected status 403 Forbidden' };
    expect(projectAgentRunSubagent(located('run-1', { status: AgentRunStatus.Failed, completedAt: 20, stopReason })).error).toBe('unexpected status 403 Forbidden');
    expect(projectAgentRunSubagent(located('run-1', { status: AgentRunStatus.Failed, completedAt: 20 })).error).toBe('The Run failed.');
  });

  it('lists a conversation\'s own Runs, oldest first, once per change, and leaves a Run\'s own children to it', () => {
    const own = located('run-1', { createdAt: 20 });
    const older = located('run-0', { createdAt: 5 });
    const child = located('run-2', { parentNodeId: null, parentRunId: 'run-1' });
    const elsewhere = located('run-3', { parentNodeId: 'node-2' });
    const step = located('run-4', { workflowRunId: 'wfr-1', parentToolCallId: null });
    const runs = Object.fromEntries([own, older, child, elsewhere, step].map((run) => [agentResourceKey({ backendConnectionId: 'local', id: run.value.id }), run]));
    const first = selectConversationAgentRuns(runs, {}, 'node-1', 'local');
    expect(first.map((entry) => entry.run.value.id)).toEqual(['run-0', 'run-4', 'run-1']);
    expect(first.find((entry) => entry.run.value.id === 'run-4')?.workflowStep).toBe(true);
    // The same Runs and events: the same entries, so rosters keep their identity.
    expect(selectConversationAgentRuns(runs, {}, 'node-1', 'local')[0]).toBe(first[0]);
    // A workflow's step stays out of the transcript's rosters (its workflow's card shows it).
    expect(agentRunRosterByMessage(first).get('m-1')?.map((entry) => entry.sessionId)).toEqual(['agent-run:local:run-0', 'agent-run:local:run-1']);
    expect(agentRunRosterByMessage(first).get('m-1')?.map((entry) => entry.parentToolCallId)).toEqual(['call-run-0', 'call-run-1']);
  });

  it.each(['renderer', 'server'] as const)('links remote Runs with %s IDs only to their spawning message on the owning backend', (idFormat) => {
    const runs = Object.fromEntries(['remote-a', 'remote-b'].map((backendConnectionId) => {
      const run = located('same-run', {}, backendConnectionId);
      const key = agentResourceKey({ backendConnectionId, id: run.value.id });
      return [key, { ...run, value: mapBackendPayload(run.value, backendConnectionId, idFormat) }];
    }));
    const nodeId = backendEntityId('remote-a', 'node-1');
    const entries = selectConversationAgentRuns(runs, {}, nodeId, 'remote-a');
    const roster = agentRunRosterByMessage(entries).get('m-1');
    expect(roster?.map((entry) => entry.sessionId)).toEqual(['agent-run:remote-a:same-run']);
    expect(roster?.map((entry) => entry.parentToolCallId)).toEqual(['call-same-run']);
  });

  it('finds the conversation of a Run another Run started, up the chain', () => {
    const root = located('run-1');
    const child = located('run-2', { parentNodeId: null, parentRunId: 'run-1' });
    const runs = Object.fromEntries([root, child].map((run) => [agentResourceKey({ backendConnectionId: 'local', id: run.value.id }), run]));
    expect(agentRunConversationId({ backendConnectionId: 'local', id: 'run-2' }, runs)).toBe('node-1');
    expect(agentRunConversationId({ backendConnectionId: 'local', id: 'missing' }, runs)).toBeNull();
  });

  it('links a Run to the spawn_agent call its result names, from the head a retention cut keeps', () => {
    const unlinked = projectAgentRunSubagent(located('run-7', { parentToolCallId: null }));
    const linked = projectAgentRunSubagent(located('run-8'));
    const head = '{"content":[{"type":"text","text":"{\\"version\\":1,\\"run\\":{\\"id\\":\\"run-7\\",\\"task\\":\\"Check';
    const calls = [
      { id: 'check', title: 'check_agent', status: 'completed', output: '{"version":1,"run":{"id":"run-7"}}' },
      { id: 'spawn-7', title: 'mcp____michi_internal____spawn_agent', status: 'completed', output: `${head}\n[… 4 KB cleared …]\n"}]}` },
    ];
    const [first, second] = linkRunsToSpawnCalls([unlinked, linked], calls);
    expect(first.parentToolCallId).toBe('spawn-7');
    expect(second).toBe(linked);
    // Nothing to link: the same list back.
    const none = [linked];
    expect(linkRunsToSpawnCalls(none, calls)).toBe(none);
  });
});
