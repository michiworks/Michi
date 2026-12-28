import { describe, expect, it } from 'vitest';
import { hydrateSavedState, mapNodeRowScalars, mapMessageRow } from './chatHydration';

describe('turn message snapshot hydration', () => {
  it('restores plan, user metadata, and complete tool-call fields', () => {
    const user = mapMessageRow({
      id: 'u-a1', node_id: 'n1', role: 'user', content: 'hello', seq: 0, created_at: 1,
      metadata: JSON.stringify({
        quotedText: 'quote',
        attachments: [{ name: 'a.txt', absPath: '/tmp/a.txt' }],
        comments: [{ id: 'c1', quotedText: 'old', body: 'new' }],
        skill: { id: 'runtime:claude:user:review', name: 'review', origin: 'runtime', runtimeId: 'claude', args: 'the diff' },
      }),
    });
    const assistant = mapMessageRow({
      id: 'a1', node_id: 'n1', role: 'assistant', content: 'answer', seq: 1, created_at: 2,
      blocks: JSON.stringify([{ id: 'a1-b-0', kind: 'answer', rawText: 'answer', streaming: false }]),
      tool_calls: JSON.stringify([{ id: 't1', title: 'Read', status: 'completed', detail: 'why', inputJson: '{"x":1}', output: 'ok', textOffset: 0 }]),
      metadata: JSON.stringify({ plan: [{ content: 'ship', priority: 'high', status: 'completed' }] }),
    });

    expect(user.quotedText).toBe('quote');
    expect(user.attachments).toEqual([{ name: 'a.txt', absPath: '/tmp/a.txt' }]);
    expect(user.comments?.[0]?.body).toBe('new');
    expect(user.skill).toEqual({ id: 'runtime:claude:user:review', name: 'review', origin: 'runtime', runtimeId: 'claude', args: 'the diff' });
    expect(assistant.plan).toEqual([{ content: 'ship', priority: 'high', status: 'completed' }]);
    expect(assistant.toolCalls[0]).toMatchObject({
      detail: 'why', inputJson: '{"x":1}', output: 'ok', textOffset: 0,
    });
  });
});

describe('subagent roster hydration', () => {
  it('drops the nameless entries an older Claude runtime made from a long Bash, and keeps agents', () => {
    const base = { sessionName: 'subagent', agentName: 'subagent', initialQuery: '', status: 'terminated', outcome: 'completed', group: '', dependsOn: [], source: 'claude' };
    const assistant = mapMessageRow({
      id: 'a1', node_id: 'n1', role: 'assistant', content: 'done', seq: 1, created_at: 2,
      tool_calls: JSON.stringify([
        { id: 'toolu_bash', title: 'Bash', status: 'completed', textOffset: 0 },
        { id: 'toolu_agent', title: 'Agent', status: 'completed', textOffset: 0 },
        { id: 'toolu_send', title: 'SendMessage', status: 'completed', textOffset: 0 },
      ]),
      metadata: JSON.stringify({ subagents: [
        { ...base, sessionId: 'toolu_bash', parentToolCallId: 'toolu_bash', result: 'Run npm run check' },
        { ...base, sessionId: 'toolu_agent', parentToolCallId: 'toolu_agent', agentName: 'general-purpose', description: 'Review the diff' },
        { ...base, sessionId: 'toolu_send', parentToolCallId: 'toolu_send' },
        { ...base, sessionId: 'toolu_gone', parentToolCallId: 'toolu_gone' },
      ] }),
    });
    expect(assistant.subagents?.map((entry) => entry.sessionId)).toEqual(['toolu_agent', 'toolu_send', 'toolu_gone']);
  });
});

