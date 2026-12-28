import type {
  BotProfile, BotProfileInput, BotRoutine, BotsChangedEvent, BotsSnapshot, DecisionDto, SayOutcome, WorkNow, WorkTaskDto,
} from 'michi-shared';
import {
  answerDecision, archiveBotProfile, closeWork, createBotProfile, dismissSuggestion, fetchBotRoutines, fetchBotsSnapshot, fetchWorkTree,
  haltWork, markWorkSeen, openWorkTask, resumeWork, startSuggestion, runBotRoutine, sayToWork, setBotRoutine, updateBotProfile, workError,
  type AnswerInput, type SayInput, type WorkTree,
} from '../../services/api/botWork';
import { LOCAL_BACKEND_CONNECTION_ID, entityConnectionId } from '../../config/backendIdentity';
import { HttpResponseError } from '../../services/api/httpError';
import { subscribeBotsChanged } from './botsChangedFeed';
import { keep } from './workKeep';
import { answered, closed, halted, resumed, withBot, withTask, withoutSuggestion, type WorkChangeFn, type WorkView } from './workOptimistic';

/**
 * What Bot mode shows of the Bots of every machine this window is on: each
 * machine's BotsSnapshot, read while Bot mode is open and again when that
 * machine's feed says it changed, and laid together as one. A Bot stays on its
 * machine and every id says which (botIdentity.ts), so a read, a failure or a
 * late answer of one never touches another's.
 *
 * What the server said and what the person just did are kept apart. A read
 * replaces the first; an action lies over it until a read that started after
 * the action settled has it. So a slow read cannot put back what an action
 * changed, and an action that fails uncovers what the server says now.
 *
 * Components read it through workHooks.ts.
 */

/** absent: the machine's Michi is one from before Bots. idle: not read, or no machine this window is on. */
export type WorkStatus = 'idle' | 'loading' | 'ready' | 'error' | 'absent';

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
  /** Of each machine, by connection, this one first. error: its last read failed; what it has in the snapshot is then from the one before it, or nothing. */
  machines: Readonly<Record<string, WorkStatus>>;
  /** Every machine's, this one's first. */
  snapshot: BotsSnapshot;
  trees: Readonly<Record<string, WorkTreeEntry>>;
  routines: Readonly<Record<string, RoutinesEntry>>;
  failures: readonly WorkFailure[];
}

const EMPTY: BotsSnapshot = { bots: [], tasks: [], decisions: [], now: {}, made: [], talk: [], suggestions: [] };
const INITIAL: WorkStoreState = { machines: { [LOCAL_BACKEND_CONNECTION_ID]: 'idle' }, snapshot: EMPTY, trees: {}, routines: {}, failures: [] };

let state: WorkStoreState = INITIAL;
const listeners = new Set<() => void>();

export const getWorkStore = (): WorkStoreState => state;

/** How the machine that has `id` was read; without an id, this one. */
export const workStatusOf = ({ machines }: Pick<WorkStoreState, 'machines'>, id?: string | null): WorkStatus =>
  machines[id ? entityConnectionId(id) : LOCAL_BACKEND_CONNECTION_ID] ?? 'idle';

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

/** One machine's Bots, as last read, and the read that is out. */
interface Machine {
  connectionId: string;
  status: WorkStatus;
  base: Read<BotsSnapshot>;
  timer: ReturnType<typeof setTimeout> | null;
  reading: AbortController | null;
  /** Something changed while a read was out: it may not have it. */
  again: boolean;
  /** What tasks came to be at since the read that is out started. */
  nowSince: Map<string, WorkNow | null>;
}
const machine = (connectionId: string): Machine =>
  ({ connectionId, status: 'idle', base: { data: EMPTY, seq: 0 }, timer: null, reading: null, again: false, nowSince: new Map() });
const here = machine(LOCAL_BACKEND_CONNECTION_ID);
let machines: readonly Machine[] = [here];
const machineOf = (connectionId: string) => machines.find((one) => one.connectionId === connectionId);

/** Trees on screen that the snapshot does not carry. */
const trees = new Map<string, { watchers: number; status: WorkTreeEntry['status']; read: Read<WorkTree> }>();

const carries = ({ base }: Machine, taskId: string) => base.data.tasks.some((task) => task.id === taskId);
/** Bots whose routines are on screen, and how many times. */
const routineWatchers = new Map<string, number>();

interface Overlay { connectionId: string; change: WorkChangeFn; settled: number | null }
let overlays: Overlay[] = [];

const missedBy = (connectionId: string, seq: number) =>
  overlays.filter((overlay) => overlay.connectionId === connectionId && (overlay.settled === null || overlay.settled > seq));

