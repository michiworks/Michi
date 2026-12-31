import { useCallback, useState } from 'react';
import { dismissWorkFailure, getWorkStore, workActions, type WorkResult } from '../../../../state/bots/workStore';
import { useUnsent } from '../../../../state/unsent';
import type { BotMessage } from './BotComposer';
import type { HeardWord } from './taskPageText';
import type { DecisionAnswer } from './taskStepsView';

/** Speaking to a task and answering its questions: the same from its page and from its card in the conversation. */

/** Where the words for a task stay unsent (BotComposer `nodeId`), wherever they were typed. */
export const taskDraftKey = (topTaskId: string) => `task:${topTaskId}`;

/** What BotComposer keeps its unsent words under. */
export const BOT_DRAFT = 'bot-draft';
const NO_WORDS = { value: '' };

/** Whether the composer of a conversation or a task holds words or files that were not sent. */
export function useHoldsWords(nodeId: string | undefined): boolean {
  const [{ value }] = useUnsent<{ value: string }>(nodeId, BOT_DRAFT, () => NO_WORDS);
  const [files] = useUnsent<readonly unknown[]>(nodeId, 'attachments', () => []);
  return !!value.trim() || files.length > 0;
}

/** Why it did not go through. Whoever asks says it, so the store need not keep it. */
export function reasonOf(result: WorkResult<unknown>, action: string, target: string): string | null {
  if (result.ok) return null;
  for (const failure of getWorkStore().failures) if (failure.action === action && failure.target === target) dismissWorkFailure(failure.id);
  return result.error;
}

/** For a card that shows itself why it failed. */
export const orThrow = (result: WorkResult<unknown>): void => { if (!result.ok) throw new Error(result.error); };

/** Rejects with the reason; DecisionCard shows it. */
export async function answerQuestion(decisionId: string, given: DecisionAnswer): Promise<void> {
  const result = await workActions.answer(decisionId, given.option !== undefined ? { option: given.option } : { text: given.text ?? '' });
  const reason = reasonOf(result, 'answer', decisionId);
  if (reason) throw new Error(reason);
}

/** Words said here, and the question they were typed under. */
export interface SaidHere extends HeardWord { decisionId?: string }

let saidSeq = 0;

/** What was said here since this opened. `onProblem`: why the last words did not go, null once new ones are on their way. */
export function useSaying(onProblem: (reason: string | null) => void) {
  const [heard, setHeard] = useState<readonly SaidHere[]>([]);
  const say = useCallback(async (taskId: string, { text, attachments }: BotMessage, decisionId?: string): Promise<boolean> => {
    const files = attachments.map(({ name, absPath }) => ({ name, absPath }));
    const id = `said-${++saidSeq}`;
    onProblem(null);
    setHeard((was) => [...was, { id, text, at: Date.now(), how: null, attachments: files, decisionId }]);
    const result = await workActions.say(taskId, { text, ...(decisionId && { decisionId }), ...(files.length > 0 && { attachments: files }) });
    if (result.ok) {
      setHeard((was) => was.map((word) => (word.id === id ? { ...word, how: result.value } : word)));
      return true;
    }
    setHeard((was) => was.filter((word) => word.id !== id));
    onProblem(reasonOf(result, 'say', taskId));
    return false;
  }, [onProblem]);
  return { heard, say };
}
