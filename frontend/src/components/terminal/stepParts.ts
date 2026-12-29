import { didReplyWork, isLiftedBlock, liftedRun, tailRun } from 'michi-shared';
import type { AssistantBlock, SubagentInfo, ToolCallState } from '../../state/chatTypes';
import { answerBlockShowsText, projectAnswerRun } from '../../state/streamingProjection';
import { michiToolName } from './michiToolCopy';
import { filterSubagentRelayedTools, isFailedStatus, isHiddenInternalTool } from './toolCallGrouping';
import { parseDetailObject } from './toolCallGrouping/toolInput';

/**
 * A reply whose agent listed its steps (backend/src/agents/stepsTool.ts), cut
 * for the steps card: what it did before the list, what it did under each
 * step, and the answer below the card. All of it comes from the reply's own
 * blocks in their order, so a live reply, a reattached one and a stored one
 * draw the same card.
 */

export type StepStatus = 'pending' | 'in_progress' | 'completed' | 'blocked';

export interface ReplyStep {
  text: string;
  status: StepStatus;
  /** With blocked: what it waits for. */
  note?: string;
  /** Since when it has been in progress (backend clock). */
  startedAt?: number;
  /** How long it was in progress before that; unset when it never was. */
  ms?: number;
}

/** Steps side by side that were done together, over the work both share. */
export interface StepRow {
  /** Stable for the reply's life. */
  key: string;
  steps: ReplyStep[];
  /** Empty for steps with no work of their own. */
  blocks: AssistantBlock[];
}

export interface StepSplit {
  /** The reply's first steps call, which names the card. */
  id: string;
  /** Text before the list too long to be a remark: it stays plain, over the card. */
  above: AssistantBlock[];
  /** What the agent did before it wrote the list. */
  before: AssistantBlock[];
  rows: StepRow[];
  /** Images, blocks and questions from the card's part of the reply: they stay on screen under it. */
  lifted: AssistantBlock[];
  /** The answer. */
  rest: AssistantBlock[];
  /** The calls in the card, for its summary. */
  tools: ToolCallState[];
}

/**
 * Text longer than this is no remark between two calls. Measured on 40 runs of
 * Claude, Codex and Kiro (2026-12-23): remarks end at 149 characters, half the
 * answers are over 749.
 */
export const REMARK_CHARS = 240;

const STATUSES: ReadonlySet<unknown> = new Set<StepStatus>(['pending', 'in_progress', 'completed', 'blocked']);
type ListedStep = Pick<ReplyStep, 'text' | 'status' | 'note'>;

const isSteps = (tool: ToolCallState) => michiToolName(tool.title) === 'steps';
/** A Code Mode script's row: it stands right before the first call the script made (runtime claudeCodeMode.ts). */
const isScript = (tool: ToolCallState | undefined) => !!tool && michiToolName(tool.title) === 'REPL';

/** The list a steps call wrote; null for a call that failed or whose input is not whole yet. */
function listOf(tool: ToolCallState): ListedStep[] | null {
  if (isFailedStatus(tool.status)) return null;
  let steps: unknown = parseDetailObject(tool.inputJson)?.steps;
  // Some models send an array as a JSON string.
  if (typeof steps === 'string') try { steps = JSON.parse(steps); } catch { return null; }
  if (!Array.isArray(steps) || steps.length === 0) return null;
  const list: ListedStep[] = [];
  for (const step of steps as Array<Record<string, unknown> | null>) {
    if (typeof step?.text !== 'string' || !step.text.trim()) return null;
    const note = typeof step.note === 'string' ? step.note.trim() : '';
    list.push({ text: step.text.trim(), status: STATUSES.has(step.status) ? step.status as StepStatus : 'pending', ...(note ? { note } : {}) });
  }
  return list;
}

/** Whether a reply's blocks hold a list, from block `from` on: the card is then its live row. */
export function hasSteps(blocks: readonly AssistantBlock[], toolCalls: readonly ToolCallState[], from = 0): boolean {
  const written = new Set(toolCalls.filter((tool) => isSteps(tool) && listOf(tool)).map((tool) => tool.id));
  return written.size > 0 && blocks.some((block, i) => i >= from && block.kind === 'tool' && written.has(block.toolCallId));
}