/** Lays the actions over what was read, puts the machines together, and tells the window. */
function show(patch: Partial<WorkStoreState> = {}): void {
  const readsOf = (connectionId: string) => [...trees].filter(([id]) => entityConnectionId(id) === connectionId).map(([, tree]) => tree.read.seq);
  overlays = machines.flatMap(({ connectionId, base }) => missedBy(connectionId, Math.min(base.seq, ...readsOf(connectionId))));
  const over = (connectionId: string, view: WorkView, seq: number) => missedBy(connectionId, seq).reduce((under, overlay) => overlay.change(under), view);
  const treeEntry = (id: string, { status, read }: { status: WorkTreeEntry['status']; read: Read<WorkTree> }): WorkTreeEntry => {
    const { tasks, decisions } = over(entityConnectionId(id), { bots: [], suggestions: [], ...read.data }, read.seq);
    return { status, tasks, decisions, talk: read.data.talk };
  };
  const parts = machines.map(({ connectionId, base }): BotsSnapshot => ({ ...base.data, ...over(connectionId, base.data, base.seq) }));
  set({
    machines: Object.fromEntries(machines.map(({ connectionId, status }) => [connectionId, status])),
    snapshot: {
      bots: parts.flatMap((part) => part.bots), tasks: parts.flatMap((part) => part.tasks), decisions: parts.flatMap((part) => part.decisions),
      now: Object.assign({}, ...parts.map((part) => part.now)) as BotsSnapshot['now'],
      made: parts.flatMap((part) => part.made), talk: parts.flatMap((part) => part.talk), suggestions: parts.flatMap((part) => part.suggestions),
    },
    trees: Object.fromEntries([...trees].map(([id, tree]) => [id, treeEntry(id, tree)])),
    ...patch,
  });
}

// ---------------------------------------------------------------- the snapshot

const REFRESH_DELAY_MS = 40;
let opened = 0;
let feedOff: (() => void) | null = null;

function withNow(now: BotsSnapshot['now'], changes: Iterable<[string, WorkNow | null]>): BotsSnapshot['now'] {
  const next = { ...now };
  for (const [taskId, at] of changes) if (at) next[taskId] = at; else delete next[taskId];
  return next;
}

const isMissing = (error: unknown) => error instanceof HttpResponseError && error.status === 404;

/** Reads a machine now, in place of a read of it that is out. */
function readSnapshot(from: Machine): Promise<void> {
  stopReading(from);
  const mine = new AbortController();
  from.reading = mine;
  from.nowSince.clear();
  const seq = tick();
  if (from.base.seq === 0) { from.status = 'loading'; show(); }
  const done = (status: WorkStatus) => {
    from.reading = null;
    from.status = status;
    show();
    if (from.again) requestRead(from.connectionId);
  };
  return fetchBotsSnapshot(from.connectionId, mine.signal).then((data) => {
    if (from.reading !== mine) return;
    from.base = { data: keep(from.base.data, { ...data, now: withNow(data.now, from.nowSince) }), seq };
    done('ready');
    const isIts = (id: string) => entityConnectionId(id) === from.connectionId;
    for (const [id, tree] of trees) if (tree.watchers && isIts(id) && !carries(from, id)) void readTree(id);
    for (const botId of routineWatchers.keys()) if (isIts(botId)) void readRoutines(botId);
  }, (error: unknown) => {
    if (from.reading === mine) done(from !== here && isMissing(error) ? 'absent' : 'error');
  });
}

function stopReading(from: Machine): void {
  if (from.timer) clearTimeout(from.timer);
  from.timer = null;
  from.reading?.abort();
  from.reading = null;
  from.again = false;
}

/** Reads a machine soon: what comes together is one read, and what comes during a read is one more after it. */
function requestRead(connectionId: string): void {
  const from = machineOf(connectionId);
  if (!opened || !from) return;
  if (from.reading) { from.again = true; return; }
  from.timer ??= setTimeout(() => { void readSnapshot(from); }, REFRESH_DELAY_MS);
}

/** The frame came as JSON: one that does not say which task, or what it is at, is ignored. */
function isNowChange(value: BotsChangedEvent['now']): value is NonNullable<BotsChangedEvent['now']> {
  if (!value || typeof value.taskId !== 'string' || !value.taskId) return false;
  const { now } = value;
  return now === null || (typeof now === 'object' && typeof now.text === 'string' && typeof now.n === 'number' && typeof now.at === 'number');
}

function noteChanged(event: BotsChangedEvent, connectionId: string): void {
  const from = machineOf(connectionId);
  if (!from) return;
  if (event.change === 'work' || event.change === 'bot') requestRead(connectionId);
  if (event.change !== 'now' || !isNowChange(event.now)) return;
  const change: [string, WorkNow | null] = [event.now.taskId, event.now.now];
  if (from.reading) from.nowSince.set(...change);
  from.base = { ...from.base, data: { ...from.base.data, now: withNow(from.base.data.now, [change]) } };
  show();
}

/**
 * Bot mode is open until the returned function is called: every machine's
 * snapshot is read, and kept current by its feed. Opened twice it is still
 * one read.
 */
