/**
 * Bots, the work model (docs/features/bots.md): a Bot is a duty, a task is a
 * thing with an end, a decision is a question only a person can answer. A
 * step is a task inside a task. Only "open or closed" is stored; every other
 * state is computed here from the rows and from what runs now, so the
 * sidebar, the conversation and the task's page cannot disagree.
 *
 * Pure: types, limits, the state function and the selectors the backend, the
 * tools and the windows share.
 */
import type { BotPermissionTier, BotRuntimeProfile } from './bots';
import type { NoteAnchor } from './pages/noteAnchors';
import type { ScheduledJobSchedule } from './scheduledJobs';

export type RoutineRunOutcome = 'nothing' | 'spoke' | 'recovered' | 'failed' | 'missed' | 'running';
export interface RoutineRun { at: number; outcome: RoutineRunOutcome }
export interface BotRoutine {
  jobId: string;
  name: string;
  schedule: string;
  enabled: boolean;
  nextRunAt: number | null;
  runs: RoutineRun[];
  /** What it last said, on one line. */
  said?: string;
}
export interface CreateRoutine {
  name: string;
  schedule: ScheduledJobSchedule | { kind: 'at'; at: string };
  prompt: string;
}
/** An explicit report from an unattended routine; a failed turn still wins. */
export interface RoutineReport {
  outcome: 'spoke' | 'nothing' | 'could_not_read';
  reason?: string;
  code?: string;
  /** The account, provider or server that failed, when known. */
  source?: string;
}

export const WORK_LIMITS = {
  title: 80,
  detail: 2_000,
  result: 600,
  /** The whole answer, in Markdown: room for a table of some dozens of lines. */
  answer: 16_000,
  /** Why a step is done again or no longer needed. */
  why: 160,
  who: 80,
  /** What a finished step did, one line each. */
  did: 5,
  didLine: 100,
  steps: 20,
  question: 200,
  options: 4,
  optionLabel: 80,
  optionFacts: 4,
  optionFact: 40,
  charter: 2_000,
  botName: 40,
  /** Closed tasks the snapshot carries; older ones come by page. */
  closedWindowMs: 7 * 24 * 60 * 60 * 1000,
  /** How long the versions of a changed place are kept. */
  editWindowMs: 7 * 24 * 60 * 60 * 1000,
  /** The way its Bot took and up to two more. */
  editVersions: 3,
  editName: 80,
  /** One version of a place. */
  editText: 20_000,
  editContext: 64,
  /** Waiting for a yes or a no, for each Bot. */
  suggestions: 2,
  suggestionWhy: 140,
  /** How long one waits when its Bot names no end. */
  suggestionWindowMs: 14 * 24 * 60 * 60 * 1000,
  /** Refused ones its Bot is told of. */
  suggestionsRefused: 10,
  memoryTopics: 4,
  memoryLines: 3,
} as const;

// ---------------------------------------------------------------- Bots

/** Where a Bot works. No workspace: every project. `path` narrows a workspace to a folder of it. */
export interface BotScope {
  workspaceId: string | null;
  path?: string;
}

/** Five identity hues; the frontend maps each to a theme token. */
export const BOT_HUES = 5;
/** What the hues look like, in every palette, in their order. */
export const BOT_HUE_NAMES = ['Violet', 'Blue', 'Green', 'Sand', 'Pink'] as const;

export interface BotProfile {
  id: string;
  name: string;
  /** What it is for, in its person's words; may be empty. */
  charter: string;
  /** The face is drawn from it (botFace.ts). */
  seed: string;
  hue: number;
  scope: BotScope[];
  builtin: boolean;
  /** The conversation with it. */
  nodeId: string;
  /** Where a task opens when its scope names no one workspace. */
  homeWorkspaceId: string;
  runtime: BotRuntimeProfile;
  permissionTier: BotPermissionTier;
  revision: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  /** Its conversation has a reply not opened yet. */
  unread: boolean;
}

