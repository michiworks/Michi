import { createContext, useContext } from 'react';

/**
 * The fence language, shared's ANSWER_UI_FENCE_LANGUAGE (AnswerUiBlock.test
 * holds them equal): MarkdownContent reads it from here so it does not load
 * the shared package's index.
 */
export const ANSWER_UI_FENCE = 'ui';

/**
 * Which answer text a ```ui fence is in: the message, its run and its text
 * segment. With the fence's character offset in that text it names the
 * program, so the program and its state outlive the switch from the live
 * streaming view to the finished one, which mounts a new tree.
 */
export const AnswerUiScopeContext = createContext<string | null>(null);

/** Where the Markdown being rendered starts in its segment's text (a streaming block's start). */
export const AnswerUiTextOffsetContext = createContext(0);

function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** The program's name for a fence at `offset` in the rendered Markdown. Without a scope, its opening text names it. */
export function useAnswerUiProgramKey(offset: number | undefined, source: string): string {
  const scope = useContext(AnswerUiScopeContext);
  const base = useContext(AnswerUiTextOffsetContext);
  if (scope && offset !== undefined) return `${scope}@${base + offset}`;
  return `anon:${hash(source.slice(0, 120))}`;
}