export function openWork(): () => void {
  opened += 1;
  if (opened === 1) {
    // A feed that reopens may have missed anything, the read that was out included.
    feedOff = subscribeBotsChanged({ changed: noteChanged, reopened: (connectionId) => {
      const from = machineOf(connectionId);
      if (from) void readSnapshot(from);
    } });
    for (const from of machines) void readSnapshot(from);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    opened -= 1;
    if (opened) return;
    feedOff?.();
    feedOff = null;
    for (const from of machines) {
      stopReading(from);
      if (from.status === 'loading') from.status = 'idle';
    }
    show();
  };
}

/** The remote machines this window is on now. One that joins is read; one that is gone leaves with its Bots. */
export function setWorkMachines(connectionIds: readonly string[]): void {
  const remotes = connectionIds.filter((id) => id !== LOCAL_BACKEND_CONNECTION_ID);
  const next = [here, ...remotes.map((id) => machineOf(id) ?? machine(id))];
  if (next.length === machines.length && next.every((one, at) => one === machines[at])) return;
  const before = machines;
  machines = next;
  for (const from of before) if (!next.includes(from)) stopReading(from);
  show();
  if (opened) for (const from of next) if (!before.includes(from)) void readSnapshot(from);
}

/** Try again after an error: every machine, or only one. */
export async function reloadWork(connectionId?: string): Promise<void> {
  if (!opened) return;
  await Promise.all(machines.filter((from) => !connectionId || from.connectionId === connectionId).map(readSnapshot));
}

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
    land(isMissing(error) ? 'missing' : 'error');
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
  /** The machine it is sent to. Default: the target's own. */
  connectionId?: string;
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

function act<T>({ action, target, connectionId = entityConnectionId(target), lane = `${action}:${target}`, payload, typed, fallback, send, change, landed }: Act<T>): Promise<WorkResult<T>> {
  const key = JSON.stringify([action, target, payload]);
  // Only the last of a lane counts as the same: on, off, on ends on.
  const last = lanes.get(lane);
  if (last?.key === key) return last.promise as Promise<WorkResult<T>>;

  const overlay: Overlay | null = change ? { connectionId, change, settled: null } : null;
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
      if (after) overlays = [...overlays, { connectionId, change: after, settled }];
      failures = state.failures;
    } catch (error) {
      result = { ok: false, error: workError(error, fallback) };
      overlays = overlays.filter((item) => item !== overlay);
      failures = [...state.failures, { id: `failure-${++failureSeq}`, action, target, error: result.error, ...typed }];
    }
    if (lanes.get(lane) === mine) lanes.delete(lane);
    show({ failures });
    // The server's side of it, and what a refusal says this window had wrong.
    requestRead(connectionId);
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

/** News on screen was seen. Not shown before the server has it, so what is being read does not vanish on a guess. It is one Bot's, so one machine's. */
async function seen(input: { taskIds?: readonly string[]; decisionIds?: readonly string[] }): Promise<WorkResult<void>> {
  const { taskIds = [], decisionIds = [] } = input;
  const first = taskIds[0] ?? decisionIds[0];
  if (first === undefined) return { ok: true, value: undefined };
  const connectionId = entityConnectionId(first);
  return act({
    action: 'seen', target: 'news', connectionId, lane: `seen:${connectionId}`, payload: [taskIds, decisionIds], fallback: 'Couldn’t mark it seen.',
    send: () => markWorkSeen(connectionId, { taskIds, decisionIds }),
  });
}

const botLane = (botId: string) => `bot:${botId}`;

/** Makes a Bot on a machine, where it stays. */
function create(input: BotProfileInput, connectionId = LOCAL_BACKEND_CONNECTION_ID): Promise<WorkResult<BotProfile>> {
  return act({
    action: 'create', target: 'new', connectionId, lane: `create:${connectionId}`, payload: input, fallback: 'Couldn’t make it.',
    send: () => createBotProfile(connectionId, input), landed: withBot,
  });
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
    action: 'setRoutine', target: jobId, connectionId: entityConnectionId(botId), payload: enabled, fallback: 'Couldn’t change it.', send: () => setBotRoutine(botId, jobId, enabled),
    landed: (routines) => landRoutines(botId, tick(), { status: 'ready', routines }),
  });
}

/** `false`: it was not started, because it runs already. */
function runRoutine(botId: string, jobId: string): Promise<WorkResult<boolean>> {
  return act({
    action: 'runRoutine', target: jobId, connectionId: entityConnectionId(botId), fallback: 'Couldn’t run it.', send: () => runBotRoutine(botId, jobId),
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
  for (const from of machines) stopReading(from);
  Object.assign(here, machine(LOCAL_BACKEND_CONNECTION_ID));
  machines = [here];
  feedOff?.();
  feedOff = null;
  opened = 0;
  state = INITIAL;
  overlays = [];
  clock = 0;
  trees.clear();
  routineWatchers.clear();
  routinesLanded.clear();
  lanes.clear();
  listeners.clear();
}