export interface BotProfileInput {
  name: string;
  charter?: string;
  seed?: string;
  hue?: number;
  scope?: BotScope[];
  homeWorkspaceId?: string;
  runtime?: BotRuntimeProfile;
  permissionTier?: BotPermissionTier;
}

// ---------------------------------------------------------------- tasks

export type WorkOutcome = 'done' | 'failed' | 'dropped';

/** Something said about a task, kept with it in the person's (or a Bot's) own words. */
export interface WorkWord {
  id: string;
  text: string;
  at: number;
  by: 'user' | 'bot';
  /** The turn that read it; null until one has. */
  turnId: string | null;
  /** Typed under this open question. */
  decisionId?: string;
  /** What its Bot said back, when that is not in the task itself: an answer to a question. */
  reply?: string;
  /** Files dropped into the composer with it. */
  attachments?: WorkAttachment[];
  /** Said on a page its Bot made. */
  on?: WorkSpot;
  /** Its Bot passed this on from its own conversation: the reply that did, to find what the person typed there. */
  from?: { nodeId: string; messageId: string };
}

/** The note a comment on a made page is, and where it is pinned. */
export interface WorkSpot {
  pageId: string;
  /** The page's title when it was said. */
  title: string;
  noteId: string;
  /** Null: about the whole page. */
  anchor: NoteAnchor | null;
}

export interface WorkAttachment {
  name: string;
  absPath: string;
}

