import { describe, expect, it } from 'vitest';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { selectLiveThreads } from './useLiveThreads';

const node = (nodeId: string, extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId, projectId: 'p', kind: 'chat', chatId: null, title: nodeId, status: 'idle', followUps: [], messages: [], ...extra,
});
const tree = (id: string, extra: object = {}) => ({ id: `t-${id}`, rootNodeId: id, createdAt: 0, lastActiveAt: 0, ...extra });
const none: ReadonlySet<string> = new Set();

describe('selectLiveThreads', () => {
  it('reads each thread with its branches; waiting wins, and archived threads are left out', () => {
    const project: Pick<Project, 'trees' | 'edges'> = {
      trees: [tree('runs'), tree('branch-runs'), tree('asks'), tree('work'), tree('question'), tree('rests'), tree('old', { archivedAt: 1 })],
      edges: [{ source: 'branch-runs', target: 'b', kind: 'branch' }, { source: 'asks', target: 'c', kind: 'branch' }],
    };
    const nodes = {
      runs: node('runs', { status: 'streaming' }),
      'branch-runs': node('branch-runs'), b: node('b', { status: 'streaming' }),
      asks: node('asks', { status: 'streaming' }), c: node('c', { status: 'streaming', pendingPermission: { requestId: 1, title: 'Run', options: [] } }),
      work: node('work'), question: node('question'), rests: node('rests'), old: node('old', { status: 'streaming' }),
    };
    expect([...selectLiveThreads(project, nodes, new Set(['question']), new Set(['work']))]).toEqual([
      ['t-runs', 'running'], ['t-branch-runs', 'running'], ['t-asks', 'waiting'], ['t-work', 'running'], ['t-question', 'waiting'],
    ]);
    expect(selectLiveThreads({ trees: [tree('rests')], edges: [] }, nodes, none, none).size).toBe(0);
  });
});
