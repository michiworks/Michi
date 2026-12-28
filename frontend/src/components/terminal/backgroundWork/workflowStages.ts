import { isWorkflowContainerNode, isWorkflowScriptRun, isWorkflowWorkNode, omittedLeafCounts, type WorkflowNodeDto, type WorkflowRunDtoV1 } from 'michi-shared';
import { firstPlainLine } from '../subagents/subagentPresentation';
import { workflowNodeRows } from '../workflows/workflowPresentation';
import { cardLeafState, type CardLeafState } from './workflowCardModel';

/**
 * A workflow card's stages and the rows of the stage it shows. A stage is a
 * Claude phase, or one of a Kiro run's top-level nodes (a step, a loop, a
 * parallel); a run with neither is one stage of all its agents. The card
 * draws them as one row of marks, and under it the selected stage's rows.
 *
 * Kiro reuses a step's node every round of its loop and only resets it when
 * the step starts again, so a step that has not had its turn this round
 * still reads as last round's result: `roundStatus` puts it back in the
 * queue. A loop is counted in its own noun: a gate tried at most five
 * times counts attempts, any other loop rounds.
 */

type Node = WorkflowNodeDto;

export interface NodeTree {
  top: Node[];
  kids: (node: Node) => Node[];
  parent: (node: Node) => Node | undefined;
}

export function nodeTree(nodes: readonly Node[]): NodeTree {
  const children = new Map<string, Node[]>();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const top: Node[] = [];
  for (const { node, depth } of workflowNodeRows(nodes)) {
    if (depth === 0 || !node.parentId) {
      top.push(node);
      continue;
    }
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  return { top, kids: (node) => children.get(node.id) ?? [], parent: (node) => (node.parentId ? byId.get(node.parentId) : undefined) };
}

/** Agents, steps and watches under a node, in order: what can leave a round's result. */
function workOf(tree: NodeTree, node: Node): Node[] {
  if (!isWorkflowContainerNode(node)) return [node];
  return tree.kids(node).flatMap((kid) => workOf(tree, kid));
}

/** Agents and steps under a node (itself when it is one): what a stage counts. */
function stepsOf(tree: NodeTree, node: Node): Node[] {
  return workOf(tree, node).filter(isWorkflowWorkNode);
}

/** The waits under a node (a script's waitFor, U5): shown among a stage's rows, never counted as its work. */
function waitsOf(tree: NodeTree, node: Node): Node[] {
  return workOf(tree, node).filter((item) => item.kind === 'watch');
}

/** A loop that gates on a check, tried a few times, counts attempts; every other loop counts rounds. */
export function loopNoun(loop: Node): 'attempt' | 'round' {
  const max = loop.loop?.maxIterations;
  return loop.loop?.until && max !== undefined && max <= 5 ? 'attempt' : 'round';
}

/** The round a loop is on (1-based), or how many it took once it ended; 0 before it starts. */
export function loopRound(tree: NodeTree, loop: Node): number {
  if (loop.status === 'queued') return 0;
  const iterations = workOf(tree, loop).flatMap((node) => [
    ...(node.iteration !== undefined ? [node.iteration] : []),
    ...(node.rounds ?? []).map((round) => round.iteration),
  ]);
  return iterations.length > 0 ? Math.max(...iterations) + 1 : 1;
}

/** A finished round in words: why it did not pass, else what its last step left. */
export function roundResult(tree: NodeTree, loop: Node, round: number): string | undefined {
  const index = round - 1;
  const records = workOf(tree, loop).flatMap((node) => {
    if (node.iteration === index && (node.status === 'completed' || node.status === 'failed')) return [{ status: node.status, result: node.result, error: node.error }];
    const past = node.rounds?.find((entry) => entry.iteration === index);
    return past ? [{ status: past.status, result: past.result, error: past.error }] : [];
  });
  const failure = records.find((record) => record.status === 'failed' && firstPlainLine(record.error));
  if (failure) return firstPlainLine(failure.error);
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const text = firstPlainLine(records[i].result) ?? firstPlainLine(records[i].error);
    if (text) return text;
  }
  return undefined;
}

