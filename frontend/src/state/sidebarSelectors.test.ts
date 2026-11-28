import { describe, it, expect } from 'vitest';
import { sortLiveProjects, selectProjectNodeStatuses } from './sidebarSelectors';
import type { Project, ChatNodeState } from './chatTypes';

describe('selectProjectNodeStatuses', () => {
  it('collects only non-idle statuses from the requested workspace', () => {
    const nodes = {
      a: { nodeId: 'a', status: 'streaming' },
      b: { nodeId: 'b', status: 'idle' },
      foreign: { nodeId: 'foreign', status: 'error' },
    } satisfies Record<string, Pick<ChatNodeState, 'nodeId' | 'status'>>;

    expect(selectProjectNodeStatuses(['a', 'b', 'missing'], nodes)).toEqual({
      a: 'streaming',
    });
  });
});

const proj = (
  id: string,
  createdAt: number,
  opts: { deletedAt?: number; archivedAt?: number } = {},
): Project => ({
  id,
  name: id,
  chatIds: [],
  edges: [],
  createdAt,
  trees: [],
  activeTreeId: null,
  artifacts: [],
  deletedAt: opts.deletedAt,
  archivedAt: opts.archivedAt,
});

describe('sortLiveProjects', () => {
  it('places projects not in workspaceOrder first (DESC), explicit list after in drag order', () => {
    const ps = [
      proj('a', 1),
      proj('b', 3), // unknown
      proj('c', 2), // unknown
      proj('d', 5),
    ];
    expect(sortLiveProjects(ps, ['a', 'd']).map((p) => p.id)).toEqual([
      'b',
      'c',
      'a',
      'd',
    ]);
  });
});
