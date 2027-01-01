import { WORK_TOOL, parseWorkCardOutput, type WorkCardOutput } from 'michi-shared';
import type { AssistantBlock, ChatMessage, ChatNodeState, ToolCallState } from '../../../../state/chatTypes';
import { answerBlockShowsText } from '../../../../state/streamingProjection';
import { backendEntityId, entityConnectionId } from '../../../../config/backendIdentity';
import { michiToolNamed, normalizeToolResultEnvelope } from '../../../../lib/turnPageReceipt';

/** A reply in the talk with a Bot: what its calls draw, and the reply without how it was made. */

export type BotCard =
  | { kind: 'task'; id: string; task: WorkCardOutput }
  | { kind: 'routine'; id: string; jobId: string; name: string };

const CARD_TOOLS = [WORK_TOOL.open, WORK_TOOL.say, WORK_TOOL.steps, WORK_TOOL.stop, WORK_TOOL.routine, WORK_TOOL.changeRoutine] as const;

function parseRoutine(value: unknown): { jobId: string; name: string } | null {
  if (!value || typeof value !== 'object') return null;
  const { jobId, name } = value as Record<string, unknown>;
  return typeof jobId === 'string' && jobId && typeof name === 'string' ? { jobId, name } : null;
}

function cardOf(tool: ToolCallState): BotCard | null {
  const name = tool.status === 'completed' ? michiToolNamed(tool, CARD_TOOLS) : null;
  if (!name) return null;
  for (const value of normalizeToolResultEnvelope(tool.output)) {
    if (name === WORK_TOOL.routine || name === WORK_TOOL.changeRoutine) {
      const routine = parseRoutine(value);
      if (routine) return { kind: 'routine', id: tool.id, ...routine };
    } else {
      const task = parseWorkCardOutput(value);
      if (task) return { kind: 'task', id: tool.id, task };
    }
  }
  return null;
}

/**
 * The cards of a reply, in the order its calls ran: a task or a routine once,
 * where it first came up. The calls name a task as the machine of their
 * conversation, `nodeId`, does.
 */
export function botCards(tools: readonly ToolCallState[], nodeId: string): BotCard[] {
  const connectionId = entityConnectionId(nodeId);
  const cards = new Map<string, BotCard>();
  for (const tool of tools) {
    const found = cardOf(tool);
    if (!found) continue;
    const card = found.kind === 'task' ? { ...found, task: { ...found.task, taskId: backendEntityId(connectionId, found.task.taskId) } } : found;
    const key = card.kind === 'task' ? `task:${card.task.taskId}` : `routine:${card.jobId}`;
    if (!cards.has(key)) cards.set(key, card);
  }
  return [...cards.values()];
}

/** A thought with nothing in it draws nothing, and keeps the texts on its two sides apart. */
const apart = (id: string): AssistantBlock => ({ id: `${id}-apart`, kind: 'thinking', rawText: '', streaming: false });

function saidBlocks(message: ChatMessage): AssistantBlock[] {
  const source: readonly AssistantBlock[] = message.blocks?.length ? message.blocks
    : (message.text ? [{ id: `${message.id}-text`, kind: 'answer', rawText: message.text, streaming: message.streaming }] : []);
  const out: AssistantBlock[] = [];
  /** The answer text of the run so far, which a question's place is counted in. */
  let run = 0;
  let left = false;
  for (const block of source) {
    if (block.kind === 'thinking' || block.kind === 'tool') { left = true; continue; }
    if (block.kind === 'answer') {
      // Blank text around a call would stand as an empty paragraph.
      if (!block.rawText.trim() && !block.streaming) continue;
      if (left && out.length) { out.push(apart(block.id)); run = 0; }
      left = false;
      run += block.rawText.length;
      out.push(block);
    } else if (block.kind === 'user-input') {
      out.push(block.rawOffset === run ? block : { ...block, rawOffset: run });
    } else {
      run = 0;
      left = false;
      out.push(block);
    }
  }
  const shows = out.some((block) => block.kind !== 'answer' || answerBlockShowsText(block));
  // With no block the reply's pending dots show; a card already says it is there.
  if (!shows && message.toolCalls.some(cardOf)) return [apart(message.id)];
  return out;
}

const said = new WeakMap<ChatMessage, ChatMessage>();
const saidLists = new WeakMap<readonly ChatMessage[], ChatMessage[]>();

function saidMessage(message: ChatMessage): ChatMessage {
  if (message.role !== 'assistant') return message;
  let shown = said.get(message);
  if (!shown) {
    shown = { ...message, text: '', thought: undefined, plan: undefined, subagents: undefined, blocks: saidBlocks(message) };
    said.set(message, shown);
  }
  return shown;
}

/**
 * A conversation without how its replies were made: thoughts, plans, tool
 * calls and helpers leave, live and finished. The calls stay on the message,
 * for the cards and receipts they draw under it. A message that did not
 * change gives the same object back, so a streamed chunk renders one reply.
 */
export function withoutProcess(node: ChatNodeState): ChatNodeState {
  let messages = saidLists.get(node.messages);
  if (!messages) saidLists.set(node.messages, messages = node.messages.map(saidMessage));
  return { ...node, messages, subagents: undefined };
}
