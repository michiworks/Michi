import React, { createContext, useMemo } from 'react';
import type { SubagentInfo } from '../../../state/chatTypes';
import { useSubagentToneCounts } from '../backgroundWork/useConversationSubagent';
import { rosterAllDone } from './subagentPresentation';

const NONE: ReadonlySet<string> = new Set();
const NO_AGENTS: readonly SubagentInfo[] = [];

/** The agents (session ids) the conversation's card shows now: the transcript draws no line for them. */
export const AtWorkAgentsContext = createContext<ReadonlySet<string>>(NONE);

/** Whether the card stands on these agents: until every one is Done. */
export function useRosterStands(nodeId: string | null, roster: readonly SubagentInfo[] | undefined): boolean {
  const counts = useSubagentToneCounts(nodeId, roster ?? NO_AGENTS);
  return !!roster?.length && !rosterAllDone(counts);
}

/** Tells a conversation's messages which agents its card (AtWorkCard) shows. The set changes only when they do, never per chunk. */
export function AtWorkAgents({ nodeId, roster, children }: {
  nodeId: string;
  /** The agents of the card this conversation draws, if it draws one. */
  roster?: readonly SubagentInfo[];
  children: React.ReactNode;
}) {
  const stands = useRosterStands(nodeId, roster);
  const ids = stands && roster ? roster.map((agent) => agent.sessionId).join('\n') : '';
  const shown = useMemo(() => (ids ? new Set(ids.split('\n')) : NONE), [ids]);
  return <AtWorkAgentsContext.Provider value={shown}>{children}</AtWorkAgentsContext.Provider>;
}
