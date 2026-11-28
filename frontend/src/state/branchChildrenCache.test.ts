import { describe, expect, it } from 'vitest';
import { cachedBranchChildrenOf } from './branchChildrenCache';
import { buildBranchChildrenOf, type TreeEdge } from './tree';

const edges = (): TreeEdge[] => [
  { source: 'r', target: 'a' },
  { source: 'r', target: 'b', kind: 'branch' },
  { source: 'a', target: 'c' },
  { source: 'b', target: 'm', kind: 'merge' },
  { source: 'c', target: 'x', kind: 'link' },
];

describe('cachedBranchChildrenOf', () => {
  it('holds what buildBranchChildrenOf builds', () => {
    const list = edges();
    expect(cachedBranchChildrenOf(list)).toEqual(buildBranchChildrenOf(list));
  });

  // Every sidebar and Activity row of a workspace reads one table.
  it('returns the same table for the same edges array', () => {
    const list = edges();
    expect(cachedBranchChildrenOf(list)).toBe(cachedBranchChildrenOf(list));
  });

  it('builds a new table for a new edges array', () => {
    const first = edges();
    const next = [...first, { source: 'c', target: 'd' }];
    expect(cachedBranchChildrenOf(next)).not.toBe(cachedBranchChildrenOf(first));
    expect(cachedBranchChildrenOf(next).get('c')).toEqual(['d']);
  });

  it('rebuilds after a push into the same array instead of serving it stale', () => {
    const list = edges();
    const before = cachedBranchChildrenOf(list);
    list.push({ source: 'c', target: 'd' });
    const after = cachedBranchChildrenOf(list);
    expect(after).not.toBe(before);
    expect(after.get('c')).toEqual(['d']);
  });

  // Shared between callers, so none of them can change it for the others.
  it('freezes its child lists', () => {
    const children = cachedBranchChildrenOf(edges()).get('r') as string[];
    expect(Object.isFrozen(children)).toBe(true);
    expect(() => children.push('z')).toThrow(TypeError);
  });
});
