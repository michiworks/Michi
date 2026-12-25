import { useCallback, useRef, useState } from 'react';
import type { AgentRunDtoV1, AgentRunInteractionDtoV1, JsonValue } from 'michi-shared';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import { useOptionalChatActions } from '../../../state/chatStore';
import { serverEntityId } from '../../../config/backendIdentity';
import { respondAgentRunInteraction } from '../../../services/api';
import { createAgentRunActionOperationId, openAgentRunAsChat } from '../../../services/api/agentRunActions';
import { runIdentity, type LocatedAgentRun } from './agentRunSelectors';

/** What the person can do with a Run, wherever it shows: stop it, open it as a chat, answer what it asks. */

export interface RunActionError { headline: string; detail: string }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useStopRun(resource: LocatedAgentRun | undefined): { stop: () => void; stopping: boolean; error: RunActionError | null } {
  const domain = useOptionalAgentDomain();
  const [error, setError] = useState<RunActionError | null>(null);
  const stopping = !!resource && !!domain?.state.optimisticCancel[agentResourceKey(runIdentity(resource))];
  const stop = () => {
    if (!domain || !resource || stopping) return;
    const run = resource.value;
    setError(null);
    domain.cancel({ identity: runIdentity(resource), workspaceId: run.workspaceId, parentNodeId: run.parentNodeId }, { version: 1, expectedAttemptId: run.activeAttemptId, reason: null })
      .catch((reason: unknown) => setError({ headline: 'Couldn’t confirm the stop', detail: errorText(reason) }));
  };
  return { stop, stopping, error };
}

/**
 * Open as chat: the Run becomes a chat, which then shows. The backend has just made it, so this window
 * reads it before it can show it. `onOpened` runs once it does (the drawer closes).
 */
export function useOpenRunAsChat(resource: LocatedAgentRun | undefined, onOpened?: () => void): { open: () => void; opening: boolean; error: RunActionError | null } {
  const chat = useOptionalChatActions();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<RunActionError | null>(null);
  // One key per attempt until it succeeds, so a retry after a lost reply opens the same chat.
  const operation = useRef(createAgentRunActionOperationId());
  const open = () => {
    if (!resource || opening) return;
    const identity = runIdentity(resource);
    setOpening(true); setError(null);
    openAgentRunAsChat(identity, resource.value.workspaceId, operation.current).then(async (result) => {
      operation.current = createAgentRunActionOperationId();
      const ofServer = (id: string) => serverEntityId(id, identity.backendConnectionId);
      if (!await chat?.revealBackendNode(resource.value.workspaceId, ofServer(result.nodeId), ofServer(result.treeId))) throw new Error('The chat was made, but this window couldn’t load it');
      onOpened?.();
    }).catch((reason: unknown) => setError({ headline: 'Couldn’t open it as a chat', detail: errorText(reason) })).finally(() => setOpening(false));
  };
  return { open, opening, error };
}

/** The requests a Run waits on the person for, oldest first. */
export function pendingAsks(run: AgentRunDtoV1, interactions: readonly AgentRunInteractionDtoV1[]): readonly AgentRunInteractionDtoV1[] {
  return agentRunNeedsYou(run) ? interactions.filter((item) => item.status === 'pending' && item.kind === run.waitingReason) : [];
}

/** Answers a Run's request, then reads the Run again. */
export function useAnswerRun(resource: LocatedAgentRun, refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const respond = useCallback((interaction: AgentRunInteractionDtoV1, response: JsonValue) => {
    if (busy) return;
    setBusy(true); setError(null);
    const target = { identity: runIdentity(resource), workspaceId: resource.value.workspaceId, parentNodeId: resource.value.parentNodeId };
    respondAgentRunInteraction(target, interaction.id, { version: 1, response })
      .then(() => refresh())
      .catch((reason: unknown) => setError(`Couldn’t confirm the answer: ${errorText(reason)}`))
      .finally(() => setBusy(false));
  }, [busy, resource, refresh]);
  return { respond, busy, error };
}

