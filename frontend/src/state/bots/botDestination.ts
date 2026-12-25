import { taskMap, topTask, type BotConversationPlace, type BotsSnapshot, type DecisionDto } from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { entityConnectionId } from '../../config/backendIdentity';
import { fetchConversationPlace } from '../../services/api/botWork';
import { navPageEvent } from '../appEvents';
import { requestMessageJump } from '../sourceNav/sourceNav';
import { dispatchBotRoute, getBotRoute } from './botRoute';
import { getWorkStore } from './workStore';

type ParentOf = (nodeId: string) => string | null | undefined;

let parentOf: ParentOf | null = null;

/**
 * Bot mode is on screen, and `next` says what a conversation hangs under as
 * this window holds it. Returns what ends that.
 */
export function registerBotNodeParents(next: ParentOf): () => void {
  parentOf = next;
  return () => { if (parentOf === next) parentOf = null; };
}

/** The conversations above `nodeId`, the nearest first. */
function* above(nodeId: string): Generator<string> {
  const seen = new Set([nodeId]);
  for (let at = parentOf?.(nodeId); at && !seen.has(at); at = parentOf?.(at)) {
    seen.add(at);
    yield at;
  }
}

/** The task a conversation was made for; its inline steps are worked in it too. */
const taskIn = ({ tasks }: Pick<BotsSnapshot, 'tasks'>, nodeId: string) =>
  tasks.find((task) => task.nodeId === nodeId && task.place === 'own');

/**
 * Where Bot mode shows a conversation, from the Bots and tasks this window
 * has read and the branches it holds. Null when it is no live Bot's, or when
 * only the backend can say (fetchConversationPlace).
 */
export function knownBotPlace(snapshot: Pick<BotsSnapshot, 'bots' | 'tasks'>, nodeId: string): BotConversationPlace | null {
  const live = snapshot.bots.filter((bot) => bot.archivedAt === null);
  const own = (id: string): BotConversationPlace | null => {
    const bot = live.find((entry) => entry.nodeId === id);
    if (bot) return { botId: bot.id, at: 'main', taskId: null, stepId: null };
    const task = taskIn(snapshot, id);
    if (!task || !live.some((entry) => entry.id === task.botId)) return null;
    const top = topTask(taskMap(snapshot.tasks), task.id) ?? task;
    return { botId: task.botId, at: 'task', taskId: top.id, stepId: top.id === task.id ? null : task.id };
  };
  const place = own(nodeId);
  if (place) return place;
  for (const id of above(nodeId)) {
    const under = own(id);
    if (under) return { ...under, at: 'aside' };
  }
  return null;
}

/** Whether the right column has a conversation, or the page of the task it was made for. */
function isOnSide(nodeId: string): boolean {
  const { tasks } = getWorkStore().snapshot;
  const task = taskIn({ tasks }, nodeId);
  const topId = task ? topTask(taskMap(tasks), task.id)?.id : undefined;
  return getBotRoute().side.some((page) => (page.kind === 'conversation' ? page.nodeId === nodeId : page.kind === 'task' && page.taskId === topId));
}

/** The Bot a top task belongs to. A step's conversation may be another Bot's. */
const ownerOf = (taskId: string, fallback: string) => getWorkStore().snapshot.tasks.find((task) => task.id === taskId)?.botId ?? fallback;

function showPlace({ botId, at, taskId, stepId }: BotConversationPlace, nodeId: string, messageId?: string): void {
  if (at === 'main') dispatchBotRoute({ type: 'bot', botId });
  else if (at === 'aside' || !taskId) {
    // A branch opened from what the right column shows lies over it, so Back returns there.
    if ([...above(nodeId)].some(isOnSide)) dispatchBotRoute({ type: 'over', page: { kind: 'conversation', nodeId } });
    else dispatchBotRoute({ type: 'conversation', nodeId, botId });
  } else if (messageId) dispatchBotRoute({ type: 'conversation', nodeId, botId: ownerOf(taskId, botId), task: { taskId, stepId } });
  else dispatchBotRoute({ type: 'task', taskId, stepId, botId: ownerOf(taskId, botId) });
  // The pane carries the jump out once it shows the message, even when it mounts later.
  if (messageId) requestMessageJump(nodeId, messageId);
}

/**
 * Opens a Bot's conversation while Bot mode is on screen. False for any other
 * conversation, and for one this window has not read; the caller goes on to
 * revealBotConversation, or opens it as before.
 */
