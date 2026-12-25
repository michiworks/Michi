import { withWorkState, type WorkTask } from 'michi-shared';
import { describe, expect, it } from 'vitest';
import { roomGraph } from './taskRoomGraph';
import { fixtureSnapshot, task } from './workFixtures';

const facts = { openDecision: new Map(), busyNodes: new Set<string>(), activeTurns: new Set<string>() };
const step = (id: string, position: number, over: Partial<WorkTask> = {}) => task(id, 'builder', id, { parentId: 'top', position, ...over });
const graphOf = (...steps: WorkTask[]) => roomGraph(withWorkState([task('top', 'builder', 'Top'), ...steps], facts), 'top');
const drawn = (graph: ReturnType<typeof roomGraph>) => Object.fromEntries(graph.rows.map((row) => [row.step.id, row.pieces.map((piece) =>
  `${piece.kind === 'bend' ? `${piece.top}>${piece.node}` : `${piece.x} ${piece.part}`} ${piece.passed ? 'solid' : 'dashed'}`)]));

describe('roomGraph', () => {
  it('gives each Bot a column and each step a row, with lines from what it comes after', () => {
    const graph = roomGraph(fixtureSnapshot().tasks, 'drafts');
    expect(graph.bots).toEqual([{ id: 'builder', x: 18 }, { id: 'front', x: 52 }, { id: 'tester', x: 86 }]);
    expect(graph.rows.map((row) => [row.step.id, row.x])).toEqual([['repro', 18], ['save', 18], ['show', 52], ['move', 18], ['test', 86], ['join', 18]]);
    expect(drawn(graph)).toEqual({
      repro: ['18 below solid'],
      save: ['18 above solid', '18 below solid'],
      show: ['18>52 solid', '18 all solid', '52 below dashed'],
      move: ['18 above solid', '52 all dashed'],
      test: ['52>86 dashed', '86 below dashed'],
      join: ['86>18 dashed'],
    });
  });

  it('keeps a failed step in its row, with the repair after it and the rest waiting for the second try', () => {
    const graph = graphOf(
      step('build', 0, { outcome: 'done' }),
      step('try', 1, { botId: 'tester', afterId: 'build', outcome: 'failed' }),
      step('repair', 2, { afterId: 'try', outcome: 'done' }),
      step('again', 3, { botId: 'tester', afterId: 'repair' }),
      step('ship', 4, { afterId: 'again' }),
    );
    expect(graph.rows.map((row) => row.step.state)).toEqual(['done', 'failed', 'done', 'waiting', 'waiting']);
    expect(drawn(graph)).toEqual({
      build: ['18 below solid'],
      try: ['18>52 solid', '52 below solid'],
      repair: ['52>18 solid', '18 below solid'],
      again: ['18>52 solid', '52 below dashed'],
      ship: ['52>18 dashed'],
    });
  });

  it('draws a line up to a step that waits for one written below it', () => {
    expect(drawn(graphOf(step('first', 0, { afterId: 'last' }), step('mid', 1), step('last', 2, { botId: 'tester' })))).toEqual({
      first: ['18 below dashed'], mid: ['18 all dashed'], last: ['18>52 dashed'],
    });
  });

  it('leaves out a line to a step that is not in this task', () => {
    expect(drawn(graphOf(step('only', 0, { afterId: 'gone' })))).toEqual({ only: [] });
  });
});