/** A node's status in the round its loop is on: an earlier round's result is queued again. */
export function roundStatus(tree: NodeTree, node: Node): Node['status'] {
  let loop = tree.parent(node);
  while (loop && loop.kind !== 'loop') loop = tree.parent(loop);
  if (!loop || node.iteration === undefined) return node.status;
  const ended = node.status === 'completed' || node.status === 'failed' || node.status === 'cancelled' || node.status === 'skipped';
  return ended && node.iteration < loopRound(tree, loop) - 1 ? 'queued' : node.status;
}

/** A node's state on the card, in its loop's current round. */
export function leafStateIn(tree: NodeTree, node: Node, waiting: ReadonlySet<string>): CardLeafState {
  const status = roundStatus(tree, node);
  if (status !== node.status) return status;
  if (node.needsInput && (status === 'running' || status === 'paused')) return 'waiting';
  return cardLeafState(node, waiting);
}

const OPEN: ReadonlySet<CardLeafState> = new Set(['running', 'paused', 'waiting']);

/** A container's state on the card, from the work under it this round. */
function containerState(tree: NodeTree, node: Node, waiting: ReadonlySet<string>): CardLeafState {
  const states = workOf(tree, node).map((leaf) => leafStateIn(tree, leaf, waiting));
  if (states.includes('waiting')) return 'waiting';
  if (states.some((state) => OPEN.has(state))) return 'running';
  if (node.status === 'running' || node.status === 'paused') return node.status;
  // A loop inside another, between its turns: what it shows is last round's.
  if (states.length > 0 && states.every((state) => state === 'queued')) return 'queued';
  return node.status;
}

export function nodeStateIn(tree: NodeTree, node: Node, waiting: ReadonlySet<string>): CardLeafState {
  return isWorkflowContainerNode(node) ? containerState(tree, node, waiting) : leafStateIn(tree, node, waiting);
}

/** watch: nothing is at work and the stage waits on something outside (a CR, a pipeline, a time). */
export type StageState = 'done' | 'failed' | 'running' | 'waiting' | 'watch' | 'queued' | 'stopped';

export interface CardStage {
  key: string;
  /** The phase or top-level node; absent for a run's one stage of all its agents. */
  node?: Node;
  title: string;
  state: StageState;
  /** The agents and steps it counts. */
  leaves: Node[];
  /** A script stage's waits (U5): listed after a phase's work, never counted. Claude and Kiro stages have none. */
  waits?: Node[];
  /** Its step's number in the plan (a script's phaseIndex), so the plan's step 2 is the card's stage 2. */
  n?: number;
}

function stageStateOf(tree: NodeTree, node: Node | undefined, leaves: readonly Node[], waits: readonly Node[], waiting: ReadonlySet<string>): StageState {
  const states = leaves.map((leaf) => leafStateIn(tree, leaf, waiting));
  if (states.includes('waiting') || node?.needsInput) return 'waiting';
  const watching = node !== undefined && node.status === 'running' && waits.some((wait) => wait.status === 'running');
  if (watching && !states.some((state) => OPEN.has(state))) return 'watch';
  if (node && (node.status === 'running' || node.status === 'paused')) return node.status === 'paused' ? 'waiting' : 'running';
  if (states.some((state) => OPEN.has(state))) return 'running';
  if (leaves.length === 0) {
    if (!node || node.status === 'queued' || node.status === 'skipped') return 'queued';
    return node.status === 'failed' ? 'failed' : node.status === 'cancelled' ? 'stopped' : 'done';
  }
  if (states.every((state) => state === 'queued' || state === 'skipped')) return 'queued';
  if (states.some((state) => state === 'queued')) return node?.status === 'cancelled' ? 'stopped' : 'running';
  if (states.includes('failed') || node?.status === 'failed') return 'failed';
  if (states.every((state) => state === 'cancelled') || node?.status === 'cancelled') return 'stopped';
  return 'done';
}