export function openBotConversation(nodeId: string, opts: { messageId?: string } = {}): boolean {
  const place = parentOf ? knownBotPlace(getWorkStore().snapshot, nodeId) : null;
  if (!place) return false;
  showPlace(place, nodeId, opts.messageId);
  return true;
}

/**
 * Opens a Bot's conversation from anywhere in Michi (a notification, Today,
 * a link, search; owner 2026-12-18): the Bots area comes on screen and shows
 * it. `botId` is the conversation's own (ChatNodeState.botId): with none, or
 * for another machine's conversation (Bots live on this window's backend),
 * the answer is false at once and the caller opens it as before. Otherwise
 * the open is taken. Bot mode on screen answers from what it has read, so a
 * branch made a moment ago opens before the backend knows it; else the
 * backend is asked. A conversation Bot mode has no place for (an archived
 * Bot's, a failed read) goes to `ordinary`. Call it only while Settings ›
 * Experimental › Bots is on.
 */
export function revealBotConversation(
  nodeId: string,
  opts: { botId: string | null | undefined; messageId?: string; ordinary: () => void },
): boolean {
  if (!opts.botId || entityConnectionId(nodeId) !== LOCAL_BACKEND_CONNECTION_ID) return false;
  const reveal = (place: BotConversationPlace) => {
    navPageEvent.dispatch({ page: 'bots' });
    showPlace(place, nodeId, opts.messageId);
  };
  const known = parentOf ? knownBotPlace(getWorkStore().snapshot, nodeId) : null;
  if (known) reveal(known);
  else void fetchConversationPlace(nodeId).catch(() => null).then((place) => (place ? reveal(place) : opts.ordinary()));
  return true;
}

/**
 * A branch just made under a Bot's conversation opens at once, over what it
 * was made from. `botId` is its parent's, which a branch inherits.
 */
export function openNewBotBranch(nodeId: string, botId: string): void {
  navPageEvent.dispatch({ page: 'bots' });
  showPlace({ botId, at: 'aside', taskId: null, stepId: null }, nodeId);
}

/** A question on a page of its own, beside its Bot: its task at the step that asks, or, with no task here, the conversation it was asked in. */
export function openDecisionPage(decision: DecisionDto): void {
  const { bots, tasks } = getWorkStore().snapshot;
  const top = decision.taskId ? topTask(taskMap(tasks), decision.taskId) : null;
  const { id: decisionId, botId, nodeId } = decision;
  if (top) dispatchBotRoute({ type: 'task', taskId: top.id, stepId: top.id === decision.taskId ? null : decision.taskId, botId: top.botId, decisionId });
  else if (bots.some((bot) => bot.nodeId === nodeId)) dispatchBotRoute({ type: 'bot', botId, decisionId });
  else dispatchBotRoute({ type: 'conversation', nodeId, botId, decisionId });
}

const openings = new Set<(decisionId: string) => void>();

/** Hears each question openDecision opens in a conversation, one that is open there already too: it comes into view again. */
export function subscribeDecisionOpened(listener: (decisionId: string) => void): () => void {
  openings.add(listener);
  return () => { openings.delete(listener); };
}

/**
 * A question in Needs you: open in its task's card, in the conversation with
 * the Bot the task belongs to. A task whose card is not there (another Bot
 * handed it over, a routine opened it) opens on its page. The task says which
 * reply drew its card; `hasCard` finds one that a later reply drew.
 */
export function openDecision(decision: DecisionDto, hasCard: (nodeId: string) => boolean = () => false): void {
  const { bots, tasks } = getWorkStore().snapshot;
  const top = decision.taskId ? topTask(taskMap(tasks), decision.taskId) : null;
  const bot = top && bots.find((one) => one.id === top.botId);
  if (!bot || !(top.from?.nodeId === bot.nodeId || hasCard(bot.nodeId))) { openDecisionPage(decision); return; }
  dispatchBotRoute({ type: 'bot', botId: bot.id, decisionId: decision.id });
  for (const listener of [...openings]) listener(decision.id);
}

/** A top task's page, beside the Bot it belongs to. `botId`: whose it is when this window has not read it. */
export function openBotTask(taskId: string, stepId?: string, botId?: string): void {
  const owner = getWorkStore().snapshot.tasks.find((task) => task.id === taskId)?.botId ?? botId;
  if (owner) dispatchBotRoute({ type: 'task', taskId, stepId, botId: owner });
}
