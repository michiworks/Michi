import { useState, type MouseEvent } from 'react';
import { permissionSourceLabel } from 'michi-shared';
import type { AgentInteractionKind, AgentRunInteractionDtoV1, JsonValue } from 'michi-shared';
import { useFocusAfterAction } from '../../../hooks/useFocusAfterAction';
import { Button, type ButtonProps } from '../../ui/controls';
import { permissionDecisionLook } from '../permissionCopy';
import { useApprovalArm } from '../approvalArm';
import { WORKFLOW_NEEDS_YOU_CHIP } from '../workflows/workflowPresentation';
import '../workflows/runChip.css';

const KIND_TITLE: Record<AgentInteractionKind, string> = {
  permission: 'Permission request',
  context: 'Context request',
  user_input: 'Question for you',
  parent_input: 'Question for the parent agent',
};

/** What a request says: its title and detail where it names them, else its text, else the request as sent. */
export function requestWords(interaction: AgentRunInteractionDtoV1): { title: string; source: string | null; detail: string | null } {
  const { request } = interaction;
  const fallback = KIND_TITLE[interaction.kind];
  if (typeof request === 'string') return { title: fallback, source: null, detail: request.trim() || null };
  if (!request || typeof request !== 'object' || Array.isArray(request)) return { title: fallback, source: null, detail: null };
  const word = (key: string) => {
    const value = request[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  };
  const title = word('title');
  const detail = word('detail') ?? word('text') ?? word('question') ?? word('message');
  const source = interaction.kind === 'permission' && word('source') ? permissionSourceLabel(word('source') ?? undefined) : null;
  // A request with neither is shown as it was sent, not dropped.
  return { title: title ?? fallback, source, detail: detail ?? (title ? null : JSON.stringify(request, null, 2)) };
}

function backendDenialReason(interaction: AgentRunInteractionDtoV1): string | null {
  const { response } = interaction;
  if (interaction.kind !== 'permission' || (interaction.status !== 'resolved' && interaction.status !== 'rejected')
    || !response || typeof response !== 'object' || Array.isArray(response) || response.decision !== 'deny') return null;
  const by = response.answeredBy;
  return by && typeof by === 'object' && !Array.isArray(by) && by.kind === 'backend' && typeof response.reason === 'string'
    ? response.reason.trim() || null : null;
}

/** How it ended, in words: who answered a permission, and how. */
function answerWords(interaction: AgentRunInteractionDtoV1): string {

  // The Run stopped or moved on before an answer: not "Stopped", which is the Run's own state.
  if (interaction.status === 'cancelled') return 'Withdrawn';
  const response = interaction.response;
  if (!response || typeof response !== 'object' || Array.isArray(response)) return interaction.status === 'rejected' ? 'Rejected' : 'Answered';
  const decision = interaction.status === 'rejected' ? 'Rejected' : response.decision === 'allow' ? 'Allowed' : response.decision === 'deny' ? 'Denied' : 'Answered';
  const by = response.answeredBy;
  const parent = !!by && typeof by === 'object' && !Array.isArray(by) && by.kind === 'parent_agent';
  return parent ? `${decision} by the parent agent` : interaction.kind === 'permission' ? `${decision} by you` : decision;
}

/**
 * The answer to a waiting request: Allow once and Deny for a permission, a
 * reply for a question. The words of the request are its caller's: a card in
 * the flow, a card of the Background work list, or the bar at its foot.
 * After an answer focus goes to the closest `[data-interaction]`.
 */
export function InteractionAnswer({ interaction, busy = false, size, onRespond }: {
  interaction: AgentRunInteractionDtoV1;
  /** A response is in flight: Allow and Deny stay, aria-disabled. */
  busy?: boolean;
  size?: ButtonProps['size'];
  onRespond: (interaction: AgentRunInteractionDtoV1, response: JsonValue) => void;
}) {
  // An answered interaction drops Allow and Deny: focus goes to its box.
  const focusAfter = useFocusAfterAction(busy);
  const [answer, setAnswer] = useState('');
  const respond = (control: HTMLElement, response: JsonValue) => {
    if (busy) return;
    const box = control.closest<HTMLElement>('[data-interaction]');
    focusAfter(() => box);
    onRespond(interaction, response);
  };
  // The next request moves up into an answered one's place: single clicks only, after a moment (approvalArm.ts).
  const mayAnswer = useApprovalArm(interaction.id);
  const decide = (event: MouseEvent<HTMLElement>, decision: 'allow' | 'deny') => {
    if (mayAnswer(event)) respond(event.currentTarget, { decision });
  };
  if (interaction.kind === 'permission') {
    return (
      <div data-testid="pending-interaction-actions" className="agent-run-ask__actions">
        {/* Allow once first and primary, Deny beside it, on the desktop and the phone (owner 2026-12-23, permissionDecisionLook). */}
        <Button size={size} variant={permissionDecisionLook('allow_once').variant} className={permissionDecisionLook('allow_once').className} aria-disabled={busy || undefined} onClick={(event) => decide(event, 'allow')}>Allow once</Button>
        <Button size={size} variant={permissionDecisionLook('reject_once').variant} className={permissionDecisionLook('reject_once').className} aria-disabled={busy || undefined} onClick={(event) => decide(event, 'deny')}>Deny</Button>
      </div>
    );
  }
  if (interaction.kind !== 'user_input' && interaction.kind !== 'context') return null;
  return (
    <form className="agent-run-ask__actions agent-run-ask__reply" onSubmit={(event) => {
      event.preventDefault();
      if (answer.trim()) respond(event.currentTarget, { text: answer.trim() });
    }}>
      <input className="ui-input" aria-label="Your reply" placeholder="Your reply" readOnly={busy}
        value={answer} onChange={(event) => setAnswer(event.currentTarget.value)} />
      <Button type="submit" size={size} disabled={!answer.trim()} busy={busy} busyLabel="Sending…">Send reply</Button>
    </form>
  );
}

/**
 * One thing the Run asked for, where it asked in the conversation: the
 * permission prompt's title, source and command well (PermissionBanner), with
 * Deny and Allow while it waits and the answer in words after.
 */
export function AgentRunInteractionCard({ interaction, busy = false, onRespond }: {
  interaction: AgentRunInteractionDtoV1;
  busy?: boolean;
  onRespond?: (interaction: AgentRunInteractionDtoV1, response: JsonValue) => void;
}) {
  const pending = interaction.status === 'pending';
  const denial = backendDenialReason(interaction);
  const { title, source, detail } = requestWords(interaction);
  return (
    <div data-interaction="" data-state={interaction.status} tabIndex={-1} role="group" aria-label={title} className="t-row-focus agent-run-ask">
      <div className="agent-run-ask__head">
        <span className="agent-run-ask__title">{title}</span>
        {pending
          ? <span className="run-chip" style={{ color: WORKFLOW_NEEDS_YOU_CHIP.color, background: WORKFLOW_NEEDS_YOU_CHIP.fill }}>{interaction.kind === 'parent_input' ? 'Waiting on parent' : 'Needs you'}</span>
          : <span className="agent-run-ask__answer">{denial ? 'Denied by Michi' : answerWords(interaction)}</span>}
      </div>
      {source && <div className="agent-run-ask__source">{source}</div>}
      {detail && <pre className="agent-run-ask__detail">{detail}</pre>}
      {denial && <div className="agent-run-ask__source">{denial}</div>}
      {pending && onRespond && <InteractionAnswer interaction={interaction} busy={busy} onRespond={onRespond} />}
    </div>
  );
}
