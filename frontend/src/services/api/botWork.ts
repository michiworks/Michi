import {
  BOT_WORK_ROUTES,
  type BotConversationPlace,
  type BotMemory,
  type BotProfile,
  type BotProfileInput,
  type BotRoutine,
  type BotsSnapshot,
  type DecisionDto,
  type SayOutcome,
  type WorkEdit,
  type WorkTaskDto,
} from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { backendEntityId, entityConnectionId, serverEntityId } from '../../config/backendIdentity';
import { mapBotPayload } from '../../state/bots/botIdentity';
import { backendFetch } from './backendRequest';
import { HttpResponseError, jsonResponse } from './httpError';

/**
 * The Bots' work model (shared/src/botWork.ts BOT_WORK_ROUTES): the one module
 * that calls its routes. A Bot lives on one machine and its ids say which, so
 * each call goes to the machine of the id it names; what comes back has that
 * machine's ids as the window writes them (state/bots/botIdentity.ts).
 */

export type WorkTree = Pick<BotsSnapshot, 'tasks' | 'decisions' | 'talk'>;
export interface SayInput {
  text: string;
  /** Typed under this open question. */
  decisionId?: string;
  attachments?: Array<{ name: string; absPath: string }>;
}
/** One of the question's options by its index, or the person's own words. */
export type AnswerInput = { option: number; text?: undefined } | { text: string; option?: undefined };

const JSON_HEADERS = { 'Content-Type': 'application/json' };

interface Call<T> {
  route: string;
  /** What fills the route's `:name` parts. The first one says which machine is asked, unless `connectionId` does. */
  ids?: Record<string, string>;
  connectionId?: string;
  method?: 'POST' | 'PATCH';
  body?: unknown;
  signal?: AbortSignal;
  /** Names it in an error that has no words of its own. */
  operation: string;
  pick: (body: Record<string, unknown>) => T | undefined;
}

async function call<T>({ route, ids = {}, connectionId = entityConnectionId(Object.values(ids)[0] ?? ''), method, body, signal, operation, pick }: Call<T>): Promise<T> {
  const path = route.replace(/:([A-Za-z]+)/g, (_, name: string) => encodeURIComponent(serverEntityId(ids[name] ?? '', connectionId)));
  const response = await backendFetch(`${backendApiBase(connectionId)}${path}`, {
    ...(signal && { signal }),
    ...(method && { method, headers: JSON_HEADERS, body: JSON.stringify(mapBotPayload(body ?? {}, connectionId, 'server')) }),
  }, { mapPayload: false });
  const answer = await jsonResponse(response, operation);
  const value = answer && typeof answer === 'object' ? pick(answer as Record<string, unknown>) : undefined;
  if (value === undefined) throw new HttpResponseError(`${operation} returned no data`, response.status);
  return mapBotPayload(value, connectionId, 'renderer');
}

const pickTask = (body: Record<string, unknown>) => body.task as WorkTaskDto | undefined;
const pickBot = (body: Record<string, unknown>) => body.bot as BotProfile | undefined;
/** An answer that carries nothing. */
const answered = () => null;
const pickRoutines = (body: Record<string, unknown>) => (Array.isArray(body.routines) ? body.routines as BotRoutine[] : undefined);

/** Every Bot of one machine, and what it works on. */
export async function fetchBotsSnapshot(connectionId: string, signal?: AbortSignal): Promise<BotsSnapshot> {
  const snapshot = await call({ route: BOT_WORK_ROUTES.snapshot, connectionId, signal, operation: 'Bots', pick: (b): BotsSnapshot | undefined => (
    Array.isArray(b.bots) && Array.isArray(b.tasks) && Array.isArray(b.decisions)
      ? {
          bots: b.bots, tasks: b.tasks, decisions: b.decisions, now: (b.now ?? {}) as BotsSnapshot['now'],
          made: Array.isArray(b.made) ? b.made : [], talk: Array.isArray(b.talk) ? b.talk : [],
          suggestions: Array.isArray(b.suggestions) ? b.suggestions : [],
        }
      : undefined) });
  // Keyed by task.
  return { ...snapshot, now: Object.fromEntries(Object.entries(snapshot.now).map(([taskId, now]) => [backendEntityId(connectionId, taskId), now])) };
}

/** The whole tree `taskId` is in. */
export function fetchWorkTree(taskId: string, signal?: AbortSignal): Promise<WorkTree> {
  return call({ route: BOT_WORK_ROUTES.tree, ids: { taskId }, signal, operation: 'Task', pick: (b) => (
    Array.isArray(b.tasks) && Array.isArray(b.decisions) ? { tasks: b.tasks, decisions: b.decisions, talk: Array.isArray(b.talk) ? b.talk : [] } : undefined) });
}

/** Where Bot mode shows a conversation; null for one that is no live Bot's. */
export function fetchConversationPlace(nodeId: string, signal?: AbortSignal): Promise<BotConversationPlace | null> {
  return call({ route: BOT_WORK_ROUTES.place, ids: { nodeId }, signal, operation: 'Conversation',
    pick: (b) => (b.place === undefined ? undefined : b.place as BotConversationPlace | null) });
}

/** Opens a task in the person's own words. */
export function openWorkTask(botId: string, text: string): Promise<WorkTaskDto> {
  return call({ route: BOT_WORK_ROUTES.open, ids: { botId }, method: 'POST', body: { text }, operation: 'Add a task', pick: pickTask });
}

export function startSuggestion(suggestionId: string): Promise<WorkTaskDto> {
  return call({ route: BOT_WORK_ROUTES.start, ids: { suggestionId }, method: 'POST', operation: 'Start', pick: pickTask });
}

