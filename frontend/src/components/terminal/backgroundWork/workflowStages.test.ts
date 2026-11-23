import { describe, expect, it } from 'vitest';
import type { WorkflowNodeDto } from 'michi-shared';
import { cardStages, defaultStage, nodeTree, roundStatus, stageCount, stageRows, stageSubline, type CardRow } from './workflowStages';

type Node = WorkflowNodeDto;
const n = (id: string, kind: Node['kind'], status: Node['status'], extra: Partial<Node> = {}): Node => ({ id, kind, title: id, status, ...extra });
const none: ReadonlySet<string> = new Set();
const rowsOf = (rows: readonly CardRow[]) => rows.map((row) => (row.kind === 'fold' || row.kind === 'more' ? `${row.kind}:${row.count}` : `${'  '.repeat(row.indent)}${row.node.id}:${row.state}`));

/** items: a list loop on round 3 holding a retry loop on attempt 2, whose checks run side by side. */
const nested: Node[] = [
  n('setup', 'step', 'completed', { result: '12 call sites' }),
  n('items', 'loop', 'running', { loop: { maxIterations: 12, until: 'prd.json complete' } }),
  n('pick', 'step', 'completed', { parentId: 'items', iteration: 2, result: 'Item 3/12' }),
  n('fix-loop', 'loop', 'running', { parentId: 'items', loop: { maxIterations: 3, until: 'last step signals success' } }),
  n('code', 'step', 'completed', { parentId: 'fix-loop', iteration: 1, result: 'Updated invoice.ts' }),
  n('checks', 'parallel', 'running', { parentId: 'fix-loop' }),
  ...['lint', 'types'].map((id) => n(id, 'step', 'completed', { parentId: 'checks', iteration: 1, result: 'clean' })),
  n('e2e', 'step', 'running', { parentId: 'checks', iteration: 1, rounds: [{ iteration: 0, status: 'failed', error: 'e2e failed: 2 tests' }] }),
  n('perf', 'step', 'completed', { parentId: 'checks', iteration: 0, result: 'p95 +4 ms' }),
  n('record', 'step', 'completed', { parentId: 'items', iteration: 1, result: 'Item 2/12 done' }),
  n('report', 'step', 'queued'),
];

describe('workflow card stages', () => {
  it('queues a step again until its turn comes in its loop\'s round', () => {
    const tree = nodeTree(nested);
    const status = (id: string) => roundStatus(tree, nested.find((node) => node.id === id)!);
    // record finished round 2; items is on round 3 and has not reached it.
    expect(status('record')).toBe('queued');
    // perf finished attempt 1 of fix-loop, now on attempt 2.
    expect(status('perf')).toBe('queued');
    expect(status('pick')).toBe('completed');
    expect(status('setup')).toBe('completed');
  });

  it('makes each top-level node of a Kiro run a stage, opened on the one at work', () => {
    const tree = nodeTree(nested);
    const stages = cardStages({ runtime: 'kiro' }, tree, none, 'Steps');
    expect(stages.map((stage) => [stage.title, stage.state])).toEqual([['setup', 'done'], ['items', 'running'], ['report', 'queued']]);
    expect(defaultStage(stages)?.key).toBe('items');
    expect(stageCount({}, tree, stages[1], none).text).toBe('3/12');
  });

  it('lists a loop\'s round in order: the inner loop one row with its attempt, the step at work a column in', () => {
    const tree = nodeTree(nested);
    const items = cardStages({ runtime: 'kiro' }, tree, none, 'Steps')[1];
    const rows = stageRows(tree, items, { waiting: none, open: new Set() });
    expect(rowsOf(rows)).toEqual(['pick:completed', 'fix-loop:running', '  e2e:running', 'record:queued']);
    const loop = rows[1];
    expect(loop.kind === 'loop' && [loop.tail, loop.text]).toEqual(['attempt 2/3', 'attempt 1: e2e failed: 2 tests']);
    // Opened, the inner loop shows its whole attempt: the finished checks folded, perf queued again.
    const open = stageRows(tree, items, { waiting: none, open: new Set(['fix-loop']) });
    expect(rowsOf(open)).toEqual(['pick:completed', 'fix-loop:running', '  code:completed', '  e2e:running', '  perf:queued', 'fold:2', 'record:queued']);
  });

  it('says which attempt a gate is on, and why the last one did not pass; a list says nothing', () => {
    const gate: Node[] = [
      n('code-loop', 'loop', 'running', { loop: { maxIterations: 2, until: 'verdict = APPROVED' } }),
      n('implement', 'step', 'completed', { parentId: 'code-loop', iteration: 1 }),
      n('aggregate', 'step', 'completed', { parentId: 'code-loop', iteration: 0, result: 'CHANGES_REQUESTED · 3 findings' }),
    ];
    const tree = nodeTree(gate);
    const [stage] = cardStages({ runtime: 'kiro' }, tree, none, 'Steps');
    expect(stageSubline(tree, stage)).toEqual({ text: 'last attempt', note: 'attempt 1: CHANGES_REQUESTED · 3 findings' });
    expect(stageCount({}, tree, stage, none).text).toBe('2/2');
    const items = cardStages({ runtime: 'kiro' }, nodeTree(nested), none, 'Steps')[1];
    expect(stageSubline(nodeTree(nested), items)).toBeUndefined();
  });

  it('puts what needs you first in a phase, folds two or more finished behind one line, and caps the rest', () => {
    const phase: Node[] = [
      n('phase:0', 'phase', 'running', { title: 'Review' }),
      ...Array.from({ length: 4 }, (_, i) => n(`done:${i}`, 'agent', 'completed', { parentId: 'phase:0' })),
      n('fail', 'agent', 'failed', { parentId: 'phase:0', error: 'Boom.' }),
      ...Array.from({ length: 10 }, (_, i) => n(`run:${i}`, 'agent', 'running', { parentId: 'phase:0' })),
    ];
    const tree = nodeTree(phase);
    const [stage] = cardStages({ runtime: 'claude' }, tree, none, 'Agents');
    expect(stageCount({}, tree, stage, none)).toEqual({ text: '4/15', failed: 1 });
    const rows = stageRows(tree, stage, { waiting: none, open: new Set() });
    expect(rowsOf(rows)).toEqual(['fail:failed', ...Array.from({ length: 7 }, (_, i) => `run:${i}:running`), 'more:3', 'fold:4']);
    const all = stageRows(tree, stage, { waiting: none, open: new Set(['phase:0:more', 'phase:0:done']) });
    expect(all).toHaveLength(1 + 10 + 1 + 4);
    // One finished agent stays inline.
    const one = nodeTree([n('p', 'phase', 'running'), n('a', 'agent', 'completed', { parentId: 'p' }), n('b', 'agent', 'running', { parentId: 'p' })]);
    expect(rowsOf(stageRows(one, cardStages({ runtime: 'claude' }, one, none, 'Agents')[0], { waiting: none, open: new Set() }))).toEqual(['b:running', 'a:completed']);
  });

  it('makes a Claude run without phases one stage of its agents', () => {
    const tree = nodeTree([n('a', 'agent', 'completed'), n('b', 'agent', 'running')]);
    const stages = cardStages({ runtime: 'claude' }, tree, none, 'Agents');
    expect(stages.map((stage) => [stage.key, stage.title, stage.state, stage.leaves.length])).toEqual([['all', 'Agents', 'running', 2]]);
  });
});
