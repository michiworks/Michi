import type { SayOutcome, WorkAttachment, WorkSpot, WorkTaskDto } from 'michi-shared';

/** A run of a task's text; `fresh` where its clause is not in the text before. */
export interface TextRun { text: string; fresh: boolean }

/** A clause with the space around it. A Latin mark ends one only before a space, so 3.5 stays whole. */
const CLAUSE = /\s*(?:[^\s，。；：！？、,.;:!?]|[,.;:!?](?!\s|$)|[^\S\n]+(?=\S))+(?:[，。；：！？、]|[,.;:!?](?=\s|$))*|[\s\S]/gu;
const bare = (clause: string) => clause.trim().toLowerCase().replace(/[，。；：！？、,.;:!?]+$/u, '');

/** `text` by the clause, each new one fresh: a Bot rewrites the whole text, and single words would tint as confetti. The runs joined are `text`. */
export function freshRuns(was: string | null, text: string): TextRun[] {
  if (was === null || was === text) return text ? [{ text, fresh: false }] : [];
  const before = new Set((was.match(CLAUSE) ?? []).map(bare));
  const runs: TextRun[] = [];
  const push = (part: string, fresh: boolean) => {
    if (!part) return;
    const last = runs.at(-1);
    if (last?.fresh === fresh) last.text += part; else runs.push({ text: part, fresh });
  };
  for (const clause of text.match(CLAUSE) ?? []) {
    const words = clause.trimStart();
    const fresh = bare(words) !== '' && !before.has(bare(words));
    // The space before a fresh run is not part of it.
    push(clause.slice(0, clause.length - words.length), fresh && !!runs.at(-1)?.fresh);
    push(words, fresh);
  }
  return runs;
}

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

/** The steps the last thing said added, dropped or sent back: tinted for as long as the text is. */
export function changedSteps(task: WorkTaskDto, steps: readonly WorkTaskDto[], flashing: boolean): ReadonlySet<string> {
  const said = task.words.filter((word) => word.by === 'user' && word.turnId !== null).at(-1);
  if (!flashing || !said) return new Set();
  return new Set(steps.filter((step) => step.createdAt >= said.at || (step.why !== null && step.updatedAt >= said.at)).map((step) => step.id));
}
