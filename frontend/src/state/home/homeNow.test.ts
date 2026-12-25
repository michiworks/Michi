import { describe, expect, it } from 'vitest';
import type { ChatNodeState, Project } from '../chatTypes';
import { countUnread } from '../sidebarSelectors';
import { HOME_NOW_ROWS, selectHomeSinceYouLeft, selectHomeStillGoing } from './homeNow';

const node = (id: string, extra: Partial<ChatNodeState> = {}): ChatNodeState =>
  ({ nodeId: id, chatId: null, projectId: 'p1', kind: 'chat', title: id, messages: [], followUps: [], status: 'idle', ...extra }) as ChatNodeState;
const unread = (at: number, extra: Partial<ChatNodeState> = {}): Partial<ChatNodeState> => ({ completionSeq: 2, seenCompletionSeq: 1, lastCompletedAt: at, ...extra });

const projects = (): Project[] => [
  { id: 'p1', name: 'Michi', createdAt: 0, activeTreeId: 't1', chatIds: [],
    edges: [{ id: 'e1', source: 'a', target: 'a2', kind: 'branch' }],
    trees: [
      { id: 't1', name: 'Fix pane focus', rootNodeId: 'a', createdAt: 0, lastActiveAt: 40 },
      { id: 't2', rootNodeId: 'b', createdAt: 0, lastActiveAt: 30 },
      { id: 't3', rootNodeId: 'tmp', createdAt: 0, lastActiveAt: 20 },
      { id: 't4', rootNodeId: 'bot', createdAt: 0, lastActiveAt: 10 },
      { id: 't5', rootNodeId: 'job', createdAt: 0, lastActiveAt: 5 },
      { id: 't6', rootNodeId: 'old', createdAt: 0, lastActiveAt: 4, archivedAt: 9 },
    ] },
  { id: 'gone', name: 'Archived', createdAt: 0, archivedAt: 1, activeTreeId: 'g1', chatIds: [], edges: [],
    trees: [{ id: 'g1', rootNodeId: 'g', createdAt: 0, lastActiveAt: 1 }] },
] as unknown as Project[];

const nodes = (): Record<string, ChatNodeState> => ({
  a: node('a', unread(100, { branchOverviewEntries: [{ at: 1, text: 'Found the bug. Then looked at v1.2 of the fix.' }] })),
  a2: node('a2', unread(300, { title: 'Reload check', branchOverviewEntries: [{ at: 2, text: 'An older line.' }, { at: 5, text: '修好了。还剩一个测试。' }] })),
  b: node('b', unread(200, { title: 'Draft the change' })),
  tmp: node('tmp', unread(400, { temporary: true })),
  bot: node('bot', unread(500, { botId: 'bot-1' } as Partial<ChatNodeState>)),
  job: node('job', unread(600, { origin: 'scheduled', originJobId: 'job-1' } as Partial<ChatNodeState>)),
  old: node('old', unread(700)),
  g: node('g', unread(800)),
});

describe('selectHomeSinceYouLeft', () => {
  it('lists the person’s unread conversations and branches, newest first, each with its agent’s first sentence', () => {
    const { rows, total } = selectHomeSinceYouLeft(projects(), nodes(), null);
    expect(rows.map((row) => [row.nodeId, row.treeId, row.title, row.result, row.at])).toEqual([
      ['a2', 't1', 'Reload check', '修好了。', 300],
      ['b', 't2', 'Draft the change', null, 200],
      // A thread's root reads by the thread's name.
      ['a', 't1', 'Fix pane focus', 'Found the bug.', 100],
    ]);
    expect(total).toBe(3);
  });

  it('is what Recent counts unread, less the Scheduled rows and temporary chats', () => {
    const store = nodes();
    // Recent's count: a, a2, b and the temporary chat as conversations, plus one for the job's row; no Bot, archive or archived workspace.
    expect(countUnread(projects(), store, null, null)).toBe(5);
    expect(selectHomeSinceYouLeft(projects(), store, null).total).toBe(3);
    // The focused conversation is read in both.
    expect(countUnread(projects(), store, 'b', null)).toBe(4);
    expect(selectHomeSinceYouLeft(projects(), store, 'b').rows.map((row) => row.nodeId)).toEqual(['a2', 'a']);
  });

  it('has nothing to list once everything is read', () => {
    const store = Object.fromEntries(Object.entries(nodes()).map(([id, n]) => [id, { ...n, seenCompletionSeq: 2 }]));
    expect(selectHomeSinceYouLeft(projects(), store, null)).toEqual({ rows: [], total: 0 });
  });
});

describe('selectHomeStillGoing', () => {
  it('lists the person’s running conversations, newest first, at most three, and none that waits on the person', () => {
    const store = nodes();
    for (const [id, startedAt] of [['a', 10], ['a2', 40], ['b', 30], ['tmp', 50], ['bot', 60], ['job', 70]] as const) {
      store[id] = { ...store[id], status: 'streaming', streamingStartedAt: startedAt };
    }
    expect(selectHomeStillGoing(projects(), store, new Set()).map((row) => row.nodeId)).toEqual(['a2', 'b', 'a']);
    expect(selectHomeStillGoing(projects(), store, new Set(['a2'])).map((row) => row.nodeId)).toEqual(['b', 'a']);
    store.b = { ...store.b, pendingPermission: { requestId: 1, title: 'Bash', options: [] } } as ChatNodeState;
    expect(selectHomeStillGoing(projects(), store, new Set(['a2'])).map((row) => row.nodeId)).toEqual(['a']);
    expect(HOME_NOW_ROWS).toBe(3);
  });
});