/** What the backend stores of a task. */
export interface WorkTask {
  id: string;
  botId: string;
  /** The task it is a step of; null for one a person or a routine started. */
  parentId: string | null;
  /** Starts once this one is closed. */
  afterId: string | null;
  position: number;
  title: string;
  /** The task in one or two sentences as it stands now: this is the goal. */
  detail: string;
  /** The text before the last change, until the page is opened again. */
  detailWas: string | null;
  /** own: it has its own conversation. inline: it is worked in its parent's. */
  place: 'inline' | 'own';
  workspaceId: string;
  /** The conversation it is worked in; an inline step names its nearest own ancestor's. */
  nodeId: string | null;
  /** The turn that works on it now, for an inline step. */
  turnId: string | null;
  outcome: WorkOutcome | null;
  result: string | null;
  /** The whole of what the person asked for, in Markdown; `result` is its one line. Kept while the task is open again. */
  answer: string | null;
  /** What was done for it, a line each. */
  did: string[];
  /** Why it is done again, or why it is no longer needed. */
  why: string | null;
  words: WorkWord[];
  /** Someone or something outside Michi it waits for, and when it asks again. */
  waitsFor: string | null;
  checkAt: number | null;
  /** The routine whose failure or finding opened it. */
  routineId: string | null;
  /** The reply that opened it: the card shows there. */
  from: { nodeId: string; messageId: string } | null;
  haltedAt: number | null;
  closedAt: number | null;
  /** When its end was last seen; null while it is news. */
  seenAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type WorkState = 'needs_you' | 'working' | 'waiting' | 'stopped' | WorkOutcome;

/** Who an open task that is not being worked on waits for. nobody: its Bot has to say (rule R4). */
export type WorkWait =
  | { on: 'you'; decisionId: string }
  | { on: 'outside'; who: string; checkAt: number | null }
  | { on: 'task'; taskIds: string[] }
  | { on: 'nobody' };

export interface WorkTaskDto extends WorkTask {
  state: WorkState;
  wait: WorkWait | null;
}

/** What runs now, as the state function needs it. */
export interface WorkFacts {
  /** The oldest open decision of a task, by task id. */
  openDecision: ReadonlyMap<string, string>;
  /** Conversations with a turn, a background command, a subagent or a Run going. */
  busyNodes: ReadonlySet<string>;
  activeTurns: ReadonlySet<string>;
}

type TaskIndex = { byId: ReadonlyMap<string, WorkTask>; children: ReadonlyMap<string, readonly WorkTask[]> };

function indexTasks(tasks: readonly WorkTask[]): TaskIndex {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const children = new Map<string, WorkTask[]>();
  for (const task of tasks) {
    if (!task.parentId) continue;
    const list = children.get(task.parentId);
    if (list) list.push(task); else children.set(task.parentId, [task]);
  }
  for (const list of children.values()) list.sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
  return { byId, children };
}

/** Stopped itself, or inside something stopped. */
function halted(task: WorkTask, byId: TaskIndex['byId']): boolean {
  const seen = new Set<string>();
  for (let at: WorkTask | undefined = task; at && !seen.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
    if (at.haltedAt !== null) return true;
    seen.add(at.id);
  }
  return false;
}

/** Computes state and wait for every task of `tasks`, which holds whole trees. */
export function withWorkState(tasks: readonly WorkTask[], facts: WorkFacts): WorkTaskDto[] {
  const index = indexTasks(tasks);
  const done = new Map<string, Pick<WorkTaskDto, 'state' | 'wait'>>();
  const read = (task: WorkTask): Pick<WorkTaskDto, 'state' | 'wait'> => {
    const known = done.get(task.id);
    if (known) return known;
    // A cycle in stored rows must not hang a window; the first visit answers.
    done.set(task.id, { state: 'waiting', wait: { on: 'nobody' } });
    const value = compute(task);
    done.set(task.id, value);
    return value;
  };
  const compute = (task: WorkTask): Pick<WorkTaskDto, 'state' | 'wait'> => {
    if (task.outcome) return { state: task.outcome, wait: null };
    if (halted(task, index.byId)) return { state: 'stopped', wait: null };
    const own = facts.openDecision.get(task.id);
    if (own) return { state: 'needs_you', wait: { on: 'you', decisionId: own } };
    const open = (index.children.get(task.id) ?? []).filter((child) => child.outcome === null);
    const states = open.map(read);
    const asks = states.find((child) => child.state === 'needs_you');
    if (asks) return asks;
    if (states.some((child) => child.state === 'working')) return { state: 'working', wait: null };
    const busy = task.place === 'own' ? !!task.nodeId && facts.busyNodes.has(task.nodeId)
      : !!task.turnId && facts.activeTurns.has(task.turnId);
    if (busy) return { state: 'working', wait: null };
    if (task.waitsFor) return { state: 'waiting', wait: { on: 'outside', who: task.waitsFor, checkAt: task.checkAt } };
    const before = task.afterId ? index.byId.get(task.afterId) : undefined;
    if (before && before.outcome === null) return { state: 'waiting', wait: { on: 'task', taskIds: [before.id] } };
    if (open.length) {
      // It waits for someone only as long as one of its steps does.
      const reached = states.find((child) => child.wait?.on === 'outside');
      if (reached) return reached;
      if (states.every((child) => child.wait?.on === 'nobody')) return { state: 'waiting', wait: { on: 'nobody' } };
      return { state: 'waiting', wait: { on: 'task', taskIds: open.map((child) => child.id) } };
    }
    return { state: 'waiting', wait: { on: 'nobody' } };
  };
  return tasks.map((task) => ({ ...task, ...read(task) }));
}

// ---------------------------------------------------------------- decisions

/**
 * question: asked with task_ask; it stays open however long it takes.
 * card, approval: asked by the turn itself, so it ends with the turn.
 * run: asked by a Run the task started.
 */
export const DECISION_SOURCES = ['question', 'card', 'approval', 'run'] as const;
export type DecisionSource = (typeof DECISION_SOURCES)[number];
export type DecisionStatus = 'open' | 'answered' | 'expired' | 'withdrawn';

/** What saying yes does that cannot be taken back: such a decision is always the person's. */
export const DECISION_STAKES = ['none', 'pays', 'sends', 'deletes', 'publishes'] as const;
export type DecisionStakes = (typeof DECISION_STAKES)[number];

export interface DecisionOption {
  label: string;
  /** Short facts in columns: "Direct", "2 h 45", "¥52,400". */
  facts?: string[];
}

export interface DecisionDto {
  id: string;
  botId: string;
  workspaceId: string;
  taskId: string | null;
  nodeId: string;
  source: DecisionSource;
  /** The live request it stands for (card, approval, run), or the cause that several failures share. */
  ref: string | null;
  question: string;
  why: string | null;
  options: DecisionOption[];
  /** The option its Bot would take, or took. */
  pick: number | null;
  /** The button's own words: "Book it". */
  act: string | null;
  stakes: DecisionStakes;
  answer: string | null;
  answeredBy: 'user' | 'bot' | null;
  status: DecisionStatus;
  askedAt: number;
  answeredAt: number | null;
  dueAt: number | null;
  /** One its Bot took: when the person saw it. */
  seenAt: number | null;
}

// ---------------------------------------------------------------- what a window reads

/** What a task is at, from the last action taken for it (rule D8), never from what the agent says it does. */
export interface WorkNow {
  text: string;
  /** How many times this same kind of action ran in this step. */
  n: number;
  at: number;
}

/**
 * Something its Bot would do next, that nobody asked for: written at the end
 * of a task or by a routine's run that found something, never by a run of its
 * own. It is no task until a person starts it, and it asks for nothing.
 */
export interface WorkSuggestion {
  id: string;
  botId: string;
  workspaceId: string;
  title: string;
  /** What it rests on, in one line. */
  why: string;
  /** The task it becomes. */
  detail: string;
  from: { kind: 'task' | 'routine'; id: string; title: string };
  /** It goes by itself then. */
  until: number;
  createdAt: number;
}

/** A page a Bot made in one of its conversations. */
export interface BotMadePage {
  /** The page's id. */
  id: string;
  botId: string;
  workspaceId: string;
  title: string;
  /** The conversation that made it: a task's, or its Bot's own. */
  nodeId: string;
  /** The file an Artifact shows; null for a page written in Michi. */
  file: string | null;
  /** The top task it was made for; absent when that is none. Its task may be older than what the snapshot carries. */
  task?: { id: string; title: string };
  updatedAt: number;
}

/**
 * One place of a made page's file, changed because of a comment there. Kept
 * for WORK_LIMITS.editWindowMs; the file then stays as it was last picked.
 */
export interface WorkEdit {
  id: string;
  taskId: string;
  pageId: string;
  noteId: string;
  anchor: NoteAnchor | null;
  before: string;
  /** Each way its Bot wrote it, the one it took first. */
  versions: string[];
  /** What a person picks each of `versions` by, when there are several: their text can be code. */
  names?: string[];
  /** Which of `versions` the file has; -1: `before`. */
  picked: number;
  /** The file's words on both sides of it, which tell it from the same words elsewhere. */
  lead: string;
  trail: string;
  at: number;
}

/** A sentence of what a Bot remembers: one note of Michi Memory. */
export interface BotMemoryLine {
  id: string;
  text: string;
  /** The person's own words, or words they corrected; else its Bot learned it. */
  said: boolean;
  /** The conversation it comes from. */
  nodeId: string | null;
  /** For the memory routes' expectedVersion. */
  version: number;
  at: number;
}

/** What the notes from a Bot's conversations come to, on one page that does not grow with them (rule C12). */
export interface BotMemory {
  topics: Array<{ name: string; lines: BotMemoryLine[] }>;
  /** Topics that do not fit, by name. */
  also: string[];
  /** All of them, shown or not. */
  notes: number;
}

/** One line a Bot said to another about a task several of them work on: a question, its answer, or a handover (rule C3). */
export interface WorkTalk {
  id: string;
  /** The top task. */
  taskId: string;
  from: string;
  /** Null for an answer: it goes back to whoever asked. */
  to: string | null;
  text: string;
  at: number;
}

/**
 * Where Bot mode shows a conversation. main: as that Bot. task: that task's
 * page, or the conversation itself when it was asked for. aside: a routine's
 * run or a branch, beside its Bot's conversation.
 */
export interface BotConversationPlace {
  botId: string;
  at: 'main' | 'task' | 'aside';
  /** The top task this conversation is part of. */
  taskId: string | null;
  /** The task it is worked in, when that is not the top one. */
  stepId: string | null;
}

/** Everything Bot mode shows, in one read. A `bots_changed` frame with change 'work' or 'bot' reads it again. */
export interface BotsSnapshot {
  bots: BotProfile[];
  /** Whole trees: every open one, and those closed in the last week or not seen yet. */
  tasks: WorkTaskDto[];
  /** Open ones, those a Bot took, and those of the tasks above. */
  decisions: DecisionDto[];
  now: Record<string, WorkNow>;
  /** Latest changed first. */
  made: BotMadePage[];
  /** Of the tasks above, oldest first. */
  talk: WorkTalk[];
  /** Neither started nor refused, newest first. */
  suggestions: WorkSuggestion[];
}

/** How a message to a task was taken (rule D1). */
export type SayOutcome = 'reading' | 'folded_in' | 'after_action' | 'kept_stopped';

/** Routes under /api (backend/src/routes/botWork.ts). */
export const BOT_WORK_ROUTES = {
  snapshot: '/bots/snapshot',                          // GET → BotsSnapshot
  tree: '/bots/work/:taskId',                          // GET → { tasks, decisions, talk } of its top task
  place: '/bots/conversations/:nodeId',                // GET → { place: BotConversationPlace | null }; null: not a live Bot's
  say: '/bots/work/:taskId/say',                       // POST { text, decisionId?, attachments? } → { how: SayOutcome }
  halt: '/bots/work/:taskId/halt',                     // POST → { task }
  resume: '/bots/work/:taskId/resume',                 // POST → { task }
  close: '/bots/work/:taskId/close',                   // POST { outcome: 'done' | 'dropped' } → { task }
  seen: '/bots/seen',                                  // POST { taskIds?, decisionIds? } → {}; sent as a task's page is left, so its new words keep their tint until then
  answer: '/bots/decisions/:decisionId/answer',        // POST { option?, text? } → { decision }
  profiles: '/bots/profiles',                          // POST BotProfileInput → { bot: BotProfile }
  profile: '/bots/profiles/:botId',                    // PATCH Partial<BotProfileInput> & { expectRevision } → { bot }
  archive: '/bots/profiles/:botId/archive',            // POST { archived: boolean } → { bot }; false takes it back
  routines: '/bots/:botId/routines',                   // GET → { routines: BotRoutine[] }
  routine: '/bots/:botId/routines/:jobId',             // PATCH { enabled } → { routines }
  runRoutine: '/bots/:botId/routines/:jobId/run',      // POST → { started: boolean }
  comment: '/bots/made/:pageId/comments',              // POST { noteId } → { taskId, how: SayOutcome }; the note is on the page already
  edits: '/bots/made/:pageId/edits',                   // GET → { edits: WorkEdit[] }, oldest first
  pick: '/bots/edits/:editId/pick',                    // POST { version: -1 | 0 | 1 | 2 } → { edit }; 409: those words were changed since
  memory: '/bots/:botId/memory',                       // GET → BotMemory
  open: '/bots/:botId/tasks',                          // POST { text } → { task }: a task in the person's own words
  start: '/bots/suggestions/:suggestionId/start',      // POST → { task }; started twice, it is the same task
  dismiss: '/bots/suggestions/:suggestionId/dismiss',  // POST { dismissed: boolean } → {}; false takes it back
} as const;

// ---------------------------------------------------------------- tools

/** Tool names a Bot's conversations get on the michi_internal server. */
export const WORK_TOOL = {
  open: 'open_task',
  say: 'say_to_task',
  steps: 'task_steps',
  step: 'task_step',
  change: 'task_change',
  edit: 'edit_place',
  ask: 'task_ask',
  wait: 'task_wait',
  finish: 'task_finish',
  askBot: 'ask_bot',
  routine: 'create_routine',
  changeRoutine: 'change_routine',
  stop: 'stop_task',
  suggest: 'suggest_task',
} as const;
export type WorkToolName = (typeof WORK_TOOL)[keyof typeof WORK_TOOL];

/** Tool results that draw a task's card in the conversation: the call's output is this, as JSON. */
export interface WorkCardOutput {
  taskId: string;
  title: string;
}

export function parseWorkCardOutput(value: unknown): WorkCardOutput | null {
  let read = value;
  if (typeof read === 'string') { try { read = JSON.parse(read); } catch { return null; } }
  if (!read || typeof read !== 'object') return null;
  const { taskId, title } = read as Record<string, unknown>;
  return typeof taskId === 'string' && taskId && typeof title === 'string' ? { taskId, title } : null;
}

// ---------------------------------------------------------------- selectors

/** The top task a task belongs to; itself when it has no parent here. */
export function topTask<T extends WorkTask>(tasks: ReadonlyMap<string, T>, id: string): T | null {
  let at = tasks.get(id) ?? null;
  const seen = new Set<string>();
  while (at?.parentId && !seen.has(at.id)) {
    seen.add(at.id);
    const parent = tasks.get(at.parentId);
    if (!parent) break;
    at = parent;
  }
  return at;
}

export const taskMap = <T extends WorkTask>(tasks: readonly T[]): Map<string, T> => new Map(tasks.map((task) => [task.id, task]));

/** A task's steps in order. */
export function stepsOf<T extends WorkTask>(tasks: readonly T[], id: string): T[] {
  return tasks.filter((task) => task.parentId === id).sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
}

/** "2 of 6": dropped steps count for neither side. */
export function stepCount(steps: readonly WorkTask[]): { done: number; all: number } {
  const counted = steps.filter((step) => step.outcome !== 'dropped');
  return { done: counted.filter((step) => step.outcome === 'done').length, all: counted.length };
}

/** The Bots at work in a task, its owner first; two or more make its page a graph (rule C1). */
export function botsOf(tasks: readonly WorkTask[], topId: string): string[] {
  const top = tasks.find((task) => task.id === topId);
  if (!top) return [];
  const bots = [top.botId];
  const walk = (id: string) => {
    for (const step of stepsOf(tasks, id)) {
      if (!bots.includes(step.botId)) bots.push(step.botId);
      walk(step.id);
    }
  };
  walk(topId);
  return bots;
}

/** Needs you, across every Bot: what is due first, then what has waited longest. A stopped task's questions are put away. */
export function needsYou(snapshot: Pick<BotsSnapshot, 'bots' | 'tasks' | 'decisions'>): DecisionDto[] {
  const tasks = taskMap(snapshot.tasks);
  const live = new Set(snapshot.bots.filter((bot) => bot.archivedAt === null).map((bot) => bot.id));
  return snapshot.decisions
    .filter((decision) => {
      if (decision.status !== 'open' || !live.has(decision.botId)) return false;
      const task = decision.taskId ? tasks.get(decision.taskId) : undefined;
      return !task || (task.state !== 'stopped' && task.outcome === null);
    })
    .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.askedAt - b.askedAt);
}