describe('hydrated errors retain unknown execution semantics', () => {
  it('does not infer the failed turn from a backend row replay watermark', () => {
    const node = mapNodeRowScalars({ id: 'n1', status: 'error', last_applied_turn_id: 'older-success' });
    expect(node).toMatchObject({ status: 'error', errorKind: 'turn_outcome_unknown', lastAppliedTurnId: 'older-success' });
    expect(node.errorTurnId).toBeUndefined();
  });

  it('classifies a restart interruption from the backend-written turn receipt', () => {
    const node = mapNodeRowScalars({
      id: 'n1', status: 'error', last_applied_turn_id: 'older-success',
      last_turn_id: 'cut-short', last_turn_status: 'error', last_turn_error: 'backend_restarted', last_turn_completed_at: 600,
    });
    expect(node).toMatchObject({
      status: 'error', errorKind: 'backend_restarted', errorTurnId: 'cut-short', errorCompletedAt: 600,
      error: 'Michi restarted while this task was running. Review the partial output above, then resume.',
      lastAppliedTurnId: 'older-success',
    });
  });

  it('keeps an ordinary finalized failure as a plain error with its own message', () => {
    const node = mapNodeRowScalars({
      id: 'n1', status: 'error', last_turn_id: 'failed', last_turn_status: 'error', last_turn_error: 'unexpected status 403 Forbidden', last_turn_completed_at: 7,
    });
    expect(node).toMatchObject({ status: 'error', errorTurnId: 'failed', error: 'unexpected status 403 Forbidden', errorCompletedAt: 7 });
    expect(node.errorKind).toBeUndefined();
  });

  it('reads back the continuation a failed turn waits for, so a reload, another window or the phone shows the same line', () => {
    const receipt = { id: 'n1', status: 'error', last_turn_id: 'limited', last_turn_status: 'error', last_turn_error: 'You’ve hit your limit', last_turn_completed_at: 7 };
    expect(mapNodeRowScalars({ ...receipt, last_turn_plan: JSON.stringify({ reason: 'limited', at: 900, n: 1, of: 1, resetsAt: 800 }) }).errorPlan)
      .toEqual({ reason: 'limited', at: 900, n: 1, of: 1, resetsAt: 800 });
    expect(mapNodeRowScalars({ ...receipt, last_turn_plan: JSON.stringify({ reason: 'auth', at: 7, n: 1, of: 3 }) }).errorPlan)
      .toEqual({ reason: 'auth', at: 7, n: 1, of: 3 });
    // None waits: known, not to be asked again.
    expect(mapNodeRowScalars({ ...receipt, last_turn_plan: null }).errorPlan).toBeNull();
    expect(mapNodeRowScalars({ ...receipt, last_turn_plan: '{"reason":"elsewhere"}' }).errorPlan).toBeNull();
  });

  it('stays unknown when the receipt does not prove a failure', () => {
    for (const receipt of [
      { last_turn_id: 'done', last_turn_status: 'completed', last_turn_error: null },
      { last_turn_id: 'live', last_turn_status: 'active', last_turn_error: null },
      { last_turn_id: 'blank', last_turn_status: 'error', last_turn_error: '' },
      { last_turn_status: 'error', last_turn_error: 'backend_restarted' },
    ]) {
      const node = mapNodeRowScalars({ id: 'n1', status: 'error', ...receipt });
      expect(node.errorKind).toBe('turn_outcome_unknown');
      expect(node.errorTurnId).toBeUndefined();
    }
    expect(mapNodeRowScalars({ id: 'n1', status: 'idle', last_turn_id: 'x', last_turn_status: 'error', last_turn_error: 'backend_restarted' }).errorKind).toBeUndefined();
  });

  it('treats legacy errors as unknown and does not trust their old error kind or watermark', () => {
    const { nodes } = hydrateSavedState({ version: 6, projects: [], nodes: { n1: {
      nodeId: 'n1', projectId: 'p1', status: 'error', errorKind: 'generic', lastAppliedTurnId: 'older-success',
      messages: [{ id: 'answer', role: 'assistant', text: 'Already produced', toolCalls: [] }],
    } } });
    expect(nodes.n1).toMatchObject({ status: 'error', errorKind: 'turn_outcome_unknown', lastAppliedTurnId: 'older-success' });
    expect(nodes.n1.errorTurnId).toBeUndefined();
    expect(nodes.n1.messages[0].id).toBe('answer');
  });
});

it('round-trips snapshot provenance in saved messages and composer drafts', () => {
  const source = { type: 'artifact', filePath: 'a.md', snapshot: { hashKind: 'sha256-text-utf8', contentHash: 'abc', backendConnectionId: 'local', projectId: 'p', resolvedFilePath: '/a.md' } };
  const comment = { id: 'c', body: 'edit', quotedText: 'old', createdAt: 1, source };
  const message = mapMessageRow({ id: 'u', node_id: 'n', role: 'user', content: 'edit', seq: 0, created_at: 1, metadata: JSON.stringify({ comments: [comment], quotedText: 'old', quoteSource: source }) });
  expect(message.comments?.[0].source).toEqual(source);
  expect(message.quoteSource).toEqual(source);
  const node = mapNodeRowScalars({ id: 'n', status: 'idle', composer_draft: { value: 'edit', mentions: [], quotedText: 'old', quoteSource: source } });
  expect(node.composerDraft?.quoteSource).toEqual(source);
});