const isLong = (block: AssistantBlock) => block.kind === 'answer' && block.rawText.length > REMARK_CHARS
  && projectAnswerRun([block]).visibleText.trim().length > REMARK_CHARS;

const isOver = (status: StepStatus | undefined) => status === 'completed' || status === 'blocked';

interface Part { blocks: AssistantBlock[]; owned: boolean }
interface Track extends ReplyStep { part?: number }

/** The steps of `list` as `tracks` knows them: by their words, else, reworded, by their place. */
function follow(list: readonly ListedStep[], tracks: readonly Track[]): Array<Track | undefined> {
  const left = new Set(tracks);
  const take = (track: Track | undefined) => (track && left.delete(track) ? track : undefined);
  const same = list.map((step) => take([...left].find((track) => track.text === step.text)));
  return same.map((track, k) => track ?? take(tracks[k]));
}

/**
 * Null when the reply has no list. `live`: it still streams. `steered`: it
 * follows a message steered in, so what it says first answers that and stays
 * plain. A step's work is what follows the call that set it in progress; one
 * that ends without ever being in progress was done with the step before it
 * and shares its work.
 */
export function splitSteps(
  blocks: readonly AssistantBlock[] | undefined,
  toolCalls: readonly ToolCallState[],
  { live, steered = false, subagents }: { live: boolean; steered?: boolean; subagents?: readonly SubagentInfo[] },
): StepSplit | null {
  if (!blocks?.length) return null;
  // A subagent's own list is not the reply's.
  const own = new Set(filterSubagentRelayedTools(toolCalls.filter(isSteps), subagents).map((tool) => tool.id));
  if (own.size === 0) return null;
  const byId = new Map(toolCalls.map((tool) => [tool.id, tool]));
  const toolAt = (i: number) => { const block = blocks[i]; return block.kind === 'tool' ? byId.get(block.toolCallId) : undefined; };
  // Each list by the block it counts from: its call, or the script that opened with it, whose other calls follow the list.
  const lists = new Map<number, { list: ListedStep[]; call: ToolCallState }>();
  let lastWork = -1;
  for (let i = 0; i < blocks.length; i++) {
    const tool = toolAt(i);
    if (!tool) continue;
    const list = own.has(tool.id) ? listOf(tool) : null;
    if (list) lists.set(i > 0 && isScript(toolAt(i - 1)) ? i - 1 : i, { list, call: tool });
    if (didReplyWork(tool)) lastWork = i;
  }
  if (lists.size === 0) return null;
  const [[firstList, { call: firstCall }]] = lists;
  const [lastList, { list: latest }] = [...lists].pop()!;

  // Where the answer starts: text after the last work and the last list, once nothing is left to do, or text too
  // long to be a remark. A short one while steps remain belongs to the step under way.
  const ended = !live || latest.every((step) => isOver(step.status));
  const texts = blocks.flatMap((block, i) => (i > lastWork && answerBlockShowsText(block) ? [i] : []));
  const answerAt = texts.find((i) => (ended && i > lastList) || isLong(blocks[i])) ?? (live ? undefined : texts[0]) ?? blocks.length;

  const parts: Part[] = [];
  const outside: AssistantBlock[] = [];
  const lifted: AssistantBlock[] = [];
  const tools: ToolCallState[] = [];
  let tracks: Track[] = [];
  let current: number | undefined;
  const open = () => parts.push({ blocks: [], owned: false }) - 1;

  const apply = (list: readonly ListedStep[], at: number | undefined, first: boolean) => {
    const under = current;
    let started: number | undefined;
    const known = follow(list, tracks);
    tracks = list.map((step, k) => {
      const was = known[k];
      const track: Track = { ...was, text: step.text, status: step.status, note: step.note };
      const running = step.status === 'in_progress';
      if (running && was?.status !== 'in_progress') {
        track.startedAt = at;
        track.ms = was?.ms ?? 0;
        // Work since the list with no step in progress was this one's.
        track.part ??= started ?? (under !== undefined && !parts[under].owned ? under : open());
        started ??= track.part;
      } else if (!running) {
        if (was?.status === 'in_progress' && was.startedAt !== undefined && at !== undefined) track.ms = (was.ms ?? 0) + Math.max(0, at - was.startedAt);
        track.startedAt = undefined;
        if (isOver(step.status) && !isOver(was?.status) && !first) track.part ??= under;
      }
      if (track.part !== undefined) parts[track.part].owned = true;
      return track;
    });
    current = started ?? under ?? open();
  };

  for (let i = 0; i < blocks.length; i++) {
    const written = lists.get(i);
    const tool = toolAt(i);
    if (written) apply(written.list, written.call.startedAt, i === firstList);
    // A refused list says nothing.
    if (i >= answerAt || (tool && own.has(tool.id))) continue;
    if (isLiftedBlock(blocks[i])) { lifted.push(liftedRun(blocks[i])); continue; }
    if (tool && !isHiddenInternalTool(tool.title)) tools.push(tool);
    (current === undefined ? outside : parts[current].blocks).push(blocks[i]);
  }

  // A part none of the steps has (they never started, or the agent dropped the step) goes with the work before it.
  const listed = new Set(tracks.map((track) => track.part));
  let into = outside;
  parts.forEach((part, k) => {
    if (listed.has(k)) into = part.blocks;
    else into.push(...part.blocks);
  });

  const rows: Array<StepRow & { part?: number }> = [];
  const drawn = new Set<number>();
  for (const { part, ...step } of tracks) {
    const last = rows[rows.length - 1];
    if (part !== undefined && last?.part === part) { last.steps.push(step); continue; }
    const shown = part !== undefined && !drawn.has(part) ? part : undefined;
    if (shown !== undefined) drawn.add(shown);
    rows.push({ key: shown === undefined ? `step ${rows.length}` : `part ${shown}`, part: shown, steps: [step], blocks: shown === undefined ? [] : parts[shown].blocks });
  }

  const plain = outside.findLastIndex((block) => (steered ? answerBlockShowsText(block) : isLong(block))) + 1;
  return {
    id: firstCall.id,
    above: outside.slice(0, plain),
    before: outside.slice(plain),
    rows: rows.map(({ part: _part, ...row }) => row),
    lifted,
    rest: tailRun(blocks.slice(0, answerAt), blocks.slice(answerAt).filter((block) => block.kind !== 'tool' || !own.has(block.toolCallId))),
    tools,
  };
}

