import { collectCrossTreeGroups } from './crossTreeMentions';
import { buildAtMentionItems, CROSS_TREE_MENTION_CAP } from './mentionItems';
import type { ChatNodeState, Project, Tree } from '../state/chatTypes';

const mkNode = (nodeId: string, title: string, msgCount: number, parentNodeId?: string): ChatNodeState => ({
  nodeId,
  kind: 'chat',
  chatId: `chat-${nodeId}`,
  projectId: 'p1',
  parentNodeId,
  messages: Array.from({ length: msgCount }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? 'user' as const : 'assistant' as const,
    text: `msg ${i}`,
    toolCalls: [],
  })),
  followUps: [],
  title,
  status: 'idle',
});

const mkTree = (id: string, rootNodeId: string, lastActiveAt: number, extra: Partial<Tree> = {}): Tree => ({
  id, rootNodeId, createdAt: 1, lastActiveAt, ...extra,
});

/** Two threads: A (root a1, child a2) more recent than B (root b1). */
function fixture() {
  const nodes: Record<string, ChatNodeState> = {
    a1: mkNode('a1', 'A root', 2),
    a2: mkNode('a2', 'A child', 1, 'a1'),
    b1: mkNode('b1', 'B root', 3),
  };
  const project: Project = {
    id: 'p1',
    name: 'P',
    chatIds: ['a1', 'a2', 'b1'],
    edges: [{ source: 'a1', target: 'a2' }],
    createdAt: 1,
    trees: [mkTree('tA', 'a1', 200), mkTree('tB', 'b1', 100)],
    activeTreeId: 'tA',
  };
  return { nodes, project };
}

describe('collectCrossTreeGroups', () => {
  it('skips archived trees, deleted nodes and empty nodes', () => {
    const { nodes, project } = fixture();
    const archived = { ...project, trees: [project.trees[0], mkTree('tB', 'b1', 100, { archivedAt: 5 })] };
    const withDeleted = { ...nodes, a2: { ...nodes.a2, deletedAt: 9 } };
    const groups = collectCrossTreeGroups(withDeleted, archived, null);
    expect(groups.map((g) => g.treeTitle)).toEqual(['A root']);
    expect(groups[0].nodes.map((n) => n.nodeId)).toEqual(['a1']);
  });

  it('skips Meta agent maintenance runs and page helpers', () => {
    const { nodes, project } = fixture();
    const hidden = { ...nodes, a2: { ...nodes.a2, pageId: 'pg-1' }, b1: { ...nodes.b1, maintenanceJobId: 'job-1' } };
    const groups = collectCrossTreeGroups(hidden, project, null);
    expect(groups.map((g) => [g.treeTitle, g.nodes.map((n) => n.nodeId)])).toEqual([['A root', ['a1']]]);
  });

  it('skips a Bot’s conversations: @ offers none of them (owner 2026-12-18)', () => {
    const { nodes, project } = fixture();
    const bots = { ...nodes, b1: { ...nodes.b1, botId: 'bot-1' } };
    expect(collectCrossTreeGroups(bots, project, null).map((g) => g.treeTitle)).toEqual(['A root']);
    expect(collectCrossTreeGroups(nodes, project, null).map((g) => g.treeTitle)).toEqual(['A root', 'B root']);
  });

  it('lists a thread not opened yet this session, whose bodies are not loaded', () => {
    const { nodes, project } = fixture();
    const placeholder = { ...nodes, b1: { ...nodes.b1, messages: [], messagesLoaded: false, messageCount: 3 } };
    const groups = collectCrossTreeGroups(placeholder, project, 'tA');
    expect(groups.map((g) => [g.treeTitle, g.nodes.map((n) => n.nodeId)])).toEqual([['B root', ['b1']]]);
    // A blank new chat still has nothing to mention.
    const blank = { ...nodes, b1: { ...nodes.b1, messages: [], messagesLoaded: true, messageCount: 0 } };
    expect(collectCrossTreeGroups(blank, project, 'tA')).toEqual([]);
  });

  it('lists the most recent threads up to the cap, and finds an older one by typing its name', () => {
    const nodes: Record<string, ChatNodeState> = {};
    const chatIds: string[] = [];
    const trees: Tree[] = [];
    for (let i = 0; i < CROSS_TREE_MENTION_CAP + 10; i += 1) {
      const id = `r${i}`;
      nodes[id] = mkNode(id, i === 0 ? 'Ablation study' : `Root ${i}`, 1);
      chatIds.push(id);
      trees.push(mkTree(`t${i}`, id, i));
    }
    const project: Project = { id: 'p1', name: 'P', chatIds, edges: [], createdAt: 1, trees, activeTreeId: null };
    const groups = collectCrossTreeGroups(nodes, project, null);
    const listed = buildAtMentionItems('', [], [], '', groups);
    expect(listed).toHaveLength(CROSS_TREE_MENTION_CAP);
    // Most recently active thread comes first; the oldest one is past the cap.
    expect(listed[0].label).toBe(`Root ${CROSS_TREE_MENTION_CAP + 9}`);
    expect(listed.map((item) => item.label)).not.toContain('Ablation study');
    expect(buildAtMentionItems('ablation', [], [], '', groups).map((item) => item.label)).toEqual(['Ablation study']);
  });
});
