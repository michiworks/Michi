import type {
  BotProfile, BotProfileInput, BotRoutine, BotsChangedEvent, BotsSnapshot, DecisionDto, SayOutcome, WorkNow, WorkTaskDto,
} from 'michi-shared';
import {
  answerDecision, archiveBotProfile, closeWork, createBotProfile, dismissSuggestion, fetchBotRoutines, fetchBotsSnapshot, fetchWorkTree,
  haltWork, markWorkSeen, openWorkTask, resumeWork, startSuggestion, runBotRoutine, sayToWork, setBotRoutine, updateBotProfile, workError,
  type AnswerInput, type SayInput, type WorkTree,
} from '../../services/api/botWork';
import { HttpResponseError } from '../../services/api/httpError';
import { subscribeBotsChanged } from './botsChangedFeed';
import { keep } from './workKeep';
import { answered, closed, halted, resumed, withBot, withTask, withoutSuggestion, type WorkChangeFn, type WorkView } from './workOptimistic';

/**
 * What Bot mode shows of the backend's Bots: one BotsSnapshot per window,
 * read while Bot mode is open and again when the feed says it changed.
 *
 * What the server said and what the person just did are kept apart. A read
 * replaces the first; an action lies over it until a read that started after
 * the action settled has it. So a slow read cannot put back what an action
 * changed, and an action that fails uncovers what the server says now.
 *
 * Components read it through workHooks.ts.
 */

export type WorkStatus = 'idle' | 'loading' | 'ready' | 'error';

/** A tree the snapshot does not carry: a task closed long ago. missing: it is gone. */
export interface WorkTreeEntry extends WorkTree { status: 'loading' | 'ready' | 'error' | 'missing' }
export interface RoutinesEntry { status: 'loading' | 'ready' | 'error'; routines: BotRoutine[] }

export type WorkAction = 'open' | 'start' | 'dismiss' | 'say' | 'halt' | 'resume' | 'close' | 'answer' | 'seen' | 'create' | 'update' | 'archive' | 'setRoutine' | 'runRoutine';

/** An action that did not go through. `text`: what the person typed, kept until it is sent or dismissed. */
export interface WorkFailure {
  id: string;
  action: WorkAction;
  /** The task, decision, Bot or routine; 'new' for a Bot being made. */
  target: string;
  error: string;
  text?: string;
  /** say: what it was typed under. */
  decisionId?: string;
  attachments?: SayInput['attachments'];
}

/** Actions never reject: a caller clears its field on `ok` and leaves it alone otherwise. */
export type WorkResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface WorkStoreState {
  /** error: the last read failed; the snapshot is then the one before it, or empty. */
  status: WorkStatus;
  snapshot: BotsSnapshot;
  trees: Readonly<Record<string, WorkTreeEntry>>;
  routines: Readonly<Record<string, RoutinesEntry>>;
  failures: readonly WorkFailure[];
}

const EMPTY: BotsSnapshot = { bots: [], tasks: [], decisions: [], now: {}, made: [], talk: [], suggestions: [] };
const INITIAL: WorkStoreState = { status: 'idle', snapshot: EMPTY, trees: {}, routines: {}, failures: [] };

let state: WorkStoreState = INITIAL;
const listeners = new Set<() => void>();

export const getWorkStore = (): WorkStoreState => state;

export function subscribeWorkStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function set(patch: Partial<WorkStoreState>): void {
  const next = keep(state, { ...state, ...patch });
  if (next === state) return;
  state = next;
  for (const listener of [...listeners]) listener();
}

// ---------------------------------------------------------------- what the server said, and what lies over it

/** One clock for reads and actions: which started, or settled, first. */
let clock = 0;
const tick = () => ++clock;

interface Read<T> { data: T; seq: number }
let base: Read<BotsSnapshot> = { data: EMPTY, seq: 0 };
/** Trees on screen that the snapshot does not carry. */
const trees = new Map<string, { watchers: number; status: WorkTreeEntry['status']; read: Read<WorkTree> }>();

