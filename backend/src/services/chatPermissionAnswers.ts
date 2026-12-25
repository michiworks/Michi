/**
 * Answering a chat's pending permission request: the body of
 * POST /chats/:chatId/permission-response (routes/michi.ts), shared with the
 * multi-model approval mirror (services/multiModel/approvalsMirror.ts), which
 * answers a branch's request from its run card.
 */
import { chatHub, type ChatHub } from '../agents/chatHub';
import * as sessionRegistry from '../agents/sessionRegistry';
import type { AgentSession } from '../agents/types';
import { publishPermissionAnswered } from './attentionSignals';
import { getNodeSessionBinding } from './dbRepository';
import { actionApproved, workRequestAnswered } from './bots/work/interactions';

export type PermissionAnswer = ({ requestId: number; optionId: string } | { requestId: number; cancel: true })
  & { interactionId?: string };
export type PermissionAnswerResult =
  | { ok: true; nodeId: string }
  | { ok: false; status: 400 | 404 | 409; error: string };

export type ChatInteractionAnswers = Pick<ChatHub, 'getPendingPermission' | 'resolvePermission' | 'getPendingUserInput' | 'resolveUserInput'>;

/** The node a public chat identifier names: its live session, else its durable binding. */
export function resolvePublicNodeId(identifier: string, userId?: string | null): string | null {
  const live = sessionRegistry.getSessionForUser(identifier, userId ?? null);
  if (live) return live.id;
  return getNodeSessionBinding(identifier, userId ?? undefined)?.nodeId ?? null;
}

/** The live session of a public chat identifier, owner-checked in cloud mode. */
export function getSessionByIdentifier(identifier: string, userId?: string | null): AgentSession | null {
  const nodeId = resolvePublicNodeId(identifier, userId);
  return nodeId ? sessionRegistry.getSessionForUser(nodeId, userId ?? null) : null;
}

export function answerChatPermission(chatId: string, userId: string | null, answer: PermissionAnswer): PermissionAnswerResult {
  const session = getSessionByIdentifier(chatId, userId);
  if (!session) return { ok: false, status: 404, error: 'unknown chat' };
  return answerSessionPermission(session, answer);
}

export function answerSessionPermission(session: AgentSession, answer: PermissionAnswer, hub: ChatInteractionAnswers = chatHub): PermissionAnswerResult {
  const nodeId = session.id;
  const { requestId } = answer;
  const pending = hub.getPendingPermission(nodeId);
  if (!pending || pending.requestId !== requestId
    || (answer.interactionId !== undefined && answer.interactionId !== pending.interactionId)) {
    return { ok: false, status: 409, error: 'Permission request is no longer pending' };
  }
  // Answered here, not in a hub event: the attention service resolves its approval notice.
  const answered = () => publishPermissionAnswered({ nodeId, turnId: pending.turnId, requestId });
  if ('cancel' in answer) {
    session.cancelPermission?.(requestId);
    workRequestAnswered(pending.turnId, 'permission', requestId, 'Denied');
    hub.resolvePermission(nodeId, requestId);
    answered();
    return { ok: true, nodeId };
  }
  const option = pending.options.find((one) => one.optionId === answer.optionId && !one.disabled);
  if (!option) {
    return { ok: false, status: 400, error: 'Invalid permission option' };
  }
  if (!session.respondToPermission) {
    return { ok: false, status: 400, error: 'Session does not support permissions' };
  }
  if (option.kind === 'allow_once' || option.kind === 'allow_always' || option.kind === 'allow_session') actionApproved(nodeId, pending.turnId, pending.toolCallId);
  session.respondToPermission(requestId, answer.optionId);
  workRequestAnswered(pending.turnId, 'permission', requestId, option.name);
  hub.resolvePermission(nodeId, requestId);
  answered();
  return { ok: true, nodeId };
}

/** The same skip operation as the route, preserving the durable interaction identity. */
export function skipSessionUserInput(session: AgentSession, requestId: number, interactionId?: string,
  hub: ChatInteractionAnswers = chatHub): PermissionAnswerResult {
  const nodeId = session.id;
  const pending = hub.getPendingUserInput(nodeId);
  if (!pending || pending.requestId !== requestId || (interactionId !== undefined && pending.interactionId !== interactionId)) {
    return { ok: false, status: 409, error: 'User input request is no longer pending' };
  }
  if (!session.skipUserInput) return { ok: false, status: 400, error: 'Session does not support skipping user input requests' };
  session.skipUserInput(requestId);
  hub.resolveUserInput(nodeId, requestId, [], true);
  return { ok: true, nodeId };
}
