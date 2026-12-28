import { needsYou, type BotsSnapshot, type DecisionDto, type WorkTaskDto } from 'michi-shared';
import type { ChatMessage } from '../../../../state/chatTypes';
import { botCards } from './botReply';

/** Which questions a conversation has a card for, and in which reply. */

export interface CardPlace { messageId: string; cardId: string; taskId: string }

const cardsOf = new WeakMap<ChatMessage, CardPlace[]>();

/** The task cards of the replies this window holds of the conversation `nodeId`, oldest first. */
export function cardsIn(messages: readonly ChatMessage[], nodeId: string): CardPlace[] {
  return messages.flatMap((message) => {
    if (message.role !== 'assistant' || !message.toolCalls.length) return [];
    let cards = cardsOf.get(message);
    if (!cards) {
      cards = botCards(message.toolCalls, nodeId).flatMap((card) => (card.kind === 'task' ? [{ messageId: message.id, cardId: card.id, taskId: card.task.taskId }] : []));
      cardsOf.set(message, cards);
    }
    return cards;
  });
}

/** The task a question belongs to and those it is inside, from the question up. */
function around(tasks: readonly WorkTaskDto[], taskId: string | null): WorkTaskDto[] {
  const found: WorkTaskDto[] = [];
  for (let id = taskId; id && !found.some((task) => task.id === id);) {
    const task = tasks.find((one) => one.id === id);
    if (!task) break;
    found.push(task);
    id = task.parentId;
  }
  return found;
}

/** The card that shows a question: the latest one. */
export function cardFor(cards: readonly CardPlace[], tasks: readonly WorkTaskDto[], decision: DecisionDto): CardPlace | null {
  const ids = new Set(around(tasks, decision.taskId).map((task) => task.id));
  return cards.findLast((card) => ids.has(card.taskId)) ?? null;
}

export interface QuestionHere {
  decision: DecisionDto;
  /** The top task, which the words typed under the question are kept with. */
  topId: string;
  messageId: string;
  /** Null while the reply is not read yet. */
  cardId: string | null;
}

/**
 * The questions that wait and have a card in this conversation, in the order
 * of Needs you. A reply that is not read yet counts by what its task says of
 * it (`from`); one that is read counts by its cards.
 */
export function questionsHere(snapshot: Pick<BotsSnapshot, 'bots' | 'tasks' | 'decisions'>, nodeId: string, cards: readonly CardPlace[], isRead: (messageId: string) => boolean): QuestionHere[] {
  return needsYou(snapshot).flatMap((decision): QuestionHere[] => {
    const top = around(snapshot.tasks, decision.taskId).at(-1);
    if (!top) return [];
    const card = cardFor(cards, snapshot.tasks, decision);
    if (card) return [{ decision, topId: top.id, messageId: card.messageId, cardId: card.cardId }];
    if (top.from?.nodeId !== nodeId || isRead(top.from.messageId)) return [];
    return [{ decision, topId: top.id, messageId: top.from.messageId, cardId: null }];
  });
}
