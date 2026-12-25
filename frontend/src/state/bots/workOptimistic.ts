import {
  taskMap, topTask, withWorkState,
  type BotProfile, type BotsSnapshot, type DecisionDto, type WorkFacts, type WorkTaskDto,
} from 'michi-shared';
import type { AnswerInput } from '../../services/api/botWork';

/**
 * What an action does to the rows a window holds, before the server says so.
 * Each mirrors its service (backend/src/services/bots/work/tasks.ts and
 * decisions.ts) and leaves alone what is already so, because it is laid over
 * reads that may or may not have the action in them. `at` is when the person
 * acted, so laying it over twice gives equal rows.
 */

export type WorkView = Pick<BotsSnapshot, 'bots' | 'tasks' | 'decisions' | 'suggestions'>;
export type WorkChangeFn = (view: WorkView) => WorkView;

/** What runs, as far as the states say. Work that a question or a stop hides is not known until the next read. */
function factsOf(view: WorkView, cancelled: ReadonlySet<string>): WorkFacts {
  const openDecision = new Map<string, string>();
  for (const decision of [...view.decisions].sort((a, b) => a.askedAt - b.askedAt)) {
    if (decision.status === 'open' && decision.taskId && !openDecision.has(decision.taskId)) openDecision.set(decision.taskId, decision.id);
  }
  const working = view.tasks.filter((task) => task.state === 'working');
  // A task whose step is working may be working only through it.
  const throughStep = new Set(working.map((task) => task.parentId));
  const busyNodes = new Set<string>();
  const activeTurns = new Set<string>();
  for (const task of working) {
    if (throughStep.has(task.id) || (task.nodeId && cancelled.has(task.nodeId))) continue;
    if (task.nodeId) busyNodes.add(task.nodeId);
    if (task.place === 'inline' && task.turnId) activeTurns.add(task.turnId);
  }
  return { openDecision, busyNodes, activeTurns };
}

/** `next` with the states of the tree around `taskId` computed again. */
function restate(before: WorkView, next: WorkView, taskId: string, cancelled: ReadonlySet<string> = new Set()): WorkView {
  const byId = taskMap(next.tasks);
  const top = topTask(byId, taskId);
  if (!top) return next;
  const facts = { ...factsOf(before, cancelled), openDecision: factsOf(next, cancelled).openDecision };
  const tree = withWorkState(next.tasks.filter((task) => topTask(byId, task.id) === top), facts);
  const stated = taskMap(tree);
  return { ...next, tasks: next.tasks.map((task) => stated.get(task.id) ?? task) };
}

/** The task and everything in it. */
function inside(tasks: readonly WorkTaskDto[], taskId: string): Set<string> {
  const ids = new Set(tasks.some((task) => task.id === taskId) ? [taskId] : []);
  for (let size = -1; size !== ids.size;) {
    size = ids.size;
    for (const task of tasks) if (task.parentId && ids.has(task.parentId)) ids.add(task.id);
  }
  return ids;
}

/** Stopping and closing cancel the turn of every conversation inside. */
const nodesOf = (tasks: readonly WorkTaskDto[], ids: ReadonlySet<string>) =>
  new Set(tasks.flatMap((task) => (ids.has(task.id) && task.nodeId ? [task.nodeId] : [])));

export const halted = (taskId: string, at: number): WorkChangeFn => (view) => {
  const ids = inside(view.tasks, taskId);
  const stops = (task: WorkTaskDto) => ids.has(task.id) && task.outcome === null && task.haltedAt === null;
  if (!view.tasks.some(stops)) return view;
  const tasks = view.tasks.map((task) => (stops(task) ? { ...task, haltedAt: at, turnId: null } : task));
  return restate(view, { ...view, tasks }, taskId, nodesOf(view.tasks, ids));
};

export const resumed = (taskId: string): WorkChangeFn => (view) => {
  const ids = inside(view.tasks, taskId);
  const goesOn = (task: WorkTaskDto) => ids.has(task.id) && task.haltedAt !== null;
  if (!view.tasks.some(goesOn)) return view;
  return restate(view, { ...view, tasks: view.tasks.map((task) => (goesOn(task) ? { ...task, haltedAt: null } : task)) }, taskId);
};

/** By its person: open steps are dropped and questions withdrawn. */
export const closed = (taskId: string, outcome: 'done' | 'dropped', at: number): WorkChangeFn => (view) => {
  const task = view.tasks.find((row) => row.id === taskId);
  if (!task || task.outcome) return view;
  const ids = inside(view.tasks, taskId);
  const tasks = view.tasks.map((row): WorkTaskDto => (ids.has(row.id) && row.outcome === null
    ? { ...row, outcome: row.id === taskId ? outcome : 'dropped', closedAt: at, turnId: null, haltedAt: null, waitsFor: null, checkAt: null, seenAt: null }
    : row));
  const decisions = view.decisions.map((row): DecisionDto => (row.taskId && ids.has(row.taskId) && row.status === 'open' ? { ...row, status: 'withdrawn' } : row));
  return restate(view, { ...view, tasks, decisions }, taskId, nodesOf(view.tasks, ids));
};

export const answered = (decisionId: string, input: AnswerInput, at: number): WorkChangeFn => (view) => {
  const decision = view.decisions.find((row) => row.id === decisionId);
  // Open, or one its Bot took: nothing else takes an answer.
  if (!decision || !(decision.status === 'open' || (decision.status === 'answered' && decision.answeredBy === 'bot'))) return view;
  const next: DecisionDto = {
    ...decision,
    status: 'answered',
    answer: input.option === undefined ? input.text : decision.options[input.option]?.label ?? null,
    answeredBy: 'user',
    answeredAt: at,
    seenAt: null,
    pick: input.option ?? decision.pick,
  };
  const after = { ...view, decisions: view.decisions.map((row) => (row === decision ? next : row)) };
  return decision.taskId ? restate(view, after, decision.taskId) : after;
};

export const withoutSuggestion = (id: string): WorkChangeFn => (view) => ({ ...view, suggestions: view.suggestions.filter((one) => one.id !== id) });

/** A task just opened: its Bot starts on it within the moment the next read takes. */
export const withTask = (task: WorkTaskDto): WorkChangeFn => (view) => (view.tasks.some((row) => row.id === task.id) ? view
  : { ...view, tasks: [...view.tasks, task.wait?.on === 'nobody' ? { ...task, state: 'working', wait: null } : task] });

/** A Bot as the server returned it; an archived one leaves, as the snapshot leaves it out. */
export const withBot = (bot: BotProfile): WorkChangeFn => (view) => {
  if (bot.archivedAt !== null) return { ...view, bots: view.bots.filter((row) => row.id !== bot.id) };
  const known = view.bots.some((row) => row.id === bot.id);
  return { ...view, bots: known ? view.bots.map((row) => (row.id === bot.id && row.revision <= bot.revision ? bot : row)) : [...view.bots, bot] };
};
