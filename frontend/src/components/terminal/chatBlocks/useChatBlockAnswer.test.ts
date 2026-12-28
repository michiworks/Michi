import { describe, expect, it } from 'vitest';
import type { BlockSubmission } from 'michi-shared';
import type { ReplyFollowUps } from './chatBlockFollowUps';
import { SEND_GRACE_MS, chatCardPhase, isSkippedSubmission, sendGraceEnd, type CardLocal, type CardPhaseInput } from './useChatBlockAnswer';

const NOW = Date.UTC(2026, 10, 16, 12);
const IDLE: CardLocal = { busy: null, sent: null, unsent: false, skipped: false, error: null };
const stored = (extra: Partial<BlockSubmission> = {}): BlockSubmission => ({ blockId: 'poll', signature: 's', value: [1], text: 'For “Day?” I pick: Mon', submittedAt: NOW - 10 * 60_000, ...extra });
const reply = (extra: Partial<ReplyFollowUps> = {}): ReplyFollowUps => ({ usersAfter: 0, queued: new Set(), ...extra });
const input = (): CardPhaseInput => ({
  stored: undefined, local: IDLE, canSend: true, loading: false, reply: reply(), blockId: 'poll', streaming: false, now: NOW,
});
const phase = (extra: Partial<CardPhaseInput>) => chatCardPhase({ ...input(), ...extra });

describe('chatCardPhase', () => {
  it('waits for an answer where the thread takes one, and previews it where it does not', () => {
    expect(phase({})).toBe('waiting');
    expect(phase({ canSend: false })).toBe('preview');
    // While a press stores and sends, the card keeps its controls (busy).
    expect(phase({ local: { ...IDLE, busy: 'submit' } })).toBe('waiting');
    expect(phase({ local: { ...IDLE, busy: 'skip' } })).toBe('waiting');
  });

  it('shows a stored answer as answered, and a stored skip as skipped', () => {
    expect(phase({ stored: stored(), reply: reply({ usersAfter: 1 }) })).toBe('submitted');
    const skip = stored({ value: null, text: '' });
    expect(isSkippedSubmission(skip)).toBe(true);
    expect(phase({ stored: skip })).toBe('skipped');
    expect(phase({ local: { ...IDLE, skipped: true } })).toBe('skipped');
    // Sent unstored (a host that keeps no submissions): answered for this window.
    expect(phase({ local: { ...IDLE, sent: { value: [0], at: NOW } } })).toBe('submitted');
  });

  it('offers to send again an answer that was stored but did not go out', () => {
    expect(phase({ stored: stored(), local: { ...IDLE, unsent: true } })).toBe('send-failed');
    // Sent again from here: answered.
    expect(phase({ stored: stored(), local: { ...IDLE, unsent: false, sent: { value: [1], at: NOW } } })).toBe('submitted');
    // After a reload: no message carries it, nothing waits in the queue, the thread is idle.
    expect(phase({ stored: stored() })).toBe('send-failed');
    // ...but never in a thread that cannot answer, nor where it stopped taking answers while this one was stored.
    expect(phase({ stored: stored(), canSend: false })).toBe('submitted');
    expect(phase({ stored: stored(), canSend: false, local: { ...IDLE, unsent: true } })).toBe('submitted');
  });

  it('says when to look again: when the grace alone keeps a stored answer from Send again', () => {
    const fresh = stored({ submittedAt: NOW - 1_000 });
    const end = fresh.submittedAt + SEND_GRACE_MS;
    expect(sendGraceEnd({ ...input(), stored: fresh })).toBe(end);
    // Anything else saying it is on its way, or nothing to offer, needs no second look.
    for (const extra of [{ reply: reply({ usersAfter: 1 }) }, { streaming: true }, { canSend: false }, { reply: undefined },
      { local: { ...IDLE, sent: { value: [1], at: NOW } } }]) {
      expect(sendGraceEnd({ ...input(), stored: fresh, ...extra })).toBeNull();
    }
    expect(sendGraceEnd({ ...input(), stored: stored() })).toBeNull();
    expect(sendGraceEnd(input())).toBeNull();
  });

  it('takes a stored answer as on its way while anything says it might be', () => {
    expect(phase({ stored: stored(), reply: reply({ usersAfter: 1 }) })).toBe('submitted');
    expect(phase({ stored: stored(), reply: reply({ queued: new Set(['poll']) }) })).toBe('submitted');
    expect(phase({ stored: stored(), streaming: true })).toBe('submitted');
    // Another window may be sending one it just stored.
    expect(phase({ stored: stored({ submittedAt: NOW - SEND_GRACE_MS + 1_000 }) })).toBe('submitted');
    // A host that says nothing about what followed.
    expect(phase({ stored: stored(), reply: undefined })).toBe('submitted');
  });

  it('collapses an unanswered card once the person writes after its reply, after its stored answers have loaded', () => {
    const past = reply({ usersAfter: 1 });
    expect(phase({ reply: past })).toBe('answered-in-chat');
    expect(phase({ reply: past, canSend: false })).toBe('answered-in-chat');
    expect(phase({ reply: past, loading: true })).toBe('pending');
    // Any stored submission answers it instead, a skip included.
    expect(phase({ reply: past, stored: stored() })).toBe('submitted');
    expect(phase({ reply: past, stored: stored({ value: null, text: '' }) })).toBe('skipped');
    // What this window just sent stays its receipt.
    expect(phase({ reply: past, local: { ...IDLE, sent: { value: [0], at: NOW } } })).toBe('submitted');
  });
});
