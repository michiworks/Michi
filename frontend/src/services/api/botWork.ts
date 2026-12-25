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
import { backendApiBase, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';
import { HttpResponseError, jsonResponse } from './httpError';

/**
 * The Bots' work model (shared/src/botWork.ts BOT_WORK_ROUTES): the one module
 * that calls its routes. Bots live on the backend that serves this window, so
 * ids pass as the backend names them. state/bots/workStore.ts is its caller.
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

/** A route with its `:name` parts filled, under this backend's /api. */
function url(route: string, params: Record<string, string> = {}, query: Record<string, number | undefined> = {}): string {
  const path = route.replace(/:([A-Za-z]+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ''));
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));
  const qs = search.toString();
  return `${backendApiBase(LOCAL_BACKEND_CONNECTION_ID)}${path}${qs ? `?${qs}` : ''}`;
}

const init = (signal?: AbortSignal): RequestInit => (signal ? { signal } : {});
const send = (method: 'POST' | 'PATCH', body: unknown = {}): RequestInit => ({ method, headers: JSON_HEADERS, body: JSON.stringify(body) });

async function read<T>(response: Response, operation: string, pick: (body: Record<string, unknown>) => T | undefined): Promise<T> {
  const body = await jsonResponse(response, operation);
  const value = body && typeof body === 'object' ? pick(body as Record<string, unknown>) : undefined;
  if (value === undefined) throw new HttpResponseError(`${operation} returned no data`, response.status);
  return value;
}

const pickTask = (body: Record<string, unknown>) => body.task as WorkTaskDto | undefined;
const pickBot = (body: Record<string, unknown>) => body.bot as BotProfile | undefined;
const pickRoutines = (body: Record<string, unknown>) => (Array.isArray(body.routines) ? body.routines as BotRoutine[] : undefined);

export async function fetchBotsSnapshot(signal?: AbortSignal): Promise<BotsSnapshot> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.snapshot), init(signal)), 'Bots', (b) => (
    Array.isArray(b.bots) && Array.isArray(b.tasks) && Array.isArray(b.decisions)
      ? {
          bots: b.bots, tasks: b.tasks, decisions: b.decisions, now: (b.now ?? {}) as BotsSnapshot['now'],
          made: Array.isArray(b.made) ? b.made : [], talk: Array.isArray(b.talk) ? b.talk : [],
          suggestions: Array.isArray(b.suggestions) ? b.suggestions : [],
        }
      : undefined));
}

/** The whole tree `taskId` is in. */
export async function fetchWorkTree(taskId: string, signal?: AbortSignal): Promise<WorkTree> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.tree, { taskId }), init(signal)), 'Task', (b) => (
    Array.isArray(b.tasks) && Array.isArray(b.decisions) ? { tasks: b.tasks, decisions: b.decisions, talk: Array.isArray(b.talk) ? b.talk : [] } : undefined));
}

/** Where Bot mode shows a conversation; null for one that is no live Bot's. */
export async function fetchConversationPlace(nodeId: string, signal?: AbortSignal): Promise<BotConversationPlace | null> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.place, { nodeId }), init(signal)), 'Conversation',
    (b) => (b.place === undefined ? undefined : b.place as BotConversationPlace | null));
}

/** Opens a task in the person's own words. */
export async function openWorkTask(botId: string, text: string): Promise<WorkTaskDto> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.open, { botId }), send('POST', { text })), 'Add a task', pickTask);
}

export async function startSuggestion(suggestionId: string): Promise<WorkTaskDto> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.start, { suggestionId }), send('POST')), 'Start', pickTask);
}

/** `dismissed: false` takes it back. */
export async function dismissSuggestion(suggestionId: string, dismissed: boolean): Promise<void> {
  await jsonResponse(await backendFetch(url(BOT_WORK_ROUTES.dismiss, { suggestionId }), send('POST', { dismissed })), 'Not this');
}