/** `dismissed: false` takes it back. */
export async function dismissSuggestion(suggestionId: string, dismissed: boolean): Promise<void> {
  await call({ route: BOT_WORK_ROUTES.dismiss, ids: { suggestionId }, method: 'POST', body: { dismissed }, operation: 'Not this', pick: answered });
}

export function sayToWork(taskId: string, input: SayInput): Promise<SayOutcome> {
  return call({ route: BOT_WORK_ROUTES.say, ids: { taskId }, method: 'POST', body: input, operation: 'Message', pick: (b) => b.how as SayOutcome | undefined });
}

export function haltWork(taskId: string): Promise<WorkTaskDto> {
  return call({ route: BOT_WORK_ROUTES.halt, ids: { taskId }, method: 'POST', operation: 'Stop', pick: pickTask });
}

export function resumeWork(taskId: string): Promise<WorkTaskDto> {
  return call({ route: BOT_WORK_ROUTES.resume, ids: { taskId }, method: 'POST', operation: 'Go on', pick: pickTask });
}

export function closeWork(taskId: string, outcome: 'done' | 'dropped'): Promise<WorkTaskDto> {
  return call({ route: BOT_WORK_ROUTES.close, ids: { taskId }, method: 'POST', body: { outcome }, operation: 'Close', pick: pickTask });
}

/** News of one machine's Bots was seen. */
export async function markWorkSeen(connectionId: string, input: { taskIds: readonly string[]; decisionIds: readonly string[] }): Promise<void> {
  await call({ route: BOT_WORK_ROUTES.seen, connectionId, method: 'POST', body: input, operation: 'Seen', pick: answered });
}

export function answerDecision(decisionId: string, input: AnswerInput): Promise<DecisionDto> {
  return call({ route: BOT_WORK_ROUTES.answer, ids: { decisionId }, method: 'POST', body: input, operation: 'Answer', pick: (b) => b.decision as DecisionDto | undefined });
}

/** A new Bot, on the machine it will live on. */
export function createBotProfile(connectionId: string, input: BotProfileInput): Promise<BotProfile> {
  return call({ route: BOT_WORK_ROUTES.profiles, connectionId, method: 'POST', body: input, operation: 'New Bot', pick: pickBot });
}

export function updateBotProfile(botId: string, input: Partial<BotProfileInput> & { expectRevision: number }): Promise<BotProfile> {
  return call({ route: BOT_WORK_ROUTES.profile, ids: { botId }, method: 'PATCH', body: input, operation: 'Bot', pick: pickBot });
}

/** `archived: false` takes it back. */
export function archiveBotProfile(botId: string, archived: boolean): Promise<BotProfile> {
  return call({ route: BOT_WORK_ROUTES.archive, ids: { botId }, method: 'POST', body: { archived }, operation: 'Archive Bot', pick: pickBot });
}

export function fetchBotRoutines(botId: string, signal?: AbortSignal): Promise<BotRoutine[]> {
  return call({ route: BOT_WORK_ROUTES.routines, ids: { botId }, signal, operation: 'Routines', pick: pickRoutines });
}

export function setBotRoutine(botId: string, jobId: string, enabled: boolean): Promise<BotRoutine[]> {
  return call({ route: BOT_WORK_ROUTES.routine, ids: { botId, jobId }, method: 'PATCH', body: { enabled }, operation: 'Routine', pick: pickRoutines });
}

export function runBotRoutine(botId: string, jobId: string): Promise<boolean> {
  return call({ route: BOT_WORK_ROUTES.runRoutine, ids: { botId, jobId }, method: 'POST', operation: 'Run', pick: (b) => (
    typeof b.started === 'boolean' ? b.started : undefined) });
}

/** Hands a note pinned on a made page to its Bot; the note is on the page already. */
export function commentOnMade(pageId: string, noteId: string): Promise<{ taskId: string; how: SayOutcome }> {
  return call({ route: BOT_WORK_ROUTES.comment, ids: { pageId }, method: 'POST', body: { noteId }, operation: 'Comment', pick: (b) => (
    typeof b.taskId === 'string' ? { taskId: b.taskId, how: b.how as SayOutcome } : undefined) });
}

export function fetchMadeEdits(pageId: string, signal?: AbortSignal): Promise<WorkEdit[]> {
  return call({ route: BOT_WORK_ROUTES.edits, ids: { pageId }, signal, operation: 'Versions', pick: (b) => (Array.isArray(b.edits) ? b.edits as WorkEdit[] : undefined) });
}

/** -1 is how it was before. Refused (409) when those words were changed since. */
export function pickEditVersion(editId: string, version: number): Promise<WorkEdit> {
  return call({ route: BOT_WORK_ROUTES.pick, ids: { editId }, method: 'POST', body: { version }, operation: 'Version', pick: (b) => b.edit as WorkEdit | undefined });
}

export function fetchBotMemory(botId: string, signal?: AbortSignal): Promise<BotMemory> {
  return call({ route: BOT_WORK_ROUTES.memory, ids: { botId }, signal, operation: 'Memory', pick: (b) => (
    Array.isArray(b.topics) && Array.isArray(b.also) && typeof b.notes === 'number' ? { topics: b.topics, also: b.also, notes: b.notes } : undefined) });
}

/** One short line for a failed action: the server's own words when it gave some, else `fallback`. */
export function workError(error: unknown, fallback: string): string {
  const said = error instanceof HttpResponseError ? error.serverMessage?.trim() : '';
  return said ? said.split('\n')[0]!.trim() : fallback;
}
