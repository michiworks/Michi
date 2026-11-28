import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../chatTypes';
import { turnTaintNoteAt } from './turnTaintNote';

const msg = (id: string, role: ChatMessage['role'], companionTurn?: ChatMessage['companionTurn']): ChatMessage =>
  ({ id, role, text: id, toolCalls: [], ...(companionTurn ? { companionTurn } : {}) }) as ChatMessage;

describe('turnTaintNoteAt: why a turn asks first, said once', () => {
  it('names the message that brought the material in, and the first of a session that read it, and none after', () => {
    const messages = [
      msg('u1', 'user', { startTaint: 'checkin' }),
      msg('a1', 'assistant'),
      msg('u2', 'user', { carriedTaint: 'checkin' }),
      msg('u3', 'user'),
      msg('u4', 'user', { carriedTaint: 'collector' }),
      msg('a4', 'assistant'),
      msg('u5', 'user', { carriedTaint: 'collector' }),
      msg('u6', 'user', { startTaint: 'checkin' }),
    ];
    expect(messages.map((_, i) => turnTaintNoteAt(messages, i))).toEqual(['start', null, null, null, 'carried', null, null, 'start']);
  });

  it('says it on a first message that carries it, and never on an assistant reply', () => {
    expect(turnTaintNoteAt([msg('u1', 'user', { carriedTaint: 'checkin' })], 0)).toBe('carried');
    expect(turnTaintNoteAt([msg('a1', 'assistant', { startTaint: 'checkin' })], 0)).toBeNull();
  });
});