/** Since you left: what ended and what its Bot decided, unseen, newest first. An uneventful end (no result) says nothing. */
export function sinceYouLeft(snapshot: Pick<BotsSnapshot, 'tasks' | 'decisions'>, botId: string): { tasks: WorkTaskDto[]; picked: DecisionDto[] } {
  const news = snapshot.tasks.filter((task) => task.botId === botId && task.parentId === null && task.seenAt === null
    && ((task.outcome === 'done' && !!task.result?.trim()) || task.outcome === 'failed'));
  const picked = snapshot.decisions.filter((decision) => decision.botId === botId && decision.answeredBy === 'bot'
    && decision.status === 'answered' && decision.seenAt === null);
  return {
    tasks: news.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)),
    picked: picked.sort((a, b) => (b.answeredAt ?? 0) - (a.answeredAt ?? 0)),
  };
}

/** A Bot's tasks as the sidebar lists them: open ones, in the order they were started. */
export function openTasksOf(tasks: readonly WorkTaskDto[], botId: string): WorkTaskDto[] {
  return tasks.filter((task) => task.botId === botId && task.parentId === null && task.outcome === null)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export type TaskGroupId = 'needs_you' | 'working' | 'waiting' | 'done';
const GROUP_OF: Readonly<Record<WorkState, TaskGroupId>> = {
  needs_you: 'needs_you', working: 'working', waiting: 'waiting', stopped: 'waiting', done: 'done', failed: 'done', dropped: 'done',
};

/**
 * The Tasks panel: a Bot's top tasks and the parts other Bots handed to it;
 * of every Bot, the top tasks alone, which those parts are in. Needs you by
 * what is due, open ones as they were started, closed ones latest first.
 */
export function taskGroups(snapshot: Pick<BotsSnapshot, 'bots' | 'tasks' | 'decisions'>, botId: string | null): Record<TaskGroupId, WorkTaskDto[]> {
  const tasks = taskMap(snapshot.tasks), live = new Set(snapshot.bots.map((bot) => bot.id));
  const groups: Record<TaskGroupId, WorkTaskDto[]> = { needs_you: [], working: [], waiting: [], done: [] };
  for (const task of snapshot.tasks) {
    const parent = task.parentId ? tasks.get(task.parentId) : undefined;
    const listed = botId === null ? !parent && live.has(task.botId)
      : task.botId === botId && (!parent || (task.place === 'own' && parent.botId !== botId));
    if (listed) groups[GROUP_OF[task.state]].push(task);
  }
  const asked = new Map(needsYou(snapshot).map((decision, i) => [decision.id, i]));
  const turn = (task: WorkTaskDto) => (task.wait?.on === 'you' ? asked.get(task.wait.decisionId) : undefined) ?? Infinity;
  const started = (a: WorkTaskDto, b: WorkTaskDto) => a.createdAt - b.createdAt;
  groups.needs_you.sort((a, b) => (turn(a) === turn(b) ? started(a, b) : turn(a) - turn(b)));
  groups.working.sort(started);
  groups.waiting.sort(started);
  groups.done.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  return groups;
}

/** What a Bot, or every one, suggests at this moment. */
export function suggestionsOf(snapshot: Pick<BotsSnapshot, 'suggestions'>, botId: string | null, at: number): WorkSuggestion[] {
  return snapshot.suggestions.filter((one) => (botId === null || one.botId === botId) && one.until > at);
}

// ---------------------------------------------------------------- what was said

const PROGRESS = /^(status|progress|any (news|progress|updates?))\s*[?？]?$|how('?s| is| are) (it|things|that|this|we|you) (going|coming|doing)|how far|怎么样了|咋样|进度|到哪(儿|里|了|一步)|好了(吗|没)|どうなって|進捗/i;
const QUESTION_END = /[?？]\s*$|(吗|呢|么)\s*$/;
/** A request in a question's shape: it changes the work, so it stops the step. */
const ASKS_FOR_CHANGE = /^(can|could|would|will) you\b|^(please|let'?s)\b|(可以|能不能|能否|要不|不如|改成|换成|帮我|别|不要)/i;

/**
 * Whether what was typed only asks how it goes or asks a question, so the
 * step at work is not stopped for it (rule D1). It errs towards stopping: a
 * change read late does wrong work, a question that stops costs a few seconds.
 */
export function onlyAsks(text: string): boolean {
  const said = text.trim();
  if (!said) return true;
  const lines = said.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  return lines.length === 1 && said.length <= 160
    && (PROGRESS.test(said) || (QUESTION_END.test(said) && !ASKS_FOR_CHANGE.test(said) && !/[.。!！;；]\s*\S/.test(said)));
}
