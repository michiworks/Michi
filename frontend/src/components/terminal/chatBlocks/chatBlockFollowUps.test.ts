import { describe, expect, it } from 'vitest';
import { CHAT_SENT_BY_MICHI_KEYS } from 'michi-shared';
import type { ChatMessage, ChatNodeState } from '../../../state/chatTypes';
import { NO_FOLLOW_UPS, answeredInChat, chatBlockFollowUps, sameChatBlockFollowUps } from './chatBlockFollowUps';

const showsBlocks = (id: string): ChatMessage => ({
  id, role: 'assistant', text: '', toolCalls: [], streaming: false,
  blocks: [{ id: `${id}-b-0`, kind: 'blocks', blocks: [], fallbackText: '' }],
});
const says = (id: string): ChatMessage => ({ id, role: 'assistant', text: 'ok', toolCalls: [], streaming: false, blocks: [{ id: `${id}-b-0`, kind: 'answer', rawText: 'ok' }] });
const user = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: 'user', text: id, toolCalls: [], ...extra });
const answers = (id: string, messageId: string, blockId: string): ChatMessage => user(id, { blockAnswer: { messageId, blockId, title: blockId } });
const node = (messages: ChatMessage[], extra: Partial<ChatNodeState> = {}) => ({ messages, status: 'idle', ...extra }) as unknown as ChatNodeState;

describe('chatBlockFollowUps', () => {
  it('counts, for each reply that showed blocks, the user messages after it', () => {
    const follow = chatBlockFollowUps(node([
      user('u1'), showsBlocks('a1'),
      answers('u2', 'a1', 'form'), says('a2'),
      user('u3'), showsBlocks('a3'),
    ]));
    expect([...follow.replies.keys()].sort()).toEqual(['a1', 'a3']);
    expect(follow.replies.get('a1')?.usersAfter).toBe(2);
    expect(follow.replies.get('a3')?.usersAfter).toBe(0);
    expect(follow.streaming).toBe(false);
  });

  it('names the first message the person wrote after each reply, which a card answered in the chat links to', () => {
    const follow = chatBlockFollowUps(node([
      user('u1'), showsBlocks('a1'),
      user('u2'), says('a2'), user('u3'), showsBlocks('a3'), says('a4'),
    ]));
    expect(follow.replies.get('a1')?.firstAfterId).toBe('u2');
    expect(follow.replies.get('a3')?.firstAfterId).toBeUndefined();
  });

  it('takes a message the person wrote after a reply as answering its open cards in the chat, not one Michi sent, as the backend does', () => {
    const reply = (after: ChatMessage[]) => chatBlockFollowUps(node([showsBlocks('a1'), ...after])).replies.get('a1');
    // An answer to one of its cards, or a message the person wrote: each ends the wait.
    for (const after of [[answers('u1', 'a1', 'form')], [user('u1')], [user('u1', { quotedText: 'Plan it' })]]) {
      expect(answeredInChat(reply(after))).toBe(true);
    }
    // One of each kind Michi sends (CHAT_SENT_BY_MICHI_KEYS, the backend's list too: chatBlockWait.test.ts) does not.
    const sent: Record<(typeof CHAT_SENT_BY_MICHI_KEYS)[number], unknown> = {
      autoContinue: { n: 1, of: 3, reason: 'max_turn_requests', fromTurnId: 't0' },
      companionSend: { runId: 'run-1', via: 'checkin' },
      threadMessage: { fromNodeId: 'n2', fromTitle: 'Other', kind: 'reply', hop: 1 },
      scheduledJobId: 'job-1',
      agentRunWake: { kind: 'end', runIds: ['run-1'] },
      crWake: { cr: 'CR-123456', events: ['comment'] },
    };
    for (const key of CHAT_SENT_BY_MICHI_KEYS) {
      expect(answeredInChat(reply([user('u1', { [key]: sent[key] } as Partial<ChatMessage>)])), key).toBe(false);
    }
    // A reply after it is not a message from the person.
    expect(answeredInChat(reply([says('a2')]))).toBe(false);
    expect(answeredInChat(reply([]))).toBe(false);
    expect(answeredInChat(undefined)).toBe(false);
  });

  it('notes answers waiting in the queue and whether the thread is answering', () => {
    const follow = chatBlockFollowUps(node([user('u1'), showsBlocks('a1')], {
      status: 'streaming',
      pendingQueued: [{ id: 'q1', value: 'x', mentions: [], attachments: [], queuedAt: 1, blockAnswer: { messageId: 'a1', blockId: 'poll', title: 'Day?' } }],
    }));
    expect([...follow.replies.get('a1')!.queued]).toEqual(['poll']);
    expect(follow.streaming).toBe(true);
  });

  it('has nothing to say about a thread without blocks, or no thread', () => {
    expect(chatBlockFollowUps(undefined)).toBe(NO_FOLLOW_UPS);
    expect(chatBlockFollowUps(node([user('u1'), says('a1')]))).toBe(NO_FOLLOW_UPS);
  });

  it('compares by what it says, so a re-run that finds the same keeps the pane’s host as it is', () => {
    const messages = [user('u1'), showsBlocks('a1'), answers('u2', 'a1', 'form'), user('u3')];
    const a = chatBlockFollowUps(node(messages));
    expect(sameChatBlockFollowUps(a, chatBlockFollowUps(node([...messages])))).toBe(true);
    expect(sameChatBlockFollowUps(a, chatBlockFollowUps(node([...messages, user('u4')])))).toBe(false);
    expect(sameChatBlockFollowUps(a, chatBlockFollowUps(node(messages, { status: 'streaming' })))).toBe(false);
  });
});
