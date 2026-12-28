import React from 'react';
import type { AgentRunInteractionDtoV1, WorkflowApprovalDto, WorkflowRunDtoV1 } from 'michi-shared';
import type { ButtonProps } from '../../ui/controls';
import { InteractionAnswer, requestWords } from '../agentRuns/AgentRunInteractions';
import { useAgentRunOfSession, useWaitingInteractions } from '../agentRuns/AgentRunControls';
import { pendingAsks, useAnswerRun } from '../agentRuns/useRunActions';
import type { LocatedAgentRun } from '../agentRuns/agentRunSelectors';
import { ApprovalAnswers } from '../workflows/WorkflowApprovals';
import { workflowApprovalSource } from '../workflows/workflowPresentation';

/**
 * What an item asks the person, in the two places the drawer says it: its
 * card in the list, and the bar at the foot of the item itself. The answers
 * are the conversation's own (InteractionAnswer, ApprovalAnswers).
 */

export interface Ask {
  key: string;
  /** What it wants to do, or the question. */
  title: string;
  /** Who asks, when that is not the item itself. */
  source?: string;
  /** The command, path or request as sent. */
  detail?: string;
  /** Words to read rather than a command. */
  prose?: boolean;
  answers: React.ReactNode;
}

function runAsk(interaction: AgentRunInteractionDtoV1, busy: boolean, respond: Parameters<typeof InteractionAnswer>[0]['onRespond'], size: ButtonProps['size']): Ask {
  const { title, source, detail } = requestWords(interaction);
  const question = interaction.kind !== 'permission';
  return {
    key: interaction.id,
    // A question is its own title; "Question for you" says less than the question.
    title: question && detail ? detail : title,
    ...(source ? { source } : {}),
    ...(detail && !question ? { detail } : {}),
    answers: <InteractionAnswer key={interaction.id} interaction={interaction} busy={busy} size={size} onRespond={respond} />,
  };
}

/** What a Run asks, oldest first, read again while it waits with no request here. */
export function useRunAsks(resource: LocatedAgentRun, interactions: readonly AgentRunInteractionDtoV1[], size: ButtonProps['size'] = 'decision'): { asks: Ask[]; error: string | null } {
  const refresh = useWaitingInteractions(resource, interactions);
  const { respond, busy, error } = useAnswerRun(resource, refresh);
  return { asks: pendingAsks(resource.value, interactions).map((item) => runAsk(item, busy, respond, size)), error };
}

export function workflowAsks(run: WorkflowRunDtoV1, busy: boolean, onAnswer: ((approvalId: string, optionId: string) => void) | undefined): Ask[] {
  return (run.approvals ?? []).map((approval: WorkflowApprovalDto) => {
    const source = workflowApprovalSource(run, approval).label;
    return {
      key: approval.id, title: approval.title,
      ...(source ? { source } : {}),
      ...(approval.detail ? { detail: approval.detail, prose: !!approval.kind && approval.kind !== 'tool' } : {}),
      answers: onAnswer && <ApprovalAnswers key={approval.id} approval={approval} busy={busy} size="decision" onAnswer={onAnswer} />,
    };
  });
}

/** The bar at the foot of an item that waits: every request it has, answered in place. */
export function AskBar({ asks, error }: { asks: readonly Ask[]; error?: string | null }) {
  if (asks.length === 0) return null;
  return (
    <div className="bgw-ask term-scrollbar" data-testid="background-work-ask" data-interaction="" tabIndex={-1}>
      {asks.map((ask) => (
        <div key={ask.key} role="group" aria-label={ask.title} className="bgw-ask__one">
          <div className="bgw-ask__title">{ask.title}</div>
          {ask.source && <div className="bgw-ask__source">{ask.source}</div>}
          {ask.detail && <AskDetail ask={ask} />}
          <div className="bgw-ask__acts">{ask.answers}</div>
        </div>
      ))}
      {error && <div role="alert" className="bgw-error">{error}</div>}
    </div>
  );
}

export function AskDetail({ ask }: { ask: Ask }) {
  return <pre className="bgw-ask__detail term-scrollbar" data-prose={ask.prose || undefined}>{ask.detail}</pre>;
}

/** The Run's bar, for a session that is one. */
export function RunAskBar({ sessionId }: { sessionId: string }) {
  const found = useAgentRunOfSession(sessionId);
  return found ? <RunAskBarOf resource={found.resource} interactions={found.interactions} /> : null;
}

function RunAskBarOf({ resource, interactions }: { resource: LocatedAgentRun; interactions: readonly AgentRunInteractionDtoV1[] }) {
  const { asks, error } = useRunAsks(resource, interactions);
  return <AskBar asks={asks} error={error} />;
}
