import { stepsOf, taskMap, type BotProfile, type DecisionDto, type WorkNow, type WorkTaskDto } from 'michi-shared';

export interface DecisionAnswer { option?: number; text?: string }

/** What a task's page draws from, and what it can do; the same for its steps, its graph and its questions. */
export interface WorkView {
  /** The whole tree of the top task. */
  tasks: readonly WorkTaskDto[];
  decisions: readonly DecisionDto[];
  bots: readonly BotProfile[];
  /** The last action of each task at work, by task id. */
  now: Readonly<Record<string, WorkNow>>;
  /** The clock. */
  at: number;
  /** Rejects with the reason when the answer did not get through. */
  onAnswer: (decisionId: string, answer: DecisionAnswer) => Promise<unknown>;
  onOpenConversation: (nodeId: string) => void;
}

export const botOf = (bots: readonly BotProfile[], id: string): Pick<BotProfile, 'name' | 'seed' | 'hue' | 'builtin'> =>
  bots.find((bot) => bot.id === id) ?? { name: 'Bot', seed: id, hue: 0, builtin: false };

/** A task and everything under it. */
export function subtree(tasks: readonly WorkTaskDto[], id: string): WorkTaskDto[] {
  const own = tasks.find((task) => task.id === id);
  if (!own) return [];
  const found = new Map([[id, own]]);
  // A Map's iterator also visits what is added on the way.
  for (const at of found.keys()) for (const step of stepsOf(tasks, at)) if (!found.has(step.id)) found.set(step.id, step);
  return [...found.values()];
}

/** The last action in a task: its own, or that of the step at work inside it. */
export function nowOf(view: Pick<WorkView, 'tasks' | 'now'>, task: WorkTaskDto): WorkNow | null {
  if (view.now[task.id]) return view.now[task.id];
  return subtree(view.tasks, task.id).filter((step) => step.state === 'working').map((step) => view.now[step.id])
    .filter(Boolean).sort((a, b) => b.at - a.at)[0] ?? null;
}

/** The questions of these tasks to show, oldest first. One taken back is gone; an open one of a stopped or closed task is put away. */
export function questionsOf(view: Pick<WorkView, 'decisions'>, tasks: readonly WorkTaskDto[]): DecisionDto[] {
  const byId = taskMap(tasks);
  return view.decisions.filter((decision) => {
    const task = decision.taskId ? byId.get(decision.taskId) : undefined;
    if (!task || decision.status === 'withdrawn') return false;
    return decision.status !== 'open' || (task.state !== 'stopped' && task.outcome === null);
  }).sort((a, b) => a.askedAt - b.askedAt);
}

/** Which rows are open, and what has already opened one: neither a question nor a focus opens a row twice. */
export interface OpenSteps {
  open: ReadonlySet<string>;
  asked: ReadonlySet<string>;
  focus: string | null;
}
export const NO_OPEN_STEPS: OpenSteps = { open: new Set(), asked: new Set(), focus: null };

/** The row a task is shown in: its own, or that of the step it is inside. */
export function rowOf(tasks: readonly WorkTaskDto[], steps: readonly WorkTaskDto[], id: string | null): string | null {
  return (id && steps.find((step) => subtree(tasks, step.id).some((task) => task.id === id))?.id) || null;
}

/**
 * Opens a row whose step has a new question, and the one in focus. Nothing is
 * closed here: an answered question stays where the person answered it. Returns
 * `state` itself when nothing changes.
 */
export function openSteps(state: OpenSteps, tasks: readonly WorkTaskDto[], steps: readonly WorkTaskDto[], focusId: string | null): OpenSteps {
  const asking = steps.flatMap((step) => (step.state === 'needs_you' && step.wait?.on === 'you' && !state.asked.has(step.wait.decisionId)
    ? [{ row: step.id, decisionId: step.wait.decisionId }] : []));
  const row = focusId === state.focus ? null : rowOf(tasks, steps, focusId);
  // A focus not in the data yet is tried again when the data comes.
  const focus = row ? focusId : focusId === null ? null : state.focus;
  if (!asking.length && focus === state.focus) return state;
  return {
    open: new Set([...state.open, ...asking.map((ask) => ask.row), ...(row ? [row] : [])]),
    asked: new Set([...state.asked, ...asking.map((ask) => ask.decisionId)]),
    focus,
  };
}
