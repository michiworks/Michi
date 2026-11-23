import { createContext, type ReactNode } from 'react';
import type { AssistantBlock, ChatMessage, ToolCallState } from '../../state/chatTypes';

/**
 * A message steered into a running turn is stored before the reply it was
 * sent into (backend writeSteeredMessages), and memory, continuation and the
 * agent read it there. It shows where it arrived: under what the reply had
 * shown by then, above what the agent did after it.
 */
export interface SteerInterjection {
  /** How many of the reply's blocks show above the message. */
  at: number;
  /** The steered message's id. */
  id: string;
}

export interface SteerLayout {
  /** Reply id → the steered messages it shows inside, in order. */
  byReply: ReadonlyMap<string, readonly SteerInterjection[]>;
  /** Id → index of each steered message a reply shows inside. */
  inline: ReadonlyMap<string, number>;
}

const NO_LAYOUT: SteerLayout = { byReply: new Map(), inline: new Map() };

function blockStartedAt(block: AssistantBlock, tools: ReadonlyMap<string, ToolCallState>): number | undefined {
  if (block.kind === 'answer' || block.kind === 'thinking') return block.startedAt;
  if (block.kind === 'tool') return tools.get(block.toolCallId)?.startedAt;
  return undefined;
}

/**
 * How many of a reply's blocks started before `at`, on the backend clock
 * that also stamps the blocks. A block without a time stays with the one
 * before it. A reply with no times at all, saved before blocks had them,
 * gives 0: the message stays above it.
 */
export function blocksBefore(blocks: readonly AssistantBlock[], toolCalls: readonly ToolCallState[], at: number): number {
  const tools = new Map(toolCalls.map((tool) => [tool.id, tool]));
  let timed = false;
  for (let k = 0; k < blocks.length; k++) {
    const startedAt = blockStartedAt(blocks[k], tools);
    if (startedAt === undefined) continue;
    if (startedAt >= at) return k;
    timed = true;
  }
  return timed ? blocks.length : 0;
}

/** Where each steered message in `messages` shows. One sent before the reply showed anything stays above it. */
export function steerLayout(messages: readonly ChatMessage[]): SteerLayout {
  let byReply: Map<string, SteerInterjection[]> | undefined;
  let inline: Map<string, number> | undefined;
  for (let i = 1; i < messages.length; i++) {
    const reply = messages[i];
    if (reply.role !== 'assistant' || !reply.blocks?.length) continue;
    let first = i;
    while (first > 0 && messages[first - 1].role === 'user' && messages[first - 1].steered) first--;
    let placed: SteerInterjection[] | undefined;
    let last = 0;
    for (let j = first; j < i; j++) {
      const steer = messages[j];
      if (steer.createdAt === undefined) continue;
      last = Math.max(last, blocksBefore(reply.blocks, reply.toolCalls, steer.createdAt));
      if (last === 0) continue;
      (placed ??= []).push({ at: last, id: steer.id });
      (inline ??= new Map()).set(steer.id, j);
    }
    if (placed) (byReply ??= new Map()).set(reply.id, placed);
  }
  return byReply && inline ? { byReply, inline } : NO_LAYOUT;
}

