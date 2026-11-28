import React, { useState } from 'react';
import { permissionSourceLabel } from 'michi-shared';
import type { AgentInteractionKind, AgentRunInteractionDtoV1, JsonValue } from 'michi-shared';
import { useFocusAfterAction } from '../../../hooks/useFocusAfterAction';
import { Button } from '../../ui/controls';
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
 * One thing the Run asked for, where it asked in the conversation: the
 * permission prompt's title, source and command well (PermissionBanner), with
 * Deny and Allow while it waits and the answer in words after.
 */
export function AgentRunInteractionCard({ interaction, busy = false, onRespond }: {
  interaction: AgentRunInteractionDtoV1;
  /** A response is in flight: Allow and Deny stay, aria-disabled. */
  busy?: boolean;
  onRespond?: (interaction: AgentRunInteractionDtoV1, response: JsonValue) => void;
}) {
  // An answered interaction drops Allow and Deny: focus goes to its box.
  const focusAfter = useFocusAfterAction(busy);
  const [answer, setAnswer] = useState('');
  const respond = (control: HTMLElement, response: JsonValue) => {
    if (busy || !onRespond) return;
    const box = control.closest<HTMLElement>('[data-interaction]');
    focusAfter(() => box);
    onRespond(interaction, response);
  };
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
      {pending && onRespond && interaction.kind === 'permission' && (
        <div data-testid="pending-interaction-actions" className="agent-run-ask__actions">
          <Button className="t-permission-choice t-permission-choice--deny" aria-disabled={busy || undefined} onClick={(event) => respond(event.currentTarget, { decision: 'deny' })}>Deny</Button>
          <Button className="t-permission-choice" aria-disabled={busy || undefined} onClick={(event) => respond(event.currentTarget, { decision: 'allow' })}>Allow once</Button>
        </div>
      )}
      {pending && onRespond && (interaction.kind === 'user_input' || interaction.kind === 'context') && (
        <form className="agent-run-ask__actions" onSubmit={(event) => {
          event.preventDefault();
          if (answer.trim()) respond(event.currentTarget, { text: answer.trim() });
        }}>
          <input className="ui-input" aria-label="Your reply" placeholder="Your reply" readOnly={busy}
            value={answer} onChange={(event) => setAnswer(event.currentTarget.value)} />
          <Button type="submit" disabled={!answer.trim()} busy={busy} busyLabel="Sending…">Send reply</Button>
        </form>
      )}
    </div>
  );
}