describe('a stored answer to a reply\'s block', () => {
  it('keeps which block it answered, and drops a malformed mark', () => {
    const row = (metadata: unknown) => mapMessageRow({ id: 'u', node_id: 'n', role: 'user', content: 'Plan it', seq: 0, created_at: 1, metadata: JSON.stringify(metadata) });
    expect(row({ blockAnswer: { messageId: 'a-1', blockId: 'cb-form', title: 'Trip' } }).blockAnswer)
      .toEqual({ messageId: 'a-1', blockId: 'cb-form', title: 'Trip' });
    expect(row({ blockAnswer: { messageId: 'a-1' } }).blockAnswer).toBeUndefined();
    expect(row({ blockAnswer: 'cb-form' }).blockAnswer).toBeUndefined();
    const assistant = mapMessageRow({ id: 'a', node_id: 'n', role: 'assistant', content: 'x', seq: 1, created_at: 1, metadata: JSON.stringify({ blockAnswer: { messageId: 'a-1', blockId: 'b', title: '' } }) });
    expect(assistant.blockAnswer).toBeUndefined();
  });
});

describe('a stored Agent Run wake', () => {
  it('keeps its prompt as the text and the wake as Michi\'s mark, and drops a malformed one', () => {
    const row = (metadata: unknown, role = 'user') => mapMessageRow({ id: 'u', node_id: 'n', role, content: 'Background Agent work reached its Watch condition.', seq: 0, created_at: 1, metadata: JSON.stringify(metadata) });
    const wake = row({ agentRunWake: { kind: 'end', runIds: ['run-1', 'run-2'] } });
    expect(wake.agentRunWake).toEqual({ kind: 'end', runIds: ['run-1', 'run-2'] });
    expect(wake.text).toBe('Background Agent work reached its Watch condition.');
    expect(row({ agentRunWake: { kind: 'question', runIds: ['run-1'] } }).agentRunWake).toEqual({ kind: 'question', runIds: ['run-1'] });
    expect(row({ agentRunWake: { kind: 'later', runIds: [] } }).agentRunWake).toBeUndefined();
    expect(row({ agentRunWake: { kind: 'end' } }).agentRunWake).toBeUndefined();
    expect(row({ agentRunWake: { kind: 'end', runIds: [] } }, 'assistant').agentRunWake).toBeUndefined();
  });
});

describe('a stored CR follow wake', () => {
  it('keeps the CR and the kinds of change it tells, and drops a malformed one', () => {
    const row = (metadata: unknown, role = 'user') => mapMessageRow({ id: 'u', node_id: 'n', role, content: 'CR-123456 changed.', seq: 0, created_at: 1, metadata: JSON.stringify(metadata) });
    expect(row({ crWake: { cr: 'CR-123456', events: ['approved', 'comment', 'later'] } }).crWake).toEqual({ cr: 'CR-123456', events: ['comment', 'approved'] });
    expect(row({ crWake: { cr: 'cr-1' } }).crWake).toBeUndefined();
    expect(row({ crWake: { cr: 'CR-123456', events: [] } }, 'assistant').crWake).toBeUndefined();
  });
});

describe('where a conversation Michi opened came from', () => {
  it('keeps a Today item or a spawning chat on its first message, and drops a malformed one', () => {
    const row = (metadata: unknown, role = 'user') => mapMessageRow({ id: 'u-self-n-t', node_id: 'n', role, content: 'Review CR-1.', seq: 0, created_at: 1, metadata: JSON.stringify(metadata) });
    expect(row({ startedFrom: { kind: 'today', itemId: 'cmi-1', auto: true } }).startedFrom).toEqual({ kind: 'today', itemId: 'cmi-1', auto: true });
    expect(row({ startedFrom: { kind: 'thread', fromNodeId: 'n-parent', fromTitle: 'Demo video plan' } }).startedFrom)
      .toEqual({ kind: 'thread', fromNodeId: 'n-parent', fromTitle: 'Demo video plan' });
    expect(row({ startedFrom: { kind: 'thread', fromNodeId: 'n-parent', fromTitle: 'Demo video plan', agentRun: true } }).startedFrom)
      .toEqual({ kind: 'thread', fromNodeId: 'n-parent', fromTitle: 'Demo video plan', agentRun: true });
    expect(row({ startedFrom: { kind: 'today', itemId: 'cmi-1' } }).startedFrom).toBeUndefined();
    expect(row({ startedFrom: { kind: 'thread', fromTitle: 'no id' } }).startedFrom).toBeUndefined();
    expect(row({ startedFrom: { kind: 'today', itemId: 'cmi-1', auto: true } }, 'assistant').startedFrom).toBeUndefined();
  });
});