const carries = (taskId: string) => base.data.tasks.some((task) => task.id === taskId);
/** Bots whose routines are on screen, and how many times. */
const routineWatchers = new Map<string, number>();

interface Overlay { change: WorkChangeFn; settled: number | null }
let overlays: Overlay[] = [];

const missedBy = (seq: number) => overlays.filter((overlay) => overlay.settled === null || overlay.settled > seq);

/** Lays the actions over what was read, and tells the window. */
function show(patch: Partial<WorkStoreState> = {}): void {
  const oldest = Math.min(base.seq, ...[...trees.values()].map((tree) => tree.read.seq));
  overlays = missedBy(oldest);
  const over = (view: WorkView, seq: number) => missedBy(seq).reduce((under, overlay) => overlay.change(under), view);
  const treeEntry = ({ status, read }: { status: WorkTreeEntry['status']; read: Read<WorkTree> }): WorkTreeEntry => {
    const { tasks, decisions } = over({ bots: [], suggestions: [], ...read.data }, read.seq);
    return { status, tasks, decisions, talk: read.data.talk };
  };
  set({
    snapshot: { ...base.data, ...over(base.data, base.seq) },
    trees: Object.fromEntries([...trees].map(([id, tree]) => [id, treeEntry(tree)])),
    ...patch,
  });
}

// ---------------------------------------------------------------- the snapshot

const REFRESH_DELAY_MS = 40;
let opened = 0;
let feedOff: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let reading: AbortController | null = null;
/** Something changed while a read was out: it may not have it. */
let again = false;
/** What tasks came to be at since the read that is out started. */
const nowSince = new Map<string, WorkNow | null>();

function withNow(now: BotsSnapshot['now'], changes: Iterable<[string, WorkNow | null]>): BotsSnapshot['now'] {
  const next = { ...now };
  for (const [taskId, at] of changes) if (at) next[taskId] = at; else delete next[taskId];
  return next;
}

/** Reads now, in place of a read that is out. */
function readSnapshot(): Promise<void> {
  stopReading();
  const mine = new AbortController();
  reading = mine;
  nowSince.clear();
  const seq = tick();
  if (base.seq === 0) set({ status: 'loading' });
  const done = (status: WorkStatus) => {
    reading = null;
    show({ status });
    if (again) requestRead();
  };
  return fetchBotsSnapshot(mine.signal).then((data) => {
    if (reading !== mine) return;
    base = { data: keep(base.data, { ...data, now: withNow(data.now, nowSince) }), seq };
    done('ready');
    for (const [id, tree] of trees) if (tree.watchers && !carries(id)) void readTree(id);
    for (const botId of routineWatchers.keys()) void readRoutines(botId);
  }, () => {
    if (reading === mine) done('error');
  });
}

function stopReading(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  reading?.abort();
  reading = null;
  again = false;
}

/** Reads soon: what comes together is one read, and what comes during a read is one more after it. */
function requestRead(): void {
  if (!opened) return;
  if (reading) { again = true; return; }
  timer ??= setTimeout(() => { void readSnapshot(); }, REFRESH_DELAY_MS);
}

/** The frame came as JSON: one that does not say which task, or what it is at, is ignored. */
function isNowChange(value: BotsChangedEvent['now']): value is NonNullable<BotsChangedEvent['now']> {
  if (!value || typeof value.taskId !== 'string' || !value.taskId) return false;
  const { now } = value;
  return now === null || (typeof now === 'object' && typeof now.text === 'string' && typeof now.n === 'number' && typeof now.at === 'number');
}

function noteChanged(event: BotsChangedEvent): void {
  if (event.change === 'work' || event.change === 'bot') requestRead();
  if (event.change !== 'now' || !isNowChange(event.now)) return;
  const change: [string, WorkNow | null] = [event.now.taskId, event.now.now];
  if (reading) nowSince.set(...change);
  base = { ...base, data: { ...base.data, now: withNow(base.data.now, [change]) } };
  show();
}

