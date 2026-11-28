import { useMemo } from 'react';
import { useAgentRunParentNodeIds } from '../agentRunParents';
import { useServerQuestionNodeIds } from './serverQuestions';

/**
 * The chats that wait on the person with no request of their own turn open,
 * which a thread row marks waiting (nodeAttention's `questions`): a question
 * a backend holds open for them (useServerQuestionNodeIds), or an Agent Run
 * of theirs asking for approval or an answer. The same Set until a chat
 * joins or leaves it.
 */
export function useWaitingOnYouNodeIds(): ReadonlySet<string> {
  const questions = useServerQuestionNodeIds();
  const runs = useAgentRunParentNodeIds().needsYou;
  return useMemo(() => {
    if (runs.size === 0) return questions;
    if (questions.size === 0) return runs;
    return new Set([...questions, ...runs]);
  }, [questions, runs]);
}