export function sameSteers(a: readonly SteerInterjection[] | undefined, b: readonly SteerInterjection[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return !a?.length && !b?.length;
  return a.length === b.length && a.every((steer, k) => steer.at === b[k].at && steer.id === b[k].id);
}

/**
 * `steers` placed among `shown`: the blocks of the reply that render, its
 * own `blocks` (which each `at` counts) less some it hides, in order. Each
 * steered message stays under the same blocks.
 */
export function steersAmong(
  steers: readonly SteerInterjection[] | undefined,
  blocks: readonly AssistantBlock[] | undefined,
  shown: readonly AssistantBlock[] | undefined,
): readonly SteerInterjection[] | undefined {
  if (!steers?.length || !blocks || !shown || shown === blocks) return steers;
  // How many shown blocks are among the first k of `blocks`, for each k.
  const shownBefore = [0];
  let kept = 0;
  for (const block of blocks) {
    if (block === shown[kept]) kept++;
    shownBefore.push(kept);
  }
  return steers.map((steer) => {
    const at = shownBefore[Math.min(Math.max(steer.at, 0), blocks.length)];
    return at === steer.at ? steer : { ...steer, at };
  });
}

/** A stretch of a reply between steered messages, and the message under it. */
export interface ReplySegment {
  /** The reply's own blocks in this stretch. */
  source: readonly AssistantBlock[];
  /** What renders: `source` with tool and question offsets rebased to the stretch. */
  blocks: AssistantBlock[];
  /** The text of the runs `source` continues, which its offsets count. */
  behind: readonly [answer: number, thinking: number];
  steerId?: string;
}

/**
 * Tool and question blocks sit at a raw offset into the text of their run so
 * far: answer text since the last thought, or thought text since the last
 * answer (shared turnProjection currentRunLength). A stretch renders as runs
 * of its own, so its blocks drop the text left above it, or the weave would
 * place them mid-sentence or past the end of their text.
 */
function textBehind(blocks: readonly AssistantBlock[], from: number): [number, number] {
  let answer = 0;
  let thinking = 0;
  let answerOpen = true;
  let thinkingOpen = true;
  for (let k = from - 1; k >= 0 && (answerOpen || thinkingOpen); k--) {
    const block = blocks[k];
    if (block.kind === 'answer') {
      if (answerOpen) answer += block.rawText.length;
      thinkingOpen = false;
    } else if (block.kind === 'thinking') {
      if (thinkingOpen) thinking += block.rawText.length;
      answerOpen = false;
    }
  }
  return [answer, thinking];
}

function rebase(source: readonly AssistantBlock[], [answer, thinking]: readonly [number, number]): AssistantBlock[] {
  if (!answer && !thinking) return source.slice();
  let inAnswerRun = true;
  let inThinkingRun = true;
  return source.map((block) => {
    if (block.kind === 'answer') inThinkingRun = false;
    if (block.kind === 'thinking') inAnswerRun = false;
    if (block.kind !== 'tool' && block.kind !== 'user-input') return block;
    const behind = block.section === 'answer' ? (inAnswerRun ? answer : 0) : (inThinkingRun ? thinking : 0);
    return behind ? { ...block, rawOffset: Math.max(0, block.rawOffset - behind) } : block;
  });
}

const sameBlocks = (a: readonly AssistantBlock[], b: readonly AssistantBlock[]) =>
  a.length === b.length && a.every((block, k) => block === b[k]);

/**
 * The reply's blocks cut where `steers` arrived, each stretch followed by its
 * steered message; the last stretch has none. A stretch whose blocks did not
 * change keeps its arrays from `previous`, so a streamed chunk re-renders
 * only the stretch it lands in.
 */
export function splitReplyAtSteers(
  blocks: readonly AssistantBlock[],
  steers: readonly SteerInterjection[],
  previous?: readonly ReplySegment[],
): ReplySegment[] {
  const segments: ReplySegment[] = [];
  let from = 0;
  const push = (to: number, steerId?: string) => {
    const source = blocks.slice(from, to);
    const behind = from === 0 ? [0, 0] as const : textBehind(blocks, from);
    const prior = previous?.[segments.length];
    const kept = prior && prior.steerId === steerId && prior.behind[0] === behind[0] && prior.behind[1] === behind[1]
      && sameBlocks(prior.source, source);
    segments.push(kept ? prior : { source, blocks: rebase(source, behind), behind, ...(steerId ? { steerId } : {}) });
    from = to;
  };
  for (const steer of steers) push(Math.min(Math.max(steer.at, from), blocks.length), steer.id);
  push(blocks.length);
  return segments;
}

/** Renders a steered message inside its reply (PaneMessageList provides it). */
export const SteerSlotContext = createContext<((id: string) => ReactNode) | null>(null);