/**
 * Bot mode is open until the returned function is called: the snapshot is
 * read, and kept current by the feed. Opened twice it is still one read.
 */
export function openWork(): () => void {
  opened += 1;
  if (opened === 1) {
    // A feed that reopens may have missed anything, the read that was out included.
    feedOff = subscribeBotsChanged({ changed: noteChanged, reopened: () => { void readSnapshot(); } });
    void readSnapshot();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    opened -= 1;
    if (opened) return;
    feedOff?.();
    feedOff = null;
    stopReading();
    if (state.status === 'loading') set({ status: 'idle' });
  };
}

/** Try again after an error. */
export const reloadWork = (): Promise<void> => (opened ? readSnapshot() : Promise.resolve());

// ---------------------------------------------------------------- older trees, routines, closed tasks

function readTree(taskId: string): Promise<void> {
  const seq = tick();
  const land = (status: WorkTreeEntry['status'], data?: WorkTree) => {
    const tree = trees.get(taskId);
    if (!tree || tree.read.seq > seq) return;
    trees.set(taskId, { ...tree, status, read: data ? { data: keep(tree.read.data, data), seq } : tree.read });
    show();
  };
  return fetchWorkTree(taskId).then((data) => land('ready', data), (error: unknown) => {
    land(error instanceof HttpResponseError && error.status === 404 ? 'missing' : 'error');
  });
}

/** Keeps the tree of a task the snapshot does not carry, until the returned function is called. */
export function watchTree(taskId: string): () => void {
  const known = trees.get(taskId);
  trees.set(taskId, known ? { ...known, watchers: known.watchers + 1 } : { watchers: 1, status: 'loading', read: { data: { tasks: [], decisions: [], talk: [] }, seq: 0 } });
  if (!known) { show(); void readTree(taskId); }
  let released = false;
  return () => {
    const tree = trees.get(taskId);
    if (released || !tree) return;
    released = true;
    if (tree.watchers > 1) { trees.set(taskId, { ...tree, watchers: tree.watchers - 1 }); return; }
    trees.delete(taskId);
    show();
  };
}

const routinesLanded = new Map<string, number>();

function landRoutines(botId: string, seq: number, entry: Partial<RoutinesEntry> & Pick<RoutinesEntry, 'status'>): void {
  if ((routinesLanded.get(botId) ?? 0) > seq) return;
  if (entry.routines) routinesLanded.set(botId, seq);
  set({ routines: { ...state.routines, [botId]: { ...(state.routines[botId] ?? { routines: [] }), ...entry } } });
}

function readRoutines(botId: string): Promise<void> {
  const seq = tick();
  if (!state.routines[botId]) landRoutines(botId, seq, { status: 'loading' });
  return fetchBotRoutines(botId).then((routines) => landRoutines(botId, seq, { status: 'ready', routines }),
    () => landRoutines(botId, seq, { status: 'error' }));
}

/** Reads a Bot's routines, and again with each snapshot, until the returned function is called. */
export function watchRoutines(botId: string): () => void {
  routineWatchers.set(botId, (routineWatchers.get(botId) ?? 0) + 1);
  if (routineWatchers.get(botId) === 1) void readRoutines(botId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (routineWatchers.get(botId) ?? 1) - 1;
    if (left) routineWatchers.set(botId, left); else routineWatchers.delete(botId);
  };
}

// ---------------------------------------------------------------- actions

interface Act<T> {
  action: WorkAction;
  target: string;
  /** Actions of one lane go out one after another. Default: the action's own, per target. */
  lane?: string;
  /** What is sent: the same again while it is out is not sent again. */
  payload?: unknown;
  /** What the person typed. */
  typed?: Pick<WorkFailure, 'text' | 'decisionId' | 'attachments'>;
  fallback: string;
  send: () => Promise<T>;
  /** Shown at once, and taken back when it fails. */
  change?: WorkChangeFn;
  /** Shown once the server answered. */
  landed?: (value: T) => WorkChangeFn | void;
}

interface Sent { key: string; promise: Promise<WorkResult<unknown>> }
const lanes = new Map<string, Sent>();
let failureSeq = 0;

