import { describe, expect, it } from 'vitest';
import type { ChatNodeState, Project, ProjectEdge, Tree } from './chatTypes';
import { isListedThread, isSidebarConversationNode, isSidebarListedThread, isVisibleConversationNode } from './conversationVisibility';
import { newestJobRuns } from './conversationOrigin';
import { NodeStatusIndex } from './nodeStatusIndex';
import {
  countUnread, selectableTreeIds, selectUnreadTotal, treeHasUnread, workspaceAttention, workspaceHasUnread,
} from './sidebarSelectors';

// Bot conversations (a Bot's main chat, its task sessions, their branches)
// stay out of the ordinary sidebar and Recent, and out of their counts and
// marks (owner 2026-12-18). Other surfaces still see them.

const node = (nodeId: string, over: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId, chatId: null, projectId: 'p1', kind: 'chat', messages: [], followUps: [], status: 'idle', ...over,
});
const unread = (nodeId: string, over: Partial<ChatNodeState> = {}) => node(nodeId, { lastAssistantAt: 5, viewedAt: 1, ...over });
const tree = (id: string, rootNodeId: string, over: Partial<Tree> = {}): Tree => ({ id, rootNodeId, createdAt: 0, lastActiveAt: 0, ...over });

function world() {
  const nodes: Record<string, ChatNodeState> = {
    mine: node('mine'),
    main: unread('main', { botId: 'bot-builder' }),
    session: unread('session', { botId: 'bot-builder', status: 'error', errorCompletedAt: Date.now(), viewedAt: 0 }),
    'session-branch': unread('session-branch', { botId: 'bot-builder' }),
    wake: unread('wake', { botId: 'bot-builder', origin: 'scheduled', originJobId: 'job-brief' }),
  };
  const edges: ProjectEdge[] = [{ source: 'session', target: 'session-branch', kind: 'branch' }];
  const project: Project = {
    id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-mine', chatIds: Object.keys(nodes), edges,
    trees: [tree('t-mine', 'mine'), tree('t-main', 'main'), tree('t-session', 'session'), tree('t-wake', 'wake', { createdAt: 2 })],
  };
  return { nodes, project };
}

describe('Bot conversations in the ordinary sidebar', () => {
  it('are not sidebar conversations, but stay visible conversations for every other surface', () => {
    const bot = node('b', { botId: 'bot-1' });
    expect(isSidebarConversationNode(bot)).toBe(false);
    expect(isSidebarListedThread({}, bot)).toBe(false);
    expect(isVisibleConversationNode(bot)).toBe(true);
    expect(isListedThread({}, bot)).toBe(true);
    expect(isSidebarConversationNode(node('n', { botId: null }))).toBe(true);
    expect(isSidebarListedThread({}, node('n'))).toBe(true);
    // The sidebar keeps every rule of the ordinary lists.
    expect(isSidebarConversationNode(node('h', { pageId: 'pg-1' }))).toBe(false);
    expect(isSidebarListedThread({ archivedAt: 9 }, node('a'))).toBe(false);
  });

  it('count for neither the Recent badge nor a folded workspace’s ring', () => {
    const { nodes, project } = world();
    expect(selectUnreadTotal([project], nodes, null)).toBe(0);
    expect(countUnread([project], nodes, null, NodeStatusIndex.of(nodes).unreadCandidates().candidates)).toBe(0);
    expect(workspaceHasUnread(project, nodes, null)).toBe(false);
    expect(treeHasUnread({ rootNodeId: 'session' }, project.edges, nodes, null)).toBe(false);
    // A person's thread beside them still counts.
    const read = { ...nodes, mine: unread('mine') };
    expect(selectUnreadTotal([project], read, null)).toBe(1);
  });

  it('give a folded workspace no waiting or failed mark', () => {
    const { nodes, project } = world();
    // A question waits in the Bot's task session; its last turn failed.
    const now = Date.now();
    expect(workspaceAttention(project, nodes, null, now, undefined, new Set(['session-branch']))).toBe('none');
    expect(workspaceAttention(project, nodes, null, now, undefined, new Set(['session-branch', 'mine']))).toBe('waiting');
  });

  it('make no Scheduled row in Recent and are not taken by Select all', () => {
    const { nodes, project } = world();
    expect([...newestJobRuns([project], nodes).keys()]).toEqual([]);
    expect(selectableTreeIds(project, nodes)).toEqual(['t-mine']);
  });
});
