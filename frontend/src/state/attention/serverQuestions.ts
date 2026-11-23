import { useSyncExternalStore } from 'react';
import { onServerAttentionFrame, serverQuestionNodeIds } from '../../services/serverAttentionStore';

const subscribe = (onChange: () => void) => onServerAttentionFrame(onChange);

/**
 * The chat nodes a backend holds a question open for (serverQuestionNodeIds):
 * read again after every attention frame, the same Set until a question
 * comes or goes, so a row re-renders only then.
 */
export function useServerQuestionNodeIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, serverQuestionNodeIds, serverQuestionNodeIds);
}