function act<T>({ action, target, lane = `${action}:${target}`, payload, typed, fallback, send, change, landed }: Act<T>): Promise<WorkResult<T>> {
  const key = JSON.stringify([action, target, payload]);
  // Only the last of a lane counts as the same: on, off, on ends on.
  const last = lanes.get(lane);
  if (last?.key === key) return last.promise as Promise<WorkResult<T>>;

  const overlay: Overlay | null = change ? { change, settled: null } : null;
  if (overlay) overlays = [...overlays, overlay];
  show({
    // A new try takes the old error away, but never other words that were not sent.
    failures: state.failures.filter((failure) => failure.action !== action || failure.target !== target
      || (failure.text !== undefined && failure.text !== typed?.text)),
  });

  let mine: Sent | null = null;
  const run = async (): Promise<WorkResult<T>> => {
    let result: WorkResult<T>;
    let failures = state.failures;
    try {
      const value = await send();
      result = { ok: true, value };
      const settled = tick();
      if (overlay) overlay.settled = settled;
      const after = landed?.(value);
      if (after) overlays = [...overlays, { change: after, settled }];
      failures = state.failures;
    } catch (error) {
      result = { ok: false, error: workError(error, fallback) };
      overlays = overlays.filter((item) => item !== overlay);
      failures = [...state.failures, { id: `failure-${++failureSeq}`, action, target, error: result.error, ...typed }];
    }
    if (lanes.get(lane) === mine) lanes.delete(lane);
    show({ failures });
    // The server's side of it, and what a refusal says this window had wrong.
    requestRead();
    return result;
  };
  const promise = last ? last.promise.then(run) : run();
  mine = { key, promise };
  lanes.set(lane, mine);
  return promise;
}

/** A task in the person's own words. */
function open(botId: string, text: string): Promise<WorkResult<WorkTaskDto>> {
  return act({ action: 'open', target: botId, payload: text, fallback: 'Couldn’t add it.', send: () => openWorkTask(botId, text), landed: withTask });
}

const suggestionLane = (id: string) => `suggestion:${id}`;

/** What a Bot suggested becomes a task. */
function start(suggestionId: string): Promise<WorkResult<WorkTaskDto>> {
  return act({
    action: 'start', target: suggestionId, lane: suggestionLane(suggestionId), fallback: 'Couldn’t start it.',
    send: () => startSuggestion(suggestionId), change: withoutSuggestion(suggestionId), landed: withTask,
  });
}

/** `dismissed: false` takes it back. */
function dismiss(suggestionId: string, dismissed: boolean): Promise<WorkResult<void>> {
  return act({
    action: 'dismiss', target: suggestionId, lane: suggestionLane(suggestionId), payload: dismissed, fallback: dismissed ? 'Couldn’t put it away.' : 'Couldn’t take it back.',
    send: () => dismissSuggestion(suggestionId, dismissed), ...(dismissed && { change: withoutSuggestion(suggestionId) }),
  });
}

function say(taskId: string, input: SayInput): Promise<WorkResult<SayOutcome>> {
  return act({ action: 'say', target: taskId, payload: input, typed: input, fallback: 'Couldn’t send it.', send: () => sayToWork(taskId, input) });
}

const taskLane = (taskId: string) => `task:${taskId}`;

/** Stops the task and everything in it. */
function halt(taskId: string): Promise<WorkResult<WorkTaskDto>> {
  return act({
    action: 'halt', target: taskId, lane: taskLane(taskId), fallback: 'Couldn’t stop it.', send: () => haltWork(taskId), change: halted(taskId, Date.now()),
  });
}

function resume(taskId: string): Promise<WorkResult<WorkTaskDto>> {
  return act({ action: 'resume', target: taskId, lane: taskLane(taskId), fallback: 'Couldn’t go on.', send: () => resumeWork(taskId), change: resumed(taskId) });
}

