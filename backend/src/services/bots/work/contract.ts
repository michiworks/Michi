/**
 * The services behind the Bots' work model (docs/features/bots.md). One
 * module owns each interface; callers import the singleton from it, or take
 * the interface as a parameter so a test can pass a fake.
 *
 *   WorkTaskService   → work/tasks.ts
 *   DecisionService   → work/decisions.ts
 *   WorkSpeech        → work/speech.ts
 *   WorkSnapshots     → work/snapshot.ts
 *   WorkEdits         → work/edits.ts
 *   WorkSuggestions   → work/suggestions.ts
 *   botMemory         → work/memory.ts
 *
 * The owner is always an argument and always checked. Which task a tool acts
 * on comes from the conversation the call runs in, never from the model.
 * Every write publishes one owner-wide `bots_changed` frame (change 'work')
 * after commit; its empty botId/workspaceId mean the whole snapshot changed.
 */
import type {
  BotsSnapshot, DecisionDto, DecisionOption, DecisionSource, DecisionStakes, SayOutcome, WorkAttachment, WorkEdit, WorkNow, WorkOutcome, WorkSpot, WorkTaskDto, WorkWord,
} from 'michi-shared';

export interface OpenWork {
  botId: string;
  title: string;
  detail: string;
  /** Null for a task of its own; else the task it is a part of. */
  parentId?: string | null;
  afterId?: string | null;
  /** Default: the parent's, else the Bot's one scoped workspace, else its home. Must be the owner's and live. */
  workspaceId?: string;
  routineId?: string | null;
  from?: { nodeId: string; turnId: string } | null;
  /** The same id returns the task it opened. */
  operationId: string;
}

/** task_step: where one step stands. */
export interface StepWrite {
  state: 'working' | WorkOutcome;
  result?: string;
  did?: string[];
}

/** task_change: what something that was said changes. A step it names nowhere is kept. */
export interface WorkChange {
  /** The task's new name and text, only when its goal is another one now. */
  title?: string;
  detail?: string;
  redo?: Array<{ id: string; title?: string; because: string }>;
  drop?: Array<{ id: string; because: string }>;
  add?: Array<{ title: string; afterStep?: string }>;
  /** Questions of this task that no longer matter. */
  withdraw?: string[];
  /** What was said is the answer to this open question. */
  answers?: { decisionId: string; answer: string; option?: number };
  /** Said back, under the words this turn read. */
  reply?: string;
}

export interface WorkTaskService {
  /** One transaction: its conversation (a root chat, or a branch under the parent's) and its row. */
  open(owner: string, input: OpenWork): Promise<WorkTaskDto>;
  get(owner: string, taskId: string): WorkTaskDto | null;
  /** The task whose own conversation this is, or whose branch it is. */
  byNode(owner: string, nodeId: string): WorkTaskDto | null;
  /** The whole tree of the top task `taskId` belongs to, in no order. */
  tree(owner: string, taskId: string): WorkTaskDto[];
  /** Open top tasks of a Bot, oldest first. */
  openOf(owner: string, botId: string): WorkTaskDto[];
  closedOf(owner: string, botId: string, limit: number): WorkTaskDto[];

  /** Adds steps at the end; refused past WORK_LIMITS.steps. Returns the steps now. */
  addSteps(owner: string, taskId: string, titles: readonly string[]): WorkTaskDto[];
  step(owner: string, taskId: string, stepId: string, write: StepWrite, turnId: string | null): WorkTaskDto;
  /** Applies all of it or none. The old text stays in detailWas. Returns the tree. */
  change(owner: string, taskId: string, change: WorkChange, turnId: string | null): WorkTaskDto[];
  /**
   * Closes the task. 'done' by its Bot is refused while something said is
   * unread (D4), a question is open, or a step is; the message names which.
   * A person may close it at any time: open steps are dropped, questions withdrawn.
   * Without an `answer`, the one it had stands.
   */
  close(owner: string, taskId: string, input: { outcome: WorkOutcome; result?: string; answer?: string; by: 'bot' | 'user' }): WorkTaskDto;
  /** Same task, open again; its old result moves to `did`. */
  reopen(owner: string, taskId: string): WorkTaskDto;
  waitFor(owner: string, taskId: string, wait: { who: string; checkAt: number | null } | null): WorkTaskDto;
  /** Stops it and everything in it. The caller cancels the turns (onHalt). */
  halt(owner: string, taskId: string): WorkTaskDto;
  resume(owner: string, taskId: string): WorkTaskDto;
  /** After commit, with the ids of what goes on again. */
  onResume(hook: (owner: string, taskIds: readonly string[]) => void): () => void;
  /** Runs after a halt commits, once per conversation inside the stopped task. */
  onHalt(hook: (owner: string, nodeId: string) => void): () => void;
  /** After commit, including parts closed by a person. The parent may now be ready to continue. */
  onClosed(hook: (owner: string, task: WorkTaskDto) => void): () => void;

