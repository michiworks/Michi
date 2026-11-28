import type { ChatMessage } from '../chatTypes';

/**
 * Which line a user message shows about why its tools ask first (owner,
 * 2026-11-23, Mock v2 A: said once). `start`: the message brought check-in
 * material in (companionTurn.startTaint). `carried`: the first message of a
 * session that read such material on an earlier turn (carriedTaint), after a
 * user message that asked nothing. The messages after it ask for the same
 * reason, so they say nothing.
 */
export type TurnTaintNote = 'start' | 'carried';

const guarded = (message: ChatMessage) => !!(message.companionTurn?.startTaint || message.companionTurn?.carriedTaint);

export function turnTaintNoteAt(messages: readonly ChatMessage[], index: number): TurnTaintNote | null {
  const message = messages[index];
  if (!message || message.role !== 'user') return null;
  if (message.companionTurn?.startTaint) return 'start';
  if (!message.companionTurn?.carriedTaint) return null;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return guarded(messages[i]) ? null : 'carried';
  }
  return 'carried';
}

/** The line's words: what brought the material in, and what follows from it. */
export const TURN_TAINT_LINE: Record<TurnTaintNote, string> = {
  start: 'Check-in material · asks before anything leaves',
  carried: 'Read check-in material earlier · asks before anything leaves',
};