/** One line of an opened part: a thought, a remark to the user, or a call. */
export type StepItem =
  | { kind: 'thought' | 'remark'; key: string; text: string; streaming: boolean }
  | { kind: 'tool'; key: string; tool: ToolCallState };

/** What an opened part shows, in the order it happened. */
export function stepItems(blocks: readonly AssistantBlock[], tools: ReadonlyMap<string, ToolCallState>, showThoughts: boolean): StepItem[] {
  const items: StepItem[] = [];
  for (const block of blocks) {
    if (block.kind === 'tool') {
      const tool = tools.get(block.toolCallId);
      if (tool) items.push({ kind: 'tool', key: tool.id, tool });
    } else if (block.kind === 'answer') {
      if (answerBlockShowsText(block)) items.push({ kind: 'remark', key: block.id, text: projectAnswerRun([block]).visibleText.trim(), streaming: !!block.streaming });
    } else if (block.kind === 'thinking' && showThoughts && block.rawText.trim()) {
      const last = items[items.length - 1];
      // Fragments of one thought.
      if (last?.kind === 'thought') Object.assign(last, { text: last.text + block.rawText, streaming: !!block.streaming });
      else items.push({ kind: 'thought', key: block.id, text: block.rawText, streaming: !!block.streaming });
    }
  }
  return items;
}