/** The run's stages: its phases, else its top-level nodes; a run of loose agents is one stage. */
export function cardStages(run: Pick<WorkflowRunDtoV1, 'runtime' | 'scriptPlan'>, tree: NodeTree, waiting: ReadonlySet<string>, listTitle: string): CardStage[] {
  const phased = tree.top.length > 0 && tree.top.every((node) => node.kind === 'phase');
  const loose = !phased && tree.top.every((node) => !isWorkflowContainerNode(node));
  if (!phased && loose && run.runtime === 'claude') {
    const leaves = tree.top.filter(isWorkflowWorkNode);
    return leaves.length === 0 ? [] : [{ key: 'all', title: listTitle, leaves, state: stageStateOf(tree, undefined, leaves, [], waiting) }];
  }
  // Only a script's waits mark a stage and list among its rows; a Kiro run's watch reads as it always has.
  const script = isWorkflowScriptRun(run);
  return tree.top.filter((node) => node.kind !== 'watch' || tree.top.length === 1).map((node) => {
    const leaves = stepsOf(tree, node);
    const waits = script ? waitsOf(tree, node) : [];
    return {
      key: node.id, node, title: node.title, leaves, state: stageStateOf(tree, node, leaves, waits, waiting),
      ...(waits.length > 0 ? { waits } : {}), ...(node.phaseIndex !== undefined ? { n: node.phaseIndex } : {}),
    };
  });
}

/** The stage a card opens on: what needs you, else what runs, else a failure, else the last one that ran. */
export function defaultStage(stages: readonly CardStage[]): CardStage | undefined {
  return stages.find((stage) => stage.state === 'waiting')
    ?? stages.find((stage) => stage.state === 'running')
    ?? stages.find((stage) => stage.state === 'watch')
    ?? stages.find((stage) => stage.state === 'failed')
    ?? [...stages].reverse().find((stage) => stage.state !== 'queued')
    ?? stages[0];
}

/** What a stage says after its name: a loop's round, a group's done/total; and its failures. */
export function stageCount(run: Pick<WorkflowRunDtoV1, 'omittedLeaves'>, tree: NodeTree, stage: CardStage, waiting: ReadonlySet<string>): { text?: string; failed: number } {
  const states = stage.leaves.map((leaf) => leafStateIn(tree, leaf, waiting));
  const omitted = stage.node ? omittedLeafCounts(run, stage.node.id) : omittedLeafCounts(run);
  const failed = states.filter((state) => state === 'failed').length + (omitted.failed ?? 0);
  const node = stage.node;
  if (node?.kind === 'loop') {
    const round = loopRound(tree, node);
    const max = node.loop?.maxIterations;
    if (stage.state === 'queued' || round === 0) return { failed: 0 };
    if (stage.state === 'running' || stage.state === 'waiting' || stage.state === 'watch') return { text: max ? `${round}/${max}` : `${loopNoun(node)} ${round}`, failed: 0 };
    return { text: round > 1 ? `×${round}` : undefined, failed };
  }
  if (node && !isWorkflowContainerNode(node)) return { failed: 0 };
  const total = stage.leaves.length + Object.values(omitted).reduce((sum, count) => sum + count, 0);
  const done = states.filter((state) => state === 'completed').length + (omitted.completed ?? 0);
  if (stage.state === 'running' || stage.state === 'waiting') return { text: `${done}/${total}`, failed };
  return { failed };
}

/** How a stage's agents and steps stand: the open stage's counts, and its band's segments. */
export interface StageTally {
  total: number;
  done: number;
  running: number;
  waiting: number;
  failed: number;
  queued: number;
  /** Per agent or step, in order, then the ones the snapshot left out. */
  states: CardLeafState[];
}

