import { WORK_LIMITS, clipCodePoints, type ChatStreamEvent, type DecisionDto } from 'michi-shared';
import type { BotTurnSource } from '../../../agents/botTurnPort';
import { chatHub } from '../../../agents/chatHub';
import { getSessionForUser } from '../../../agents/sessionRegistry';
import { log } from '../../logger';
import { BotError } from '../contract';
import { nodeWork, type WorkCaller } from './caller';
import { workDecisions } from './decisions';
import { programOf } from './now';
import { tasksOf } from './rows';

/**
 * What a running turn asks of its person, a tool approval or a question of
 * the runtime's own, is a decision for as long as the turn waits. It is
 * answered where it is shown: the decision only says that it is there.
 */
const oneLine = (text: string, max: number): string => clipCodePoints(text.replace(/\s+/g, ' ').trim(), max);

/** "Run curl?" says more in a list than "Approve bash?", and a server's tool goes by its last name; the rest is in the reason. */
function approvalQuestion({ title, detail }: { title?: string; detail?: string }): string {
  const command = /^Command: (.+)$/m.exec(detail ?? '')?.[1], program = command ? programOf(command) : null;
  const tool = /^Approve (?:mcp__|@)(\S+)\?$/.exec(title ?? '')?.[1].split(/__|\//).at(-1);
  return program ? `Run ${program}?` : tool ? `Use ${tool}?` : title || 'Allow this action?';
}

/** The step this turn works on, or the task itself. */
function askedIn(caller: WorkCaller, turnId: string): string | null {
  if (caller.role !== 'task' || !caller.taskId) return null;
  return tasksOf(caller.ownerUserId).find(task => task.parentId === caller.taskId && task.place === 'inline' && task.turnId === turnId && !task.outcome)?.id
    ?? caller.taskId;
}

const asked = new Map<string, { owner: string; source: 'approval' | 'card'; ref: string }>();
const askedKey = (turnId: string, kind: 'permission' | 'input', requestId: number): string => `${turnId}:${kind}:${requestId}`;

/** Requests and their ends, from the turn's own events. */
export function workRequestEvent(turn: BotTurnSource, event: ChatStreamEvent): void {
  if (event.event === 'permission_request' || event.event === 'user_input_request') {
    const ref = event.data.interactionId, caller = nodeWork(turn.nodeId);
    if (!ref || !caller || caller.role === 'branch') return;
    const base = { botId: caller.botId, nodeId: caller.nodeId, taskId: askedIn(caller, turn.turnId), ref };
    if (event.event === 'permission_request') {
      workDecisions.ask(caller.ownerUserId, { ...base, source: 'approval',
        question: oneLine(approvalQuestion(event.data), WORK_LIMITS.question),
        why: event.data.detail ? oneLine(event.data.detail, WORK_LIMITS.why) : null });
      asked.set(askedKey(turn.turnId, 'permission', event.data.requestId), { owner: caller.ownerUserId, source: 'approval', ref });
      return;
    }
    const [first, ...more] = event.data.questions;
    if (!first) return;
    const source = first.approval ? 'approval' : 'card';
    // One plain question can be answered from its card in Bot mode; anything else only where the runtime drew it.
    const plain = source === 'card' && !more.length && !first.field && !first.multiSelect && first.options.length <= WORK_LIMITS.options
      && first.options.every(option => [...option.label].length <= WORK_LIMITS.optionLabel);
    workDecisions.ask(caller.ownerUserId, { ...base, source, question: oneLine(first.question, WORK_LIMITS.question),
      options: plain ? first.options.map(option => ({ label: option.label })) : [] });
    asked.set(askedKey(turn.turnId, 'input', event.data.requestId), { owner: caller.ownerUserId, source, ref });
    return;
  }
  if (event.event !== 'permission_resolved' && event.event !== 'user_input_resolved') return;
  const key = askedKey(turn.turnId, event.event === 'permission_resolved' ? 'permission' : 'input', event.data.requestId);
  const open = asked.get(key);
  if (!open) return;
  asked.delete(key);
  const said = event.event === 'user_input_resolved' ? event.data.answers.map(item => item.answer).filter(Boolean).join('\n') : '';
  if (said) workDecisions.settled(open.owner, open.source, open.ref, clipCodePoints(said, WORK_LIMITS.detail));
  // Ended without an answer: skipped, or the runtime took it back.
  const left = workDecisions.open(open.owner).find(decision => decision.source === open.source && decision.ref === open.ref);
  if (left) workDecisions.withdraw(open.owner, [left.id]);
}

/** Said before the request is resolved, by whoever answers it in the conversation: the words of the answer. */
export function workRequestAnswered(turnId: string | undefined, kind: 'permission' | 'input', requestId: number, answer: string): void {
  const open = turnId ? asked.get(askedKey(turnId, kind, requestId)) : undefined;
  if (!open) return;
  try { workDecisions.settled(open.owner, open.source, open.ref, clipCodePoints(answer, WORK_LIMITS.detail)); }
  catch (error) { log.warn('chat', 'answered request not recorded with its task', { turnId, requestId, error: String(error) }); }
}

/** A card answered in Bot mode goes to the turn that waits for it. */
export function answerLiveRequest(owner: string, decision: DecisionDto): void {
  if (decision.source === 'approval') throw new BotError('conflict', 'Answer it in its conversation');
  const session = getSessionForUser(decision.nodeId, owner), pending = chatHub.getPendingUserInput(decision.nodeId);
  if (!session?.respondToUserInput || !pending || pending.interactionId !== decision.ref) throw new BotError('conflict', 'It is no longer waiting for an answer');
  if (pending.questions.length !== 1) throw new BotError('conflict', 'Answer it in its conversation');
  const question = pending.questions[0]!, answers = [{ ...(question.id ? { id: question.id } : {}), question: question.question, answer: decision.answer! }];
  session.respondToUserInput(pending.requestId, answers);
  chatHub.resolveUserInput(decision.nodeId, pending.requestId, answers, false);
}

// ---------------------------------------------------------------- approved actions

interface Approved { turnId: string; toolCallId: string; ended: Array<() => void> }
const approved = new Map<string, Approved>();

/** Its person just allowed this call: what they say next waits for it (rule D1). */
export function actionApproved(nodeId: string, turnId: string | undefined, toolCallId: string | undefined): void {
  if (turnId && toolCallId) approved.set(nodeId, { turnId, toolCallId, ended: [] });
}
/** Null when no approved action runs there; else calls back once it has ended. */
export function whenApprovedActionEnds(nodeId: string, turnId: string): ((done: () => void) => void) | null {
  const action = approved.get(nodeId);
  return action?.turnId === turnId ? done => { action.ended.push(done); } : null;
}
export function approvedActionEvent(nodeId: string, event: ChatStreamEvent): void {
  if (event.event !== 'tool_call_update' || approved.size === 0) return;
  const action = approved.get(nodeId);
  if (action && action.toolCallId === event.data.toolCallId && (event.data.status === 'completed' || event.data.status === 'failed')) endAction(nodeId, action);
}
function endAction(nodeId: string, action: Approved): void {
  approved.delete(nodeId);
  for (const done of action.ended) done();
}
/** The turn is over, and with it everything it asked. */
export function forgetTurnRequests(nodeId: string, turnId: string): void {
  for (const key of asked.keys()) if (key.startsWith(`${turnId}:`)) asked.delete(key);
  const action = approved.get(nodeId);
  if (action?.turnId === turnId) approved.delete(nodeId);
}
