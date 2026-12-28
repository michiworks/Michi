import { useMemo } from 'react';
import { useAgentRunParentNodeIds } from '../agentRunParents';
import { useWaitingWorkflowNodeIds } from '../workflowDomain';
import { useServerQuestionNodeIds } from './serverQuestions';

/**
 * The chats that wait on the person with no request of their own turn open,
 * which a thread row marks waiting (nodeAttention's `questions`): a question
 * a backend holds open for them (useServerQuestionNodeIds), an Agent Run of
 * theirs asking for approval or an answer, or a workflow of theirs waiting on
 * an approval, which the pane asks for in the same place (owner 2026-12-24).
 * The same Set until a chat joins or leaves it.
 */
export function useWaitingOnYouNodeIds(): ReadonlySet<string> {
  const questions = useServerQuestionNodeIds();
  const runs = useAgentRunParentNodeIds().needsYou;
  const workflows = useWaitingWorkflowNodeIds();
  return useMemo(() => {
    const some = [questions, runs, workflows].filter((ids) => ids.size > 0);
    return some.length > 1 ? new Set(some.flatMap((ids) => [...ids])) : some[0] ?? questions;
  }, [questions, runs, workflows]);
}