  /** Keeps what was said; a closed task it is said to is open again, and so is every task it is a part of. */
  hear(owner: string, taskId: string, word: {
    text: string; by: 'user' | 'bot'; decisionId?: string; attachments?: readonly WorkAttachment[]; on?: WorkSpot; from?: WorkWord['from'];
  }): { task: WorkTaskDto; wordId: string };
  /** What the turn said back to the words it read; words that have a reply keep it. */
  reply(owner: string, taskId: string, turnId: string, text: string): void;
  /** `turnId` has these words in front of it. */
  read(owner: string, taskId: string, wordIds: readonly string[], turnId: string): void;
  seen(owner: string, input: { taskIds?: readonly string[]; decisionIds?: readonly string[] }): void;
  /** The page was opened: the tint of the changed words goes with it. */
  textSeen(owner: string, taskId: string): void;
}

export interface AskInput {
  botId: string;
  nodeId: string;
  taskId: string | null;
  source: DecisionSource;
  ref?: string | null;
  question: string;
  why?: string | null;
  options?: DecisionOption[];
  pick?: number | null;
  act?: string | null;
  stakes?: DecisionStakes;
  dueAt?: number | null;
}

export interface DecisionService {
  /** An open one with the same source and ref is returned as it is. */
  ask(owner: string, input: AskInput): DecisionDto;
  /** Refresh the explanation of an open shared-cause question as more routines join it. */
  explain(owner: string, id: string, why: string): void;
  /** The Bot answers for itself; refused unless stakes is 'none'. The person can change it. */
  take(owner: string, input: AskInput & { pick: number }): DecisionDto;
  get(owner: string, id: string): DecisionDto | null;
  open(owner: string): DecisionDto[];
  /**
   * Answers an open one, or changes one a Bot took. Answering the same thing
   * again returns it; anything else on a closed one is a conflict. onAnswer
   * runs in the same transaction: a question's answer owes its conversation a
   * wake, a card's or an approval's goes to the live request it names.
   * `heard`: the running turn read the answer in the person's own words.
   */
  answer(owner: string, id: string, input: { option?: number; text?: string; by: 'user' | 'bot'; heard?: boolean }): DecisionDto;
  withdraw(owner: string, ids: readonly string[]): void;
  /** The turn ended: what only it could take an answer to is no longer askable. */
  expire(owner: string, nodeId: string): void;
  /** The live request was answered where it lives. */
  settled(owner: string, source: DecisionSource, ref: string, answer: string): void;
  /** `changed`: the person changed what its Bot took. */
  onAnswer(hook: (owner: string, decision: DecisionDto, how: { changed: boolean; heard: boolean }) => void): () => void;
  /** After commit; a question its Bot answers at once (take) is asked and answered by then. */
  onOpen(hook: (owner: string, decision: DecisionDto) => void): () => void;
}

export interface WorkSpeech {
  /** The one way something is said to a task, by its person or by its Bot (rules D1, D4, D5). */
  say(owner: string, taskId: string, input: {
    text: string; by: 'user' | 'bot'; decisionId?: string; attachments?: readonly WorkAttachment[]; on?: WorkSpot; from?: WorkWord['from'];
  }): Promise<{ how: SayOutcome }>;
}

/** What is going on now, read from the hub and the running-work index. */
export interface WorkLiveFacts {
  /** The owner also selects the running-work index's partition. */
  busyNodes(owner: string): ReadonlySet<string>;
  activeTurns(owner: string): ReadonlySet<string>;
}

export interface WorkSnapshots {
  read(owner: string): BotsSnapshot;
  tree(owner: string, taskId: string): Pick<BotsSnapshot, 'tasks' | 'decisions' | 'talk'>;
  /** The last action of a task, kept in memory only. */
  now(taskId: string): WorkNow | null;
}

export interface SuggestInput {
  botId: string;
  workspaceId: string;
  /** The task it comes from, shown once that whole task is done; or the routine whose run found it. */
  from: { taskId: string } | { routineId: string };
  title: string;
  why: string;
  detail: string;
  until?: number | null;
  /** The turn that wrote it: what it read goes with the task it becomes. */
  turn: { nodeId: string; turnId: string };
}

export interface WorkSuggestions {
  /**
   * suggest_task. Refused with a conflict for one its person has refused, for
   * a task that is open, and while WORK_LIMITS.suggestions of this Bot wait.
   */
  add(owner: string, input: SuggestInput): void;
  /** Titles its person refused, latest first. */
  refused(owner: string, botId: string): string[];
  /** It becomes a task of its Bot, which starts on it. The same one again returns that task. */
  start(owner: string, id: string): Promise<WorkTaskDto>;
  dismiss(owner: string, id: string, dismissed: boolean): void;
}

/** Comments on the pages Bots made, and the places changed because of them (shared workEdits.ts). */
export interface WorkEdits {
  /**
   * Hands a note of the page to its Bot, as words said to the task whose
   * conversation made the page; one made outside a task opens a new one. The
   * note is read from the page, never from the request. Handed over once: the
   * same note again returns the task it went to.
   */
  comment(owner: string, pageId: string, noteId: string): Promise<{ taskId: string; how: SayOutcome }>;
  /**
   * edit_place: one place of the page's own file. `old` stands there exactly
   * once; `versions` are the words it takes first and up to two other ways.
   * The note is done with it.
   */
  change(owner: string, taskId: string, input: { wordId: string; old: string; versions: readonly string[]; names?: readonly string[] }): WorkEdit;
  of(owner: string, pageId: string): WorkEdit[];
  /** Swaps only those words; a conflict when they are not there as it left them. */
  pick(owner: string, editId: string, version: number): WorkEdit;
}