export function stageTally(run: Pick<WorkflowRunDtoV1, 'omittedLeaves'>, tree: NodeTree, stage: CardStage, waiting: ReadonlySet<string>): StageTally {
  const omitted = stage.node ? omittedLeafCounts(run, stage.node.id) : omittedLeafCounts(run);
  const states: CardLeafState[] = [
    ...stage.leaves.map((leaf) => leafStateIn(tree, leaf, waiting)),
    ...Object.entries(omitted).flatMap(([status, count]) => Array<CardLeafState>(count ?? 0).fill(status as CardLeafState)),
  ];
  const count = (...of: CardLeafState[]) => states.filter((state) => of.includes(state)).length;
  return {
    total: states.length, done: count('completed'), running: count('running', 'paused'), waiting: count('waiting'),
    failed: count('failed'), queued: count('queued'), states,
  };
}

/** The line under a selected loop stage: which attempt this is and why the last one did not pass. */
export function stageSubline(tree: NodeTree, stage: CardStage): { text: string; note?: string } | undefined {
  const node = stage.node;
  if (node?.kind !== 'loop' || (stage.state !== 'running' && stage.state !== 'waiting')) return undefined;
  const round = loopRound(tree, node);
  const noun = loopNoun(node);
  // A list's round is the item its first step names; only a gate's attempts need saying.
  if (round < 2 || noun !== 'attempt') return undefined;
  const last = roundResult(tree, node, round - 1);
  const max = node.loop?.maxIterations;
  const lead = noun === 'attempt' && max !== undefined && round >= max ? 'last attempt' : `${noun} ${round}`;
  return { text: lead, note: last ? `${noun} ${round - 1}: ${last}` : undefined };
}

export type CardRow =
  | { kind: 'leaf'; key: string; node: Node; state: CardLeafState; indent: number }
  | { kind: 'loop'; key: string; node: Node; state: CardLeafState; indent: number; text?: string; tail?: string; open: boolean }
  | { kind: 'fold'; key: string; count: number; indent: number; open: boolean }
  | { kind: 'more'; key: string; count: number; indent: number };

/** Open rows a list shows before "N more". */
const ROW_CAP = 8;
/** A fold of one row is no shorter than the row: one stays inline. */
const FOLD_MIN = 2;

/** Needs you, then failed, then at work, then to come; finished last. */
const RANK: Record<CardLeafState, number> = { waiting: 0, paused: 1, failed: 2, running: 3, queued: 4, skipped: 5, cancelled: 6, completed: 7 };

interface RowOptions {
  waiting: ReadonlySet<string>;
  /** Loops, folds and "N more" lists the user opened. */
  open: ReadonlySet<string>;
  /** Rows before "N more"; ROW_CAP without it. */
  cap?: number;
  /** A failure before what waits for the person, where the page asks at its foot. */
  failedFirst?: boolean;
}

/** An inner loop as one row: its attempt or round, why the last one did not pass, and its steps under it while they run. */
function loopRows(tree: NodeTree, loop: Node, indent: number, options: RowOptions): CardRow[] {
  const state = nodeStateIn(tree, loop, options.waiting);
  const busy = state === 'running' || state === 'waiting' || state === 'paused';
  const round = loopRound(tree, loop);
  const noun = loopNoun(loop);
  const max = loop.loop?.maxIterations;
  const last = round > 1 ? roundResult(tree, loop, round - 1) : undefined;
  const tail = busy ? (max ? `${noun} ${round}/${max}` : `${noun} ${round}`) : round > 1 && state !== 'queued' ? `${round} ${noun}s` : undefined;
  const text = busy ? (last ? `${noun} ${round - 1}: ${last}` : undefined) : state === 'queued' ? undefined : roundResult(tree, loop, round);
  const open = options.open.has(loop.id);
  const row: CardRow = { kind: 'loop', key: loop.id, node: loop, state, indent, text, tail, open };
  if (open) return [row, ...roundRows(tree, tree.kids(loop), indent + 1, options)];
  if (!busy) return [row];
  // Closed while it runs: only the work going on now, a step in.
  const now = workOf(tree, loop).filter((leaf) => OPEN.has(leafStateIn(tree, leaf, options.waiting)));
  return [row, ...now.map((leaf): CardRow => ({ kind: 'leaf', key: leaf.id, node: leaf, state: leafStateIn(tree, leaf, options.waiting), indent: indent + 1 }))];
}

