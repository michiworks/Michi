import { describe, expect, it } from 'vitest';
import { hydrateBackendWorkspaces } from './chatHydration';
import type { ChatNodeState, Project, Tree } from './chatTypes';
import { pickLandingTreeId, pickReopenNodeId } from './conversationVisibility';
import { selectHomeSinceYouLeft, selectHomeStillGoing } from './home/homeNow';
import { workspaceLastUsedAt } from './home/homeWorkspaceOrder';
import { reconcileWorkspaceStructure } from './structureMerge';
import { sidebarPreloadTargets } from './useSidebarPreload';

// Bot conversations (a Bot's main chat, its task sessions, their branches)
// stay out of what ordinary Michi lists beyond the sidebar too: Home's Since
// you left and Still going, the landing thread and ⌘\ (owner 2026-12-18).
// The surfaces that live in components have their case in their own test files.

const node = (nodeId: string, over: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId, chatId: null, projectId: 'p1', kind: 'chat', title: nodeId, messages: [], followUps: [], status: 'idle', ...over,
});
const tree = (id: string, rootNodeId: string, lastActiveAt: number, over: Partial<Tree> = {}): Tree => ({ id, rootNodeId, createdAt: 1, lastActiveAt, ...over });

/** One workspace: a person's thread, and a Bot's main chat and task session, both newer. */
function world() {
  const nodes: Record<string, ChatNodeState> = {
    mine: node('mine'),
    main: node('main', { botId: 'bot-builder' }),
    session: node('session', { botId: 'bot-builder', status: 'streaming' }),
  };
  const project: Project = {
    id: 'p1', name: 'One', createdAt: 1, activeTreeId: 't-mine', chatIds: Object.keys(nodes), edges: [],
    trees: [tree('t-mine', 'mine', 10), tree('t-main', 'main', 20), tree('t-session', 'session', 30)],
  };
  return { nodes, project };
}

describe('Bot conversations on Home', () => {
  it('are not among its rows, finished unread or still going', () => {
    const { nodes, project } = world();
    const unread = { completionSeq: 2, seenCompletionSeq: 1, lastCompletedAt: 5 };
    const finished = { ...nodes, mine: { ...nodes.mine, ...unread }, main: { ...nodes.main, ...unread } };
    expect(selectHomeSinceYouLeft([project], finished, null).rows.map((row) => row.nodeId)).toEqual(['mine']);
    const running = { ...nodes, mine: { ...nodes.mine, status: 'streaming' as const } };
    expect(selectHomeStillGoing([project], running, new Set()).map((row) => row.nodeId)).toEqual(['mine']);
  });

  it('do not count as the person’s use of a workspace', () => {
    const { nodes, project } = world();
    expect(workspaceLastUsedAt(project, nodes)).toBe(10);
  });

  it('are not preloaded as Home’s rows', () => {
    const { nodes, project } = world();
    const elsewhere: Project = { id: 'p2', name: 'Two', createdAt: 1, activeTreeId: 't-b', chatIds: ['b'], edges: [], trees: [tree('t-b', 'b', 5)] };
    // Every thread finished unread, the Bot's two after the person's.
    const waiting = (id: string, over: Partial<ChatNodeState> = {}) =>
      node(id, { messagesLoaded: false, messageCount: 1, completionSeq: 2, seenCompletionSeq: 1, lastCompletedAt: id === 'mine' ? 1 : 2, ...over });
    const held = { ...Object.fromEntries(Object.entries(nodes).map(([id, n]) => [id, waiting(id, { botId: n.botId })])), b: waiting('b', { projectId: 'p2' }) };
    const prefs = { sidebarExpanded: { workspaces: {}, threads: {}, branches: {} }, workspaceOrder: [], sidebarThreadLimit: 5 };
    // p2 is on screen; p1 is folded, so only Home's unread rows and its active thread are read ahead.
    expect(sidebarPreloadTargets([elsewhere, project], held, prefs, 'p2', 1_000).map((target) => target.treeId)).toEqual(['t-mine']);
  });
});