export async function sayToWork(taskId: string, input: SayInput): Promise<SayOutcome> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.say, { taskId }), send('POST', input)), 'Message', (b) => b.how as SayOutcome | undefined);
}

export async function haltWork(taskId: string): Promise<WorkTaskDto> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.halt, { taskId }), send('POST')), 'Stop', pickTask);
}

export async function resumeWork(taskId: string): Promise<WorkTaskDto> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.resume, { taskId }), send('POST')), 'Go on', pickTask);
}

export async function closeWork(taskId: string, outcome: 'done' | 'dropped'): Promise<WorkTaskDto> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.close, { taskId }), send('POST', { outcome })), 'Close', pickTask);
}

export async function markWorkSeen(input: { taskIds: readonly string[]; decisionIds: readonly string[] }): Promise<void> {
  await jsonResponse(await backendFetch(url(BOT_WORK_ROUTES.seen), send('POST', input)), 'Seen');
}

export async function answerDecision(decisionId: string, input: AnswerInput): Promise<DecisionDto> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.answer, { decisionId }), send('POST', input)), 'Answer', (b) => b.decision as DecisionDto | undefined);
}

export async function createBotProfile(input: BotProfileInput): Promise<BotProfile> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.profiles), send('POST', input)), 'New Bot', pickBot);
}

export async function updateBotProfile(botId: string, input: Partial<BotProfileInput> & { expectRevision: number }): Promise<BotProfile> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.profile, { botId }), send('PATCH', input)), 'Bot', pickBot);
}

/** `archived: false` takes it back. */
export async function archiveBotProfile(botId: string, archived: boolean): Promise<BotProfile> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.archive, { botId }), send('POST', { archived })), 'Archive Bot', pickBot);
}

export async function fetchBotRoutines(botId: string, signal?: AbortSignal): Promise<BotRoutine[]> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.routines, { botId }), init(signal)), 'Routines', pickRoutines);
}

export async function setBotRoutine(botId: string, jobId: string, enabled: boolean): Promise<BotRoutine[]> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.routine, { botId, jobId }), send('PATCH', { enabled })), 'Routine', pickRoutines);
}

export async function runBotRoutine(botId: string, jobId: string): Promise<boolean> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.runRoutine, { botId, jobId }), send('POST')), 'Run', (b) => (
    typeof b.started === 'boolean' ? b.started : undefined));
}

/** Hands a note pinned on a made page to its Bot; the note is on the page already. */
export async function commentOnMade(pageId: string, noteId: string): Promise<{ taskId: string; how: SayOutcome }> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.comment, { pageId }), send('POST', { noteId })), 'Comment', (b) => (
    typeof b.taskId === 'string' ? { taskId: b.taskId, how: b.how as SayOutcome } : undefined));
}

export async function fetchMadeEdits(pageId: string, signal?: AbortSignal): Promise<WorkEdit[]> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.edits, { pageId }), init(signal)), 'Versions', (b) => (Array.isArray(b.edits) ? b.edits as WorkEdit[] : undefined));
}

/** -1 is how it was before. Refused (409) when those words were changed since. */
export async function pickEditVersion(editId: string, version: number): Promise<WorkEdit> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.pick, { editId }), send('POST', { version })), 'Version', (b) => b.edit as WorkEdit | undefined);
}

export async function fetchBotMemory(botId: string, signal?: AbortSignal): Promise<BotMemory> {
  return read(await backendFetch(url(BOT_WORK_ROUTES.memory, { botId }), init(signal)), 'Memory', (b) => (
    Array.isArray(b.topics) && Array.isArray(b.also) && typeof b.notes === 'number' ? { topics: b.topics, also: b.also, notes: b.notes } : undefined));
}

/** One short line for a failed action: the server's own words when it gave some, else `fallback`. */
export function workError(error: unknown, fallback: string): string {
  const said = error instanceof HttpResponseError ? error.serverMessage?.trim() : '';
  return said ? said.split('\n')[0]!.trim() : fallback;
}