function close(taskId: string, outcome: 'done' | 'dropped'): Promise<WorkResult<WorkTaskDto>> {
  return act({
    action: 'close', target: taskId, lane: taskLane(taskId), payload: outcome, fallback: 'Couldn’t close it.',
    send: () => closeWork(taskId, outcome), change: closed(taskId, outcome, Date.now()),
  });
}

/** Answers an open question, or changes what its Bot decided. */
function answer(decisionId: string, input: AnswerInput): Promise<WorkResult<DecisionDto>> {
  return act({
    action: 'answer', target: decisionId, payload: input, typed: input.text === undefined ? undefined : { text: input.text }, fallback: 'Couldn’t send the answer.',
    send: () => answerDecision(decisionId, input), change: answered(decisionId, input, Date.now()),
  });
}

/** News on screen was seen. Not shown before the server has it, so what is being read does not vanish on a guess. */
async function seen(input: { taskIds?: readonly string[]; decisionIds?: readonly string[] }): Promise<WorkResult<void>> {
  const { taskIds = [], decisionIds = [] } = input;
  if (!taskIds.length && !decisionIds.length) return { ok: true, value: undefined };
  return act({ action: 'seen', target: 'news', payload: [taskIds, decisionIds], fallback: 'Couldn’t mark it seen.', send: () => markWorkSeen({ taskIds, decisionIds }) });
}

const botLane = (botId: string) => `bot:${botId}`;

function create(input: BotProfileInput): Promise<WorkResult<BotProfile>> {
  return act({ action: 'create', target: 'new', payload: input, fallback: 'Couldn’t make it.', send: () => createBotProfile(input), landed: withBot });
}

/** Changes the named fields. Edits of one Bot go out in turn, each on the revision the one before it left. */
function update(botId: string, input: Partial<BotProfileInput>): Promise<WorkResult<BotProfile>> {
  return act({
    action: 'update', target: botId, lane: botLane(botId), payload: input, fallback: 'Couldn’t save it.',
    send: async () => {
      const bot = state.snapshot.bots.find((row) => row.id === botId);
      if (!bot) throw new Error('The Bot is not here');
      return updateBotProfile(botId, { ...input, expectRevision: bot.revision });
    },
    landed: withBot,
  });
}

/** `archived: false` takes it back. */
function archive(botId: string, archived: boolean): Promise<WorkResult<BotProfile>> {
  return act({
    action: 'archive', target: botId, lane: botLane(botId), payload: archived, fallback: archived ? 'Couldn’t archive it.' : 'Couldn’t take it back.',
    send: () => archiveBotProfile(botId, archived), landed: withBot,
  });
}

function setRoutine(botId: string, jobId: string, enabled: boolean): Promise<WorkResult<BotRoutine[]>> {
  return act({
    action: 'setRoutine', target: jobId, payload: enabled, fallback: 'Couldn’t change it.', send: () => setBotRoutine(botId, jobId, enabled),
    landed: (routines) => landRoutines(botId, tick(), { status: 'ready', routines }),
  });
}

/** `false`: it was not started, because it runs already. */
function runRoutine(botId: string, jobId: string): Promise<WorkResult<boolean>> {
  return act({
    action: 'runRoutine', target: jobId, fallback: 'Couldn’t run it.', send: () => runBotRoutine(botId, jobId),
    landed: () => { void readRoutines(botId); },
  });
}

export const workActions = { open, start, dismiss, say, halt, resume, close, answer, seen, create, update, archive, setRoutine, runRoutine } as const;

/** The error was read, or its words are back in a field. */
export function dismissWorkFailure(id: string): void {
  set({ failures: state.failures.filter((failure) => failure.id !== id) });
}

/** @testonly */
export function resetWorkStoreForTests(): void {
  stopReading();
  feedOff?.();
  feedOff = null;
  opened = 0;
  state = INITIAL;
  base = { data: EMPTY, seq: 0 };
  overlays = [];
  clock = 0;
  trees.clear();
  nowSince.clear();
  routineWatchers.clear();
  routinesLanded.clear();
  lanes.clear();
  listeners.clear();
}