describe('Bot conversations and the landing thread', () => {
  it('are never picked after an archive or a delete', () => {
    const { nodes, project } = world();
    expect(pickLandingTreeId(project.trees, nodes)).toBe('t-mine');
    // A workspace that holds only a Bot's threads lands on none.
    expect(pickLandingTreeId(project.trees.filter((t) => t.id !== 't-mine'), nodes)).toBeNull();
  });

  const raw = (activeTreeId: string | null, trees: Array<[string, string, number]> = [['t-mine', 'mine', 10], ['t-main', 'main', 20]]) => ({
    workspace: { id: 'ws1', name: 'Test', created_at: 1, active_tree_id: activeTreeId },
    trees: trees.map(([id, root, at]) => ({ id, root_node_id: root, created_at: 1, last_active_at: at })),
    nodes: trees.map(([id, root]) => ({ id: root, tree_id: id, created_at: 1, kind: 'chat', ...(root === 'main' ? { bot_id: 'bot-builder' } : {}) })),
    edges: [],
    messages: [],
    artifacts: [],
  });

  it('are not landed on when the workspace loads, whichever thread the backend had active', () => {
    for (const requested of [null, 't-main']) {
      const state = hydrateBackendWorkspaces([raw(requested)]);
      expect(state.projects[0].activeTreeId).toBe('t-mine');
      expect(state.nodes.main?.botId).toBe('bot-builder');
    }
  });

  it('name their Bot as this window does when they are another machine’s', () => {
    const id = (value: string) => `remote:dev:${value}`;
    const local = raw(null);
    const state = hydrateBackendWorkspaces([{
      ...local,
      workspace: { ...local.workspace, id: id('ws1') },
      trees: local.trees.map((tree) => ({ ...tree, id: id(tree.id), root_node_id: id(tree.root_node_id) })),
      nodes: local.nodes.map((row) => ({ ...row, id: id(row.id), tree_id: id(row.tree_id) })),
    }]);
    expect(state.nodes[id('main')]?.botId).toBe(id('bot-builder'));
  });

  it('are not landed on when the open thread moves away in another window', () => {
    const local = hydrateBackendWorkspaces([raw('t-gone', [['t-gone', 'gone', 5], ['t-mine', 'mine', 10], ['t-main', 'main', 20]])]);
    expect(local.projects[0].activeTreeId).toBe('t-gone');
    const result = reconcileWorkspaceStructure({
      currentProjects: local.projects,
      currentNodes: local.nodes,
      snapshots: [{ workspaceId: 'ws1', raw: raw('t-main') }],
      connectionId: 'local',
      removals: { workspaceIds: new Set(), treeIds: new Set(['t-gone']), nodeIds: new Set(['gone']) },
      readStartedAt: 1_000,
      guards: {
        trashOperationsSince: () => [], workspaceFieldEdited: () => false, treeFieldEdited: () => false, nodeFieldEdited: () => false,
        pendingDeletes: () => ({ treeIds: new Set(), edgeIds: new Set() }), pendingEdgeUpserts: () => new Set(), heldByBackendBefore: () => false,
      },
    })!;
    expect(result.projects[0].trees.map((t) => t.id)).not.toContain('t-gone');
    expect(result.projects[0].activeTreeId).toBe('t-mine');
  });
});

describe('Bot conversations and ⌘\\', () => {
  it('are not reopened: the newest of the person’s own closed chats is', () => {
    const { nodes, project } = world();
    expect(pickReopenNodeId(project.chatIds, [], nodes)).toBe('mine');
    expect(pickReopenNodeId(project.chatIds, ['mine'], nodes)).toBeNull();
    // As before for everything else: the newest closed chat, not one in Trash.
    const more = { ...nodes, later: node('later'), binned: node('binned', { deletedAt: 3 }) };
    expect(pickReopenNodeId([...project.chatIds, 'later', 'binned'], [], more)).toBe('later');
  });
});
