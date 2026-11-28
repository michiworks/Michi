/**
 * What the user message of an Agent Run wake turn records
 * (`DurableMessageMetadata.agentRunWake`): Michi woke the Parent chat because
 * the Runs a Watch held ended (`end`), or because one of them stopped to ask
 * a question (`question`). The message's text is the prompt the agent got,
 * so Resume can carry an interrupted wake turn on; windows draw it as one
 * line with the text a click away. It is Michi's message, never the
 * person's (pages/chatBlocks.ts CHAT_SENT_BY_MICHI_KEYS).
 */

export type AgentRunWakeKind = 'end' | 'question';

export interface AgentRunWakeSource {
  kind: AgentRunWakeKind;
  /** The Runs the wake is about: the Watch's members, or the Run that asks. */
  runIds: string[];
}

/** At most this many Run ids are kept: a Watch's members are bounded far below it. */
const MAX_RUN_IDS = 100;

export function parseAgentRunWakeSource(value: unknown): AgentRunWakeSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { kind, runIds } = value as Record<string, unknown>;
  if (kind !== 'end' && kind !== 'question') return undefined;
  if (!Array.isArray(runIds)) return undefined;
  const ids = runIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, MAX_RUN_IDS);
  return { kind, runIds: ids };
}
