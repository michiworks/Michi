import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isWorkflowRunTerminal, type WorkflowApprovalDto, type WorkflowRunDtoV1 } from 'michi-shared';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import {
  initialWorkflowDomainState, useOptionalWorkflowDomain, workflowRunKey, type WorkflowDomainState, type WorkflowDomainStore,
} from '../../../state/workflowDomain';
import type { AgentRunPermission } from '../agentRuns/AgentRunControls';
import { workflowDisplayName } from '../backgroundWork/workflowCardModel';
import { isCompareScriptRun } from '../multiModel/compareRun';
import { labelledPermissionCopy } from '../permissionCopy';
import { toolApprovalChoices } from './WorkflowApprovals';
import { workflowApprovalSource } from './workflowPresentation';

/** One approval a conversation's workflow waits on, as the pane's permission slot shows it. */
interface WaitingApproval {
  key: string;
  identity: AgentResourceIdentity;
  approval: WorkflowApprovalDto;
  /** "for Review loop · Sonnet 5". */
  from: string;
}

/**
 * The runs whose approvals the slot answers: those drawn as a workflow, by
 * the message's run list (Claude, Kiro) or a script's receipt. A multi-model
 * run and a Compare answer theirs on their own card.
 */
function asksInSlot(run: WorkflowRunDtoV1): boolean {
  return !isWorkflowRunTerminal(run.status) && (run.runtime !== 'michi' || (!!run.scriptPlan && !isCompareScriptRun(run)));
}

/** The approval's step by name, when it has one the title does not say already. */
function stepOf(run: WorkflowRunDtoV1, approval: WorkflowApprovalDto): string | undefined {
  const title = approval.nodeId ? run.nodes.find((node) => node.id === approval.nodeId)?.title : undefined;
  return title && title !== approval.title ? title : undefined;
}

/** Every approval `nodeId`'s runs wait on, the longest wait first; approvals of one moment keep the runs' order. */
function waitingApprovals(runs: WorkflowDomainState['runs'], nodeId: string): WaitingApproval[] {
  const found = new Map<string, WaitingApproval>();
  const asking = Object.values(runs)
    .filter(({ value: run }) => run.nodeId === nodeId && !!run.approvals?.length && asksInSlot(run))
    .sort((a, b) => a.value.startedAt - b.value.startedAt);
  for (const { backendConnectionId, value: run } of asking) {
    for (const approval of run.approvals ?? []) {
      // A session's request shows on each of the chat's running workflows, and one answer answers them all.
      const session = approval.scope === 'session';
      const key = JSON.stringify([backendConnectionId, session ? null : run.id, approval.id, approval.requestedAt]);
      const shown = found.get(key);
      if (shown) {
        // The runtime does not say which of them asked.
        shown.from = workflowApprovalSource(run, approval).label ?? shown.from;
        continue;
      }
      const step = stepOf(run, approval);
      found.set(key, {
        key,
        approval,
        identity: { backendConnectionId, id: run.id },
        from: `for ${workflowDisplayName(run.name)}${step ? ` · ${step}` : ''}`,
      });
    }
  }
  return [...found.values()].sort((a, b) => a.approval.requestedAt - b.approval.requestedAt);
}

const NO_STORE: WorkflowDomainStore = { getState: () => initialWorkflowDomainState, subscribe: () => () => {} };

interface Selected {
  runs: WorkflowDomainState['runs'];
  nodeId: string;
  answered: ReadonlySet<string>;
  value: WaitingApproval | null;
}

/**
 * The approval this conversation's workflows have waited on longest, for the
 * pane's permission slot, in useAgentRunPermission's shape: a step's tool
 * approval, or a script's own ask with its options as the script wrote them.
 * Read from the runs, not from their cards, so a run far up in the
 * transcript, or in history not loaded, asks here too. It goes once no run
 * shows it, wherever it was answered.
 */
export function useWorkflowPermission(nodeId: string): AgentRunPermission | null {
  const domain = useOptionalWorkflowDomain();
  const store = domain?.store ?? NO_STORE;
  const answer = domain?.answer;
  // Answered here: a session's request stays on its other runs until the feed says so.
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const [failure, setFailure] = useState<{ key: string; text: string } | null>(null);
  // The same object until what it shows changes, so a run's progress does not render the pane.
  const cache = useRef<Selected | null>(null);
  const select = useCallback(() => {
    const { runs } = store.getState();
    const last = cache.current;
    if (last && last.runs === runs && last.nodeId === nodeId && last.answered === answered) return last.value;
    const next = waitingApprovals(runs, nodeId).find((item) => !answered.has(item.key)) ?? null;
    const value = last?.value && next && JSON.stringify(last.value) === JSON.stringify(next) ? last.value : next;
    cache.current = { runs, nodeId, answered, value };
    return value;
  }, [store, nodeId, answered]);
  const waiting = useSyncExternalStore(store.subscribe, select, select);
  const runKey = waiting ? workflowRunKey(waiting.identity) : null;
  const selectBusy = useCallback(() => runKey !== null && store.getState().pending[runKey] === 'answer', [store, runKey]);
  const busy = useSyncExternalStore(store.subscribe, selectBusy, selectBusy);

  const respond = useCallback((optionId: string) => {
    if (!answer || !waiting || !runKey || store.getState().pending[runKey] === 'answer') return;
    setFailure(null);
    // The domain keeps a failed command as its run's error; it does not reject.
    void answer(waiting.identity, waiting.approval.id, optionId).then(() => {
      const error = store.getState().errors[runKey];
      if (error) setFailure({ key: waiting.key, text: `Couldn’t confirm the answer: ${error}` });
      else setAnswered((keys) => new Set(keys).add(waiting.key));
    });
  }, [answer, waiting, runKey, store]);

  return useMemo(() => {
    if (!waiting) return null;
    const { approval, from, key } = waiting;
    const choices = toolApprovalChoices(approval);
    const { headline, detail } = labelledPermissionCopy(approval);
    return {
      key,
      since: approval.requestedAt,
      permission: {
        toolCallId: key,
        title: headline,
        ...(detail ? { detail } : {}),
        from,
        busy,
        ...(choices
          ? { options: choices }
          : { options: approval.options.map((option) => ({ ...option, kind: option.kind ?? '' })), ownAnswers: true }),
      },
      respond,
      error: failure?.key === key ? failure.text : null,
    };
  }, [waiting, busy, failure, respond]);
}
