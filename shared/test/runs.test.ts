import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTerminalRunStatus, parseRunSummaryV1, type RunStatus, type RunSummaryV1 } from '../src/runs';

const root: RunSummaryV1 = {
  version: 1, id: 'root', workspaceId: 'workspace', executor: 'script', skin: 'compare',
  parentRunId: null, rootRunId: 'root', nodeId: null,
  caller: { nodeId: 'caller', turnId: null, messageId: null, toolCallId: null },
  title: 'Compare answers', runtime: 'michi', status: 'proposed', waitingReason: null, activeAttemptId: null,
  revision: 0, latestEventSeq: -1, createdAt: 1, startedAt: null, updatedAt: 1, endedAt: null,
};

test('Run summaries require an end time exactly for the four terminal statuses', () => {
  const live: RunStatus[] = ['proposed', 'queued', 'preparing', 'running', 'waiting', 'paused', 'idle', 'recovering'];
  const terminal: RunStatus[] = ['completed', 'failed', 'cancelled', 'interrupted'];
  for (const status of [...live, ...terminal]) {
    const ended = terminal.includes(status);
    assert.equal(isTerminalRunStatus(status), ended);
    const run = { ...root, status, endedAt: ended ? 1 : null };
    assert.deepEqual(parseRunSummaryV1(run), run);
    assert.throws(() => parseRunSummaryV1({ ...run, endedAt: ended ? null : 1 }), /endedAt/);
  }
});

test('Run summaries retain nullable fields, thread/caller anchors and counts', () => {
  const child: RunSummaryV1 = {
    ...root, id: 'step', parentRunId: 'root', executor: 'thread', skin: 'task', nodeId: 'thread', runtime: null,
    title: null, status: 'waiting', waitingReason: 'permission', activeAttemptId: 'attempt', startedAt: 3,
    caller: { nodeId: 'caller', turnId: 'turn', messageId: 'message', toolCallId: 'tool' },
    childCounts: { total: 7, active: 2 }, revision: 5, latestEventSeq: 2, updatedAt: 4,
  };
  assert.deepEqual(parseRunSummaryV1(child), child);
});

test('Run summary parser rejects malformed fields, unexpected fields and inconsistent lineage', () => {
  for (const patch of [
    { version: 2 }, { executor: 'agent' }, { skin: 'card' }, { status: 'stopped' },
    { id: ' ' }, { workspaceId: null }, { parentRunId: 'root' }, { rootRunId: 'other' },
    { id: 'child', parentRunId: 'child' }, { caller: [] }, { caller: { ...root.caller, turnId: 1 } },
    { caller: { ...root.caller, extra: true } }, { extra: true }, { title: 123 }, { revision: -1 },
    { childCounts: null }, { childCounts: { total: 1, active: 2 } }, { childCounts: { total: -1, active: 0 } },
    { childCounts: { total: 3 } }, { childCounts: { total: 1, active: 0, extra: 0 } }, { latestEventSeq: -2 }, { revision: Number.MAX_SAFE_INTEGER + 1 }, { startedAt: 0.5 },
    { createdAt: NaN }, { updatedAt: '10' }, { activeAttemptId: undefined },
  ]) {
    assert.throws(() => parseRunSummaryV1({ ...root, ...patch }), JSON.stringify(patch));
  }
  for (const key of Object.keys(root)) {
    const incomplete: Record<string, unknown> = { ...root };
    delete incomplete[key];
    assert.throws(() => parseRunSummaryV1(incomplete), key);
  }
});
