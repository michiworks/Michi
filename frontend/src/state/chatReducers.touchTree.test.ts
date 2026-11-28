import { touchNodeTree } from './chatReducers';
import type { Project } from './chatTypes';

function workspace(id: string, chatIds: string[], trees: Project['trees'], edges: Project['edges'] = []): Project {
  return { id, name: id, chatIds, edges, createdAt: 0, trees, activeTreeId: trees[0]?.id ?? null };
}

const forest = (): Project[] => [
  workspace('w1', ['r1', 'b1', 'r2'], [
    { id: 't1', rootNodeId: 'r1', createdAt: 0, lastActiveAt: 100 },
    { id: 't2', rootNodeId: 'r2', createdAt: 0, lastActiveAt: 100 },
  ], [{ source: 'r1', target: 'b1' }]),
  workspace('w2', ['r3'], [{ id: 't3', rootNodeId: 'r3', createdAt: 0, lastActiveAt: 100 }]),
];

describe('touchNodeTree', () => {
  it("moves the lastActiveAt of the node's own tree and leaves every other tree and workspace as they were", () => {
    const projects = forest();
    const next = touchNodeTree(projects, 'b1', 'w1', 500);
    expect(next).not.toBe(projects);
    expect(next[0].trees.map((t) => [t.id, t.lastActiveAt])).toEqual([['t1', 500], ['t2', 100]]);
    expect(next[0].trees[1]).toBe(projects[0].trees[1]);
    expect(next[1]).toBe(projects[1]);
  });

  it('hands back the very forest when the tree was touched at this instant or later', () => {
    const touched = touchNodeTree(forest(), 'r1', 'w1', 500);
    expect(touchNodeTree(touched, 'b1', 'w1', 500)).toBe(touched);
    expect(touchNodeTree(touched, 'r1', 'w1', 499)).toBe(touched);
    expect(touchNodeTree(touched, 'r1', 'w1', 501)[0].trees[0].lastActiveAt).toBe(501);
  });

  it('hands back the very forest for a node no workspace holds, or one in no tree', () => {
    const projects = forest();
    expect(touchNodeTree(projects, 'ghost', 'w1', 500)).toBe(projects);
    expect(touchNodeTree(projects, 'ghost', undefined, 500)).toBe(projects);
    const orphaned = [workspace('w1', ['r1', 'loose'], [{ id: 't1', rootNodeId: 'r1', createdAt: 0, lastActiveAt: 100 }])];
    expect(touchNodeTree(orphaned, 'loose', 'w1', 500)).toBe(orphaned);
  });

  it('finds the workspace holding the node when its own workspace id is missing or names another', () => {
    for (const hint of [undefined, 'w1', 'gone']) {
      const projects = forest();
      const next = touchNodeTree(projects, 'r3', hint, 500);
      expect(next[1].trees[0].lastActiveAt).toBe(500);
      expect(next[0]).toBe(projects[0]);
    }
  });
});
