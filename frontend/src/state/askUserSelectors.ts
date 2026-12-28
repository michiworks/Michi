import type { PermissionOption, UserInputApproval } from 'michi-shared';
import type { ChatMessage, ChatNodeState } from './chatTypes';

/**
 * One thing a conversation waits on the person for, flattened for the Needs
 * you notice: an Ask User question or a tool approval.
 *
 * The notice needs enough to show a line, order the queue, navigate and, for
 * an approval, answer it; the pane's ask card and permission slot own the
 * full interaction.
 */
export interface PendingWait {
  kind: 'question' | 'approval';
  nodeId: string;
  /** Agent-set node title; `''` until `set_title` lands. */
  title: string;
  /** The first question of the request, or the action the approval asks for. */
  text: string;
  requestId: number;
  /** Message the ask card was appended to, for scroll-into-view on click. */
  anchorMessageId: string | null;
  /** When the wait began, on this window's clock; null when not known (first in the queue, no age shown). */
  since: number | null;
  /** An approval's choices and their source, as the permission slot shows them. */
  options?: readonly PermissionOption[];
  source?: string;
  /** An approval's own detail (often the command) and the tool call it is for, which the slot's words read (permissionCopy). */
  detail?: string;
  toolCallId?: string;
  /** A question that is one of Michi's own approvals: answered with one of its choices from the notice itself. */
  approval?: { id?: string; question: string; approval: UserInputApproval };
}

/** The action an approval asks for, as one line: its verb and subject, else its question's first line. */
function approvalLine(question: string, approval: UserInputApproval): string {
  return approval.verb && approval.subject ? `${approval.verb} ${approval.subject}` : question.split('\n')[0].trim();
}

/** True while the agent is blocked on an Ask User answer for this node. */
export function isAwaitingUserInput(node: ChatNodeState | undefined): boolean {
  if (!node || node.deletedAt) return false;
  const pending = node.pendingUserInput;
  return !!pending && !pending.resolved;
}

/** True while the Needs you notice holds this node's question or tool approval. */
export function heldByWaitQueue(node: ChatNodeState | undefined, kind: PendingWait['kind']): boolean {
  if (kind === 'question') return isAwaitingUserInput(node);
  return !!node && !node.deletedAt && !!node.pendingPermission;
}

/**
 * When an ask restored from the stored block (no frame stamped it) began:
 * where the turn stood when it asked, the start of the tool call or the end of
 * the text just before its card. Never the message's start, which would show
 * the turn's length as the wait. On the backend's clock, so the value stays
 * put; the hub's recovery frame replaces it with the frame's own time.
 */
function restoredAskStart(message: ChatMessage | undefined, requestId: number): number | null {
  const blocks = message?.blocks;
  if (!message || !blocks) return null;
  const at = blocks.findLastIndex((block) => block.kind === 'user-input' && block.requestId === requestId);
  for (let index = at - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    const time = block.kind === 'tool'
      ? message.toolCalls?.find((tool) => tool.id === block.toolCallId)?.startedAt
      : block.kind === 'answer' || block.kind === 'thinking' ? block.endedAt : undefined;
    if (time !== undefined) return time;
  }
  return null;
}

const NO_WAITS: readonly PendingWait[] = [];

/** The node's waits on the person, as the notice lists them: none for a missing or deleted node. */
export function pendingWaitsOf(id: string, node: ChatNodeState | undefined): readonly PendingWait[] {
  if (!node || node.deletedAt) return NO_WAITS;
  const messages = node.messages ?? [];
  const last = messages[messages.length - 1];
  const base = { nodeId: node.nodeId ?? id, title: node.title ?? '', anchorMessageId: last?.id ?? null };
  const waits: PendingWait[] = [];
  if (isAwaitingUserInput(node)) {
    const request = node.pendingUserInput!;
    const asking = messages.findLast((message) => message.blocks?.some((block) => block.kind === 'user-input' && block.requestId === request.requestId)) ?? last;
    const only = request.questions.length === 1 ? request.questions[0] : undefined;
    waits.push({
      ...base,
      anchorMessageId: asking?.id ?? null,
      kind: 'question',
      text: only?.approval ? approvalLine(only.question, only.approval) : request.questions[0]?.question ?? '',
      ...(only?.approval ? { approval: { ...(only.id !== undefined ? { id: only.id } : {}), question: only.question, approval: only.approval } } : {}),
      requestId: request.requestId,
      since: request.since ?? restoredAskStart(asking, request.requestId),
    });
  }
  const permission = node.pendingPermission;
  if (permission) {
    waits.push({
      ...base,
      kind: 'approval',
      text: permission.title,
      requestId: permission.requestId,
      since: permission.since ?? null,
      options: permission.options,
      ...(permission.source ? { source: permission.source } : {}),
      ...(permission.detail ? { detail: permission.detail } : {}),
      ...(permission.toolCallId ? { toolCallId: permission.toolCallId } : {}),
    });
  }
  return waits.length > 0 ? waits : NO_WAITS;
}


/** Oldest wait first; one with no known start goes first, ties keep their order. */
export function byWaitStart(a: Pick<PendingWait, 'since'>, b: Pick<PendingWait, 'since'>): number {
  return (a.since ?? -Infinity) - (b.since ?? -Infinity) || 0;
}

/**
 * Every wait on the person, oldest first (byWaitStart over nodes-map order).
 *
 * Reads only structural fields (`pendingUserInput`, `pendingPermission`,
 * `title`, `deletedAt`, the message that asks), so it is safe to pass to
 * `useStructuralSelector`. A question's `anchorMessageId` is the message that
 * holds its card, which a message sent after it leaves alone; an approval's is
 * the last message. A new message can only appear via a version-bumping action.
 */
export function selectPendingWaits(nodes: Record<string, ChatNodeState>): PendingWait[] {
  const pending: PendingWait[] = [];
  for (const id in nodes) pending.push(...pendingWaitsOf(id, nodes[id]));
  return pending.sort(byWaitStart);
}

/** Two entries the notice renders the same. */
function pendingWaitEqual(a: PendingWait, b: PendingWait): boolean {
  return a.kind === b.kind
    && a.nodeId === b.nodeId
    && a.requestId === b.requestId
    && a.text === b.text
    && a.title === b.title
    && a.anchorMessageId === b.anchorMessageId
    && a.since === b.since
    && a.options === b.options
    && a.source === b.source
    && a.detail === b.detail
    && a.toolCallId === b.toolCallId;
}

/** Field-wise equality so a re-selected identical list does not re-render. */
export function pendingWaitsEqual(a: readonly PendingWait[], b: readonly PendingWait[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!pendingWaitEqual(a[i], b[i])) return false;
  }
  return true;
}
