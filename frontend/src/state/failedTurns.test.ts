import { describe, expect, it } from 'vitest';
import type { ChatNodeState, Project } from './chatTypes';
import { selectFailedTurns } from './failedTurns';

const NOW = 1_000_000_000_000;
const node = (nodeId: string, extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId, projectId: 'p1', kind: 'chat', title: nodeId, messages: [], status: 'error',
  errorKind: 'provider_overloaded', errorTurnId: `t-${nodeId}`, errorCompletedAt: NOW - 1000, ...extra,
} as unknown as ChatNodeState);
const project = (ids: string[], extra: Partial<Project> = {}): Project => ({
  id: 'p1', name: 'Launch', chatIds: ids, edges: [], createdAt: 0, activeTreeId: null,
  trees: ids.map((id) => ({ id: `tree-${id}`, rootNodeId: id, lastActiveAt: 0, createdAt: 0 })), ...extra,
} as unknown as Project);
const pick = (nodes: ChatNodeState[], projects = [project(nodes.map((n) => n.nodeId))], focused: string | null = null) =>
  selectFailedTurns(projects, Object.fromEntries(nodes.map((n) => [n.nodeId, n])), focused, NOW).map((item) => item.nodeId);

describe('selectFailedTurns', () => {
  it('lists unseen failures, newest first', () => {
    expect(pick([node('old', { errorCompletedAt: NOW - 5000 }), node('new'), node('fine', { status: 'idle' })])).toEqual(['new', 'old']);
  });

  it.each<[string, Partial<ChatNodeState>]>([
    ['one looked at since', { viewedAt: NOW }],
    ['one a restart cut short', { errorKind: 'backend_restarted' }],
    ['one whose credentials expired', { errorKind: 'credentials_expired' }],
    ['one with an unknown outcome', { errorKind: 'turn_outcome_unknown' }],
    ['a refused one', { errorKind: 'provider_forbidden' }],
    ['one Michi continues by itself', { errorPlan: { reason: 'throttled', at: NOW + 1000, n: 1, of: 5 } as never }],
    ['a multi-model branch', { multiModelRunId: 'run' }],
    ['one in Trash', { deletedAt: NOW }],
    ['a Bot chat', { botId: 'bot' } as never],
  ])('leaves out %s', (_name, extra) => {
    expect(pick([node('kept'), node('out', extra)])).toEqual(['kept']);
  });

  it('leaves out the focused chat, an archived thread and an archived workspace', () => {
    expect(pick([node('a'), node('b')], undefined, 'a')).toEqual(['b']);
    const archivedTree = project(['a', 'b']);
    archivedTree.trees[0].archivedAt = 1;
    expect(pick([node('a'), node('b')], [archivedTree])).toEqual(['b']);
    expect(pick([node('a')], [project(['a'], { archivedAt: 1 })])).toEqual([]);
  });
});
