import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AgentRunWaitingReason } from 'michi-shared';
import type { AgentRunInteractionDtoV1, JsonValue, PermissionOption } from 'michi-shared';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import { backendEntityId } from '../../../config/backendIdentity';
import { respondAgentRunInteraction } from '../../../services/api';
import { requestWords } from './AgentRunInteractions';
import { runIdentity, type LocatedAgentRun } from './agentRunSelectors';

/**
 * The approvals a conversation's Agent Runs wait on, where the pane shows a
 * native subagent's prompt (its permission slot), and their one answer path:
 * the slot and the Needs you notice answer them the same way.
 */

/** A Run's request offers these: one answer, never a standing rule. */
export const RUN_PERMISSION_OPTIONS: readonly PermissionOption[] = [
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
];

/** Answers a Run's permission request with one of RUN_PERMISSION_OPTIONS. */
export function answerAgentRunPermission(resource: LocatedAgentRun, interactionId: string, optionId: string): Promise<void> {
  const decision = optionId === 'allow' ? 'allow' : 'deny';
  const target = { identity: runIdentity(resource), workspaceId: resource.value.workspaceId, parentNodeId: resource.value.parentNodeId };
  return respondAgentRunInteraction(target, interactionId, { version: 1, response: { decision } });
}

export function requestSource(request: JsonValue): string | undefined {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return undefined;
  return typeof request.source === 'string' ? request.source : undefined;
}

/**
 * A Run the Needs you notice queues: a top-level Run, not a workflow's step,
 * waiting on a permission.
 */
function queuesRunPermission(resource: LocatedAgentRun): boolean {
  const run = resource.value;
  return !run.parentRunId && !run.workflowRunId && !!run.parentNodeId
    && agentRunNeedsYou(run) && run.waitingReason === AgentRunWaitingReason.Permission;
}

/**
 * The request the Needs you notice holds for this Run, once it is read: every
 * queued Run's, however many wait in one conversation (the pane's slot shows
 * them oldest first). Its own toast would say it again.
 */
export function queuedRunPermission(
  resource: LocatedAgentRun,
  interactionsByRun: Readonly<Record<string, readonly AgentRunInteractionDtoV1[]>> | undefined,
): AgentRunInteractionDtoV1 | undefined {
  if (!queuesRunPermission(resource)) return undefined;
  return (interactionsByRun?.[agentResourceKey(runIdentity(resource))] ?? []).find((item) => item.status === 'pending' && item.kind === 'permission');
}

/** One Run's permission request, as the Needs you notice queues it. */
export interface AgentRunPermissionWait {
  key: string;
  /** The conversation that started the Run, in this window's ids. */
  nodeId: string;
  /** The request's title and detail, as the slot shows them (requestWords). */
  text: string;
  detail?: string;
  /** When the request was made (the backend's clock). */
  since: number;
  source?: string;
  resource: LocatedAgentRun;
  interactionId: string;
}

const NONE: readonly AgentRunPermissionWait[] = [];

/**
 * Each queued Run's request, one per Run. A Run that waits without its
 * request read yet is read once per event it is at, as the slot reads it, so
 * the queue can name the request.
 */
export function useAgentRunPermissionWaits(): readonly AgentRunPermissionWait[] {
  const domain = useOptionalAgentDomain();
  const runs = domain?.state.runs;
  const interactionsByRun = domain?.state.interactionsByRun;
  const reconcile = domain?.reconcileRun;
  const { waits, unread } = useMemo(() => {
    const found: AgentRunPermissionWait[] = [];
    const missing: LocatedAgentRun[] = [];
    for (const resource of Object.values(runs ?? {})) {
      if (!queuesRunPermission(resource)) continue;
      const key = agentResourceKey(runIdentity(resource));
      const interaction = queuedRunPermission(resource, interactionsByRun);
      if (!interaction) { missing.push(resource); continue; }
      const source = requestSource(interaction.request);
      const { title, detail } = requestWords(interaction);
      found.push({
        key: `run:${key}:${interaction.id}`,
        nodeId: backendEntityId(resource.backendConnectionId, resource.value.parentNodeId!),
        text: title,
        ...(detail ? { detail } : {}),
        since: interaction.createdAt,
        ...(source ? { source } : {}),
        resource,
        interactionId: interaction.id,
      });
    }
    return { waits: found.length > 0 ? found : NONE, unread: missing };
  }, [runs, interactionsByRun]);

  const read = useRef(new Map<string, number>());
  useEffect(() => {
    if (!reconcile) return;
    for (const resource of unread) {
      const key = agentResourceKey(runIdentity(resource));
      if (read.current.get(key) === resource.value.latestEventSeq) continue;
      read.current.set(key, resource.value.latestEventSeq);
      void reconcile(runIdentity(resource)).catch(() => undefined);
    }
  }, [unread, reconcile]);
  return waits;
}

/** Answers a queued Run request, then reads the Run again so the slot and the queue let it go. */
export function useAnswerAgentRunPermission(): (wait: AgentRunPermissionWait, optionId: string) => Promise<void> {
  const reconcile = useOptionalAgentDomain()?.reconcileRun;
  return useCallback(async (wait, optionId) => {
    await answerAgentRunPermission(wait.resource, wait.interactionId, optionId);
    await reconcile?.(runIdentity(wait.resource)).catch(() => undefined);
  }, [reconcile]);
}
