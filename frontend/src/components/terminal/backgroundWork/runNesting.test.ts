import { describe, expect, it } from 'vitest';
import type { RunSummaryV1 } from 'michi-shared';
import { runsDomainReducer, runTree } from '../../../state/runsDomain';
import { startedCompareRun } from '../multiModel/compareRunTestData';
import { nestedRuns, runsNestedUnderCards, workflowCardDraws } from './runNesting';

function summary(id: string, patch: Partial<RunSummaryV1> = {}): RunSummaryV1 {
  const parentRunId = patch.parentRunId ?? null;
  return {
    version: 1, id, workspaceId: 'ws', executor: 'headless', skin: 'task', parentRunId, rootRunId: parentRunId ? 'cmp' : id, nodeId: null,
    caller: { nodeId: 'caller', turnId: null, messageId: null, toolCallId: null }, title: id, runtime: 'codex',
    status: 'running', waitingReason: null, activeAttemptId: null, revision: 1, latestEventSeq: -1,
    createdAt: 1, startedAt: 1, updatedAt: 1, endedAt: null, ...patch,
  };
}

/**
 * A Compare (cmp) with two branch chats; an Agent Run in branch 1 started one
 * of its own; the synthesis step's Agent Run; a Run started by the Compare
 * itself; and a workflow card the branch 2 chat started.
 */
const runs = [
  summary('cmp', { executor: 'script', skin: 'compare' }),
  summary('b1', { parentRunId: 'cmp', executor: 'thread', nodeId: 'n-t1', createdAt: 2 }),
  summary('b2', { parentRunId: 'cmp', executor: 'thread', nodeId: 'n-t2', createdAt: 3 }),
  summary('agent', { parentRunId: 'b1', createdAt: 4, caller: { nodeId: 'n-t1', turnId: null, messageId: null, toolCallId: null } }),
  summary('grandchild', { parentRunId: 'agent', createdAt: 5 }),
  summary('synth', { parentRunId: 'cmp', createdAt: 6 }),
  summary('direct', { parentRunId: 'cmp', createdAt: 7 }),
  summary('wf', { parentRunId: 'b2', executor: 'script', skin: 'workflow', createdAt: 8 }),
  summary('wf-step', { parentRunId: 'wf', createdAt: 9 }),
];
const index = runsDomainReducer({ workspaces: {} }, { type: 'snapshot', backendConnectionId: 'local', workspaceId: 'ws', runs }).workspaces[JSON.stringify(['local', 'ws'])];

describe('runsNestedUnderCards', () => {
  it('moves an Agent Run under the nearest Run above it with a card; workflow cards keep their place', () => {
    const nested = runsNestedUnderCards([
      { id: 'cmp', kind: 'workflow' }, { id: 'agent', kind: 'agent' }, { id: 'grandchild', kind: 'agent' },
      { id: 'wf', kind: 'workflow' }, { id: 'loose', kind: 'agent' },
    ], index);
    expect([...nested].sort()).toEqual(['agent', 'grandchild']);
    // Without the Compare's card in the drawer, the branch's Agent Run stays on its own; its child goes under it.
    expect([...runsNestedUnderCards([{ id: 'agent', kind: 'agent' }, { id: 'grandchild', kind: 'agent' }], index)]).toEqual(['grandchild']);
    expect(runsNestedUnderCards([{ id: 'agent', kind: 'agent' }], null).size).toBe(0);
  });
});

describe('nestedRuns', () => {
  const tree = runTree(index, 'cmp');
  const compare = startedCompareRun({ id: 'cmp', nodes: [...startedCompareRun().nodes, { id: 'node-synth', kind: 'agent', title: 'synth', status: 'queued', open: { run: 'synth' } }] });
  const draws = workflowCardDraws(compare);

  it("lists what the card does not draw itself, by depth: a branch's Runs come up to the branch's level", () => {
    const rows = nestedRuns('cmp', tree, draws, (id) => id === 'wf');
    expect(rows.map(({ run, depth }) => [run.id, depth])).toEqual([['agent', 0], ['grandchild', 1], ['direct', 0]]);
    // Without its card the workflow nests too, with its step.
    expect(nestedRuns('cmp', tree, draws, () => false).map(({ run, depth }) => [run.id, depth])).toEqual([
      ['agent', 0], ['grandchild', 1], ['wf', 0], ['wf-step', 1], ['direct', 0],
    ]);
  });

  it("starts under any Run of the tree: an Agent Run's card lists its own children", () => {
    expect(nestedRuns('agent', tree, undefined, () => false).map(({ run, depth }) => [run.id, depth])).toEqual([['grandchild', 0]]);
    expect(nestedRuns('grandchild', tree, undefined, () => false)).toEqual([]);
  });

  it("draws a workflow's step threads and step Runs, and a deeper thread only when a step opens it", () => {
    expect(draws(summary('synth'), true)).toBe(true);
    expect(draws(summary('t', { executor: 'thread', nodeId: 'anywhere' }), true)).toBe(true);
    expect(draws(summary('t', { executor: 'thread', nodeId: 'n-t3' }), false)).toBe(true);
    expect(draws(summary('t', { executor: 'thread', nodeId: 'elsewhere' }), false)).toBe(false);
    expect(draws(summary('other'), true)).toBe(false);
    // One function per run object.
    expect(workflowCardDraws(compare)).toBe(draws);
  });
});
