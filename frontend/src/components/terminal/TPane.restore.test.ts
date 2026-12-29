import { describe, it, expect } from 'vitest';
import { firstUnreadTurn, resolvePaneRestore, unreadBoundary, type PaneScrollEntry } from './usePaneTranscriptScroll';
import type { ChatMessage, ChatNodeState } from '../../state/chatTypes';

const entry = (over: Partial<PaneScrollEntry> = {}): PaneScrollEntry => ({
  anchorId: 'm2',
  offset: -40,
  atBottom: false,
  lastSeen: 1000,
  ...over,
});

const msgs = [
  { id: 'm1', createdAt: 500 },
  { id: 'm2', createdAt: 800 },
  { id: 'm3', createdAt: 1000 },
];

describe('resolvePaneRestore', () => {
  it('messages without createdAt are never unseen', () => {
    const legacyMsgs = [{ id: 'm1' }, { id: 'm2' }];
    const got = resolvePaneRestore(entry({ atBottom: true }), legacyMsgs);
    expect(got?.kind).toBe('bottom');
  });

  it('a pane left mid-history reopens at its saved anchor and offset', () => {
    expect(resolvePaneRestore(entry(), msgs)).toEqual({ kind: 'anchor', anchorId: 'm2', offset: -40 });
  });

  it('keeps a block anchor while accepting older message-only cache entries', () => {
    expect(resolvePaneRestore(entry({ block: { fromEnd: 2, top: -18 } }), msgs)).toEqual({
      kind: 'anchor', anchorId: 'm2', offset: -40, block: { fromEnd: 2, top: -18 },
    });
  });

  it('a stale local timestamp does not override the saved reading position', () => {
    const got = resolvePaneRestore(entry(), [...msgs, { id: 'm4', createdAt: 1200 }]);
    expect(got).toEqual({ kind: 'anchor', anchorId: 'm2', offset: -40 });
  });

  it('a place on an older page opens on the first loaded message until that page is read', () => {
    const saved = entry({ anchorId: 'older', block: { fromEnd: 2, top: -18 } });
    expect(resolvePaneRestore(saved, msgs, true)).toMatchObject({
      kind: 'anchor', anchorId: 'm1', past: { kind: 'anchor', anchorId: 'older', offset: -40, block: { fromEnd: 2, top: -18 } },
    });
    expect(resolvePaneRestore(entry(), msgs, true)).toEqual({ kind: 'anchor', anchorId: 'm2', offset: -40 });
  });

  it('a pane left at the bottom, or whose anchor is gone, opens at the bottom', () => {
    expect(resolvePaneRestore(entry({ atBottom: true }), msgs)?.kind).toBe('bottom');
    expect(resolvePaneRestore(entry({ anchorId: 'deleted' }), msgs)?.kind).toBe('bottom');
    expect(resolvePaneRestore(undefined, msgs)?.kind).toBe('bottom');
  });
});

// With server completion facts, unread is the server's count of replies the
// reader has not seen: the pane opens on the first of them, at its question.
const user = (id: string): ChatMessage => ({ id, role: 'user', text: `Question ${id}`, toolCalls: [] });
const reply = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role: 'assistant', text: '', toolCalls: [], blocks: [{ id: `b-${id}`, kind: 'answer', rawText: `Answer ${id}` }], ...over,
});
const turns = [user('u1'), reply('a1'), user('u2'), reply('a2'), user('u3'), reply('a3')];

