import { useMemo } from 'react';
import { AgentRunStatus, AgentRunWaitingReason, isAgentRunTerminal, isDelegatedSubagentRun, type AgentRunDtoV1 } from 'michi-shared';
import { backendEntityId, serverEntityId } from '../config/backendIdentity';
import type { LocatedAgentResource } from './agentIdentity';
import { useOptionalAgentDomain } from './agentDomain';

/** The Run waits on the person, not on its parent agent. */
export function agentRunNeedsYou(run: AgentRunDtoV1): boolean {
  return run.status === AgentRunStatus.Waiting && run.waitingReason !== null && run.waitingReason !== AgentRunWaitingReason.ParentInput
    && !(run.waitingReason === AgentRunWaitingReason.Permission && isDelegatedSubagentRun(run));
}

interface ParentNodeIdLists {
  running: string[];
  needsYou: string[];
  asksYou: string[];
}

/**
 * The chats (renderer node ids, sorted) whose own Runs have not ended, those
 * whose Runs wait on the person, and of those the ones a Run waits on for an
 * answer rather than an approval. Only a chat's own Runs count, as the
 * Background work drawer lists them (selectConversationAgentRuns): a Run
 * that a Run started speaks through that Run.
 */
function agentRunParentNodeIds(
  runs: Readonly<Record<string, LocatedAgentResource<AgentRunDtoV1>>> | undefined,
): ParentNodeIdLists {
  const running = new Set<string>();
  const needsYou = new Set<string>();
  const asksYou = new Set<string>();
  for (const resource of Object.values(runs ?? {})) {
    const run = resource.value;
    if (run.parentRunId || !run.parentNodeId || isAgentRunTerminal(run.status)) continue;
    // The remote API scopes parentNodeId for the renderer; a backend's own id is scoped here.
    const nodeId = backendEntityId(resource.backendConnectionId, serverEntityId(run.parentNodeId));
    running.add(nodeId);
    if (!agentRunNeedsYou(run)) continue;
    needsYou.add(nodeId);
    if (run.waitingReason !== AgentRunWaitingReason.Permission) asksYou.add(nodeId);
  }
  return { running: [...running].sort(), needsYou: [...needsYou].sort(), asksYou: [...asksYou].sort() };
}

const NONE: ReadonlySet<string> = new Set();
const SEPARATOR = '\u0000';

function setOfKey(key: string): ReadonlySet<string> {
  return key ? new Set(key.split(SEPARATOR)) : NONE;
}

interface AgentRunParentNodeIds {
  /** Chats with a Run of their own that has not ended: their work goes on after their turn. */
  running: ReadonlySet<string>;
  /** Chats with a Run of their own waiting on the person's approval or answer (agentRunNeedsYou). */
  needsYou: ReadonlySet<string>;
  /** The chats of `needsYou` whose Run asks a question or for context, not for an approval. */
  asksYou: ReadonlySet<string>;
}

/**
 * agentRunParentNodeIds of the loaded Runs: each set stays the same until a
 * chat joins or leaves it, so a Run's progress events re-render no row.
 */
export function useAgentRunParentNodeIds(): AgentRunParentNodeIds {
  const runs = useOptionalAgentDomain()?.state.runs;
  const lists = useMemo(() => agentRunParentNodeIds(runs), [runs]);
  const runningKey = lists.running.join(SEPARATOR);
  const needsYouKey = lists.needsYou.join(SEPARATOR);
  const asksYouKey = lists.asksYou.join(SEPARATOR);
  const running = useMemo(() => setOfKey(runningKey), [runningKey]);
  const needsYou = useMemo(() => setOfKey(needsYouKey), [needsYouKey]);
  const asksYou = useMemo(() => setOfKey(asksYouKey), [asksYouKey]);
  return useMemo(() => ({ running, needsYou, asksYou }), [running, needsYou, asksYou]);
}
