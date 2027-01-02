import type { SayOutcome, WorkAttachment, WorkSpot, WorkTaskDto } from 'michi-shared';

/** Something just typed to the task, from the moment it is sent until the task's own words hold it. */
export interface HeardWord {
  id: string;
  text: string;
  at: number;
  /** How the backend took it; null until it has answered. */
  how: SayOutcome | null;
  attachments?: readonly WorkAttachment[];
}

export interface SaidWord {
  id: string;
  text: string;
  at: number;
  /** When it will be read; null once it has been. */
  reads: string | null;
  /** What its Bot said back. */
  reply: string | null;
  attachments: readonly WorkAttachment[];
  /** Said on a page its Bot made. */
  on: WorkSpot | null;
  /** Said on this page since it was opened. */
  here: boolean;
}

/** The backend's clock may differ from this window's by this much and a sent word is still found. */
const CLOCK_SLACK_MS = 60_000;
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

function readsWhen(how: SayOutcome | null, stopped: boolean, doing: string | null): string {
  if (stopped || how === 'kept_stopped') return 'Reads it when it goes on';
  if (how === 'after_action') return doing ? `Reads it right after ${lowerFirst(doing)}` : 'Reads it right after this';
  return 'Reading…';
}

/**
 * Everything the person said about the task or a step of it, oldest first:
 * what is stored, then what is still on its way. `tasks` is the task, then
 * everything inside it; words typed under a step's question are kept with that step.
 */
export function saidWords(tasks: readonly WorkTaskDto[], heard: readonly HeardWord[], doing: string | null): SaidWord[] {
  const waiting = [...heard];
  const stopped = tasks[0]?.state === 'stopped';
  const words = tasks.flatMap((task) => task.words).filter((word) => word.by === 'user').sort((a, b) => a.at - b.at);
  const stored = words.map((word): SaidWord => {
    const at = waiting.findIndex((sent) => sent.text.trim() === word.text.trim() && word.at >= sent.at - CLOCK_SLACK_MS);
    const [sent] = at < 0 ? [] : waiting.splice(at, 1);
    return { id: word.id, text: word.text, at: word.at, reads: word.turnId === null ? readsWhen(sent?.how ?? null, stopped, doing) : null,
      reply: word.reply?.trim() || null, attachments: word.attachments ?? [], on: word.on ?? null, here: !!sent };
  });
  return [...stored, ...waiting.map((sent): SaidWord => ({ id: sent.id, text: sent.text, at: sent.at, reads: readsWhen(sent.how, stopped, doing),
    reply: null, attachments: sent.attachments ?? [], on: null, here: true }))];
}

/** The steps task_change added, renamed, dropped or sent back since `before`; one that only moved on is not among them. */
export function touchedSteps(before: readonly WorkTaskDto[], steps: readonly WorkTaskDto[]): ReadonlySet<string> {
  const was = new Map(before.map((step) => [step.id, step]));
  return new Set(steps.filter((step) => {
    const old = was.get(step.id);
    return !old || old.title !== step.title || (step.why !== null && step.why !== old.why);
  }).map((step) => step.id));
}