/** A parallel's members: its steps, nested parallels melted in, and its loops. */
function melt(tree: NodeTree, group: Node): Node[] {
  return tree.kids(group).flatMap((kid) => (isWorkflowContainerNode(kid) && kid.kind !== 'loop' ? melt(tree, kid) : [kid]));
}

/** Rows that run side by side: what needs you first, finished ones folded behind one line while others are open. */
export function listRows(tree: NodeTree, members: readonly Node[], indent: number, foldKey: string, options: RowOptions): CardRow[] {
  const entries = members.map((node, index) => ({ node, index, state: nodeStateIn(tree, node, options.waiting) }));
  const rank = (state: CardLeafState) => (options.failedFirst && state === 'failed' ? -1 : RANK[state]);
  const cap = options.cap ?? ROW_CAP;
  entries.sort((a, b) => rank(a.state) - rank(b.state) || a.index - b.index);
  const done = entries.filter((entry) => entry.state === 'completed');
  const openEntries = entries.filter((entry) => entry.state !== 'completed');
  const folds = done.length >= FOLD_MIN && openEntries.length > 0;
  const rowsOf = (list: typeof entries) => list.flatMap((entry) => (entry.node.kind === 'loop'
    ? loopRows(tree, entry.node, indent, options)
    : [{ kind: 'leaf', key: entry.node.id, node: entry.node, state: entry.state, indent } as CardRow]));
  const shown = folds ? openEntries : entries;
  const moreKey = `${foldKey}:more`;
  const capped = shown.length > cap + 1 && !options.open.has(moreKey);
  const rows = rowsOf(capped ? shown.slice(0, cap) : shown);
  if (capped) rows.push({ kind: 'more', key: moreKey, count: shown.length - cap, indent });
  if (folds) {
    const key = `${foldKey}:done`;
    const open = options.open.has(key);
    rows.push({ kind: 'fold', key, count: done.length, indent, open });
    if (open) rows.push(...rowsOf(done));
  }
  return rows;
}

/** A round's rows in the order they run: a loop is one row, a parallel its members. */
function roundRows(tree: NodeTree, items: readonly Node[], indent: number, options: RowOptions): CardRow[] {
  return items.flatMap((item): CardRow[] => {
    if (item.kind === 'loop') return loopRows(tree, item, indent, options);
    if (isWorkflowContainerNode(item)) return listRows(tree, melt(tree, item), indent, item.id, options);
    return [{ kind: 'leaf', key: item.id, node: item, state: leafStateIn(tree, item, options.waiting), indent }];
  });
}

/** The rows under a selected stage. */
export function stageRows(tree: NodeTree, stage: CardStage, options: RowOptions): CardRow[] {
  const node = stage.node;
  if (!node) return listRows(tree, stage.leaves, 0, stage.key, options);
  if (node.kind === 'loop') return roundRows(tree, tree.kids(node), 0, options);
  if (node.kind === 'phase') return listRows(tree, [...stage.leaves, ...(stage.waits ?? [])], 0, stage.key, options);
  if (isWorkflowContainerNode(node)) return listRows(tree, melt(tree, node), 0, stage.key, options);
  return [{ kind: 'leaf', key: node.id, node, state: leafStateIn(tree, node, options.waiting), indent: 0 }];
}