describe('firstUnreadTurn', () => {
  it('counts back the unread replies and opens on the question of the first', () => {
    expect(firstUnreadTurn(turns, 1, false)).toEqual({ openerId: 'u3', replyId: 'a3' });
    expect(firstUnreadTurn(turns, 2, false)).toEqual({ openerId: 'u2', replyId: 'a2' });
    expect(firstUnreadTurn(turns, 0, false)).toBeNull();
  });

  it('skips a reply still streaming and one that left nothing to read', () => {
    const live = [...turns, user('u4'), reply('a4', { streaming: true })];
    expect(firstUnreadTurn(live, 1, false)).toEqual({ openerId: 'u3', replyId: 'a3' });
    const empty = [...turns.slice(0, 4), user('u3'), reply('a3', { blocks: [] })];
    expect(firstUnreadTurn(empty, 1, false)).toEqual({ openerId: 'u2', replyId: 'a2' });
  });

  it('opens on a page that is unread all through when older history is still to load', () => {
    expect(firstUnreadTurn(turns.slice(2), 3, true)).toEqual({ openerId: 'u2', replyId: 'u2', pastPage: true });
    // Fully loaded, the oldest counted reply is the nearest.
    expect(firstUnreadTurn(turns, 5, false)).toEqual({ openerId: 'u1', replyId: 'a1' });
  });

  it('a reply no question opens is its own opener', () => {
    expect(firstUnreadTurn([reply('a1'), reply('a2')], 1, false)).toEqual({ openerId: 'a2', replyId: 'a2' });
  });
});

describe('unreadBoundary', () => {
  // An Agent Run wake's prompt is Michi's message, which the list leaves out.
  const wake = (id: string, createdAt?: number): ChatMessage => ({
    ...user(id), text: 'Background Agent work reached its Watch condition.', agentRunWake: { kind: 'end', runIds: ['run-1'] }, createdAt,
  });
  const node = (messages: ChatMessage[]) => ({
    nodeId: 'n', kind: 'chat', chatId: null, projectId: 'p', status: 'idle', followUps: [], messagesLoaded: true, messages,
  }) as ChatNodeState;

  it('starts at the woken reply, not at the wake prompt before it', () => {
    const messages = [user('u1'), reply('a1'), wake('w1'), reply('a2')];
    expect(unreadBoundary(node(messages), { replies: 1 })).toEqual({ firstId: 'a2', pastPage: undefined });
    const timed = messages.map((message, k) => ({ ...message, createdAt: k + 1 }));
    expect(unreadBoundary(node(timed), { viewedAt: 2, replies: 1 })).toEqual({ firstId: 'a2', pastPage: false });
  });

  it('starts at the reply a steer new since the view shows inside', () => {
    // u2's reply had started (block at 4) before s1 was steered into it at 5: the reply shows s1 inside.
    const steered = { ...user('s1'), steered: true, createdAt: 5 };
    const answer = { ...reply('a2'), createdAt: 3, blocks: [{ id: 'b', kind: 'answer', rawText: 'Working', startedAt: 4 }] } as ChatMessage;
    const messages = [{ ...user('u1'), createdAt: 1 }, { ...reply('a1'), createdAt: 2 }, { ...user('u2'), createdAt: 3 }, steered, answer];
    expect(unreadBoundary(node(messages), { viewedAt: 4.5, replies: 1 })).toEqual({ firstId: 'a2', pastPage: false });
  });

  it('puts a reply completed since the visit before a newer message boundary', () => {
    const messages = [
      { ...user('u1'), createdAt: 1 }, { ...reply('a1'), createdAt: 2 },
      { ...user('u2'), createdAt: 3 }, { ...reply('a2'), createdAt: 4 },
      { ...user('u3'), createdAt: 6 }, { ...reply('a3'), createdAt: 7 },
    ];
    expect(unreadBoundary(node(messages), { viewedAt: 5, replies: 2 })).toEqual({ firstId: 'a2', pastPage: false });
    expect(unreadBoundary(node(messages), { viewedAt: 5, replies: 1 })).toEqual({ firstId: 'u3', pastPage: false });
  });

  it('continues loading older history when the counted boundary is before the loaded page', () => {
    const partial = { ...node([{ ...user('u2'), createdAt: 3 }, { ...reply('a2'), createdAt: 6 }]), historyBefore: { seq: 3, id: 'u2' } };
    expect(unreadBoundary(partial, { viewedAt: 5, replies: 2 })).toEqual({ firstId: 'u2', pastPage: true });
  });

  it('has no boundary while the wake prompt is all that is new', () => {
    const messages = [{ ...user('u1'), createdAt: 1 }, { ...reply('a1'), createdAt: 2 }, wake('w1', 3)];
    expect(unreadBoundary(node(messages), { viewedAt: 2, replies: 0 })).toBeUndefined();
  });
});
