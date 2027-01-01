import { isMichiNotWorkToolTitle, isTurnMetadataToolTitle } from './michiToolNames';
import { finalizeTurnContent, type DurableAssistantBlock as AssistantBlock, type DurableToolCall as ToolCallState } from './turnProjection';

const isHiddenInternalTool = isTurnMetadataToolTitle;
const isRunningStatus = (status: string | undefined) => !status || ['running', 'in_progress', 'pending'].includes(status);
const answerBlockShowsText = (block: AssistantBlock) => block.kind === 'answer' && !!finalizeTurnContent(block.rawText);

export function isAgentPlumbingTool(tool: Pick<ToolCallState, 'title' | 'inputJson'>): boolean {
  if (['ToolSearch', 'tool_search', 'TodoWrite'].includes(tool.title)) return true;
  let input: unknown;
  try { input = JSON.parse(tool.inputJson ?? 'null'); } catch { return false; }
  return !!input && typeof input === 'object' && ('completed_task_ids' in input || 'task_list_description' in input
    || ('command' in input && input.command === 'add' && 'tasks' in input && Array.isArray(input.tasks)));
}

/**
 * A finished turn, split for the line chrome's Work fold: the work folds into
 * one row above the final answer, which starts at the first text after the
 * last call that did work.
 */
export interface FinishedTurnSplit {
  work: AssistantBlock[];
  /** Images and questions from the work part. They stay visible under the fold. */
  lifted: AssistantBlock[];
  /** The final answer, its tool and question offsets rebased to its own run. */
  final: AssistantBlock[];
  /** The work part's tool calls, for the fold row's summary. */
  tools: ToolCallState[];
  /** Prose passages folded with the work. */
  notes: number;
}

/** Images, blocks and questions: what a fold of the work around them leaves on screen. */
export const isLiftedBlock = (block: AssistantBlock) => block.kind === 'image' || block.kind === 'blocks' || block.kind === 'user-input';

/**
 * The row of a Claude Code Mode script (runtime claudeCodeMode.ts). It stands
 * right before the first call the script made, and a script that made none has no row.
 */
export const isCodeModeScript = (tool: Pick<ToolCallState, 'title'>): boolean => tool.title === 'REPL';

/**
 * A call that did work: not one of Michi's that only shows the user something
 * or records something (shared MICHI_NOT_WORK_TOOL_ROLES, kept by the tool
 * register's ratchet), nor a runtime's plumbing (loading tool schemas, its plan),
 * nor a script's own row: the calls it made, which follow it, say whether it worked.
 */
export function didReplyWork(tool: ToolCallState): boolean {
  return !isMichiNotWorkToolTitle(tool.title) && !isAgentPlumbingTool(tool) && !isCodeModeScript(tool);
}

/**
 * The blocks of `tail`, cut off after `head`, as a run of their own. Tool and
 * question blocks sit at a run-local raw offset: the answer text since the
 * run's last thought (assistantBlocks.currentRunRawLength). The cut part drops
 * the answer text left behind in `head`, or the weave would place its blocks
 * mid-sentence and drop those past the end of its text.
 */
export function tailRun<Block extends AssistantBlock>(head: readonly Block[], tail: readonly Block[]): Block[] {
  let behind = 0;
  for (let i = head.length - 1; i >= 0; i--) {
    const block = head[i];
    if (block.kind === 'thinking') break;
    if (block.kind === 'answer') behind += block.rawText.length;
  }
  return tail.map((block) => ((block.kind === 'tool' || block.kind === 'user-input') && block.section === 'answer'
    ? { ...block, rawOffset: Math.max(0, block.rawOffset - behind) }
    : block));
}

/** A lifted block out of its text: a question opens a run of its own. */
export function liftedRun<Block extends AssistantBlock>(block: Block): Block {
  return block.kind === 'user-input' ? { ...block, rawOffset: 0 } : block;
}

/**
 * Null when the turn should stay as it is: it did no work, it has no final
 * answer (stopped or failed on a tool), a tool is still running, or the work
 * would show as a single line anyway.
 */
export function splitFinishedTurn(
  blocks: readonly AssistantBlock[] | undefined,
  toolCalls: readonly ToolCallState[],
  showThoughts: boolean,
  showsText: (block: AssistantBlock) => boolean = answerBlockShowsText,
): FinishedTurnSplit | null {
  if (!blocks || blocks.length === 0) return null;
  const byId = new Map(toolCalls.map((tool) => [tool.id, tool]));
  const toolOf = (block: AssistantBlock) => (block.kind === 'tool' ? byId.get(block.toolCallId) : undefined);
  const { lastWork, answerAt } = finishedAnswerBoundary(blocks, toolCalls, showsText);
  if (lastWork < 0 || answerAt < 0) return null;
  // The work runs to the last call or thought before the answer; a hidden metadata call is not one.
  let last = lastWork;
  for (let i = lastWork + 1; i < answerAt; i++) {
    const block = blocks[i];
    const tool = toolOf(block);
    if ((tool && !isHiddenInternalTool(tool.title)) || (block.kind === 'thinking' && block.rawText.trim())) last = i;
  }
  const head = blocks.slice(0, last + 1);
  const tail = blocks.slice(last + 1);
  if (tail.some((block) => {
    const tool = toolOf(block);
    return !!tool && isRunningStatus(tool.status);
  })) return null;

  const work = head.filter((block) => !isLiftedBlock(block));
  const tools: ToolCallState[] = [];
  let items = 0;
  let notes = 0;
  let inActivity = false;
  for (const block of work) {
    if (block.kind === 'answer') {
      if (showsText(block)) {
        items += 1;
        notes += 1;
        inActivity = false;
      }
      continue;
    }
    if (block.kind === 'tool') {
      const tool = byId.get(block.toolCallId);
      if (!tool) continue;
      if (isRunningStatus(tool.status)) return null;
      tools.push(tool);
      if (isHiddenInternalTool(tool.title)) continue;
    } else if (block.kind !== 'thinking' || !showThoughts) {
      continue;
    }
    if (!inActivity) items += 1;
    inActivity = true;
  }
  if (items <= 1) return null;

  const final = tailRun(head, tail);
  const lifted = head.filter(isLiftedBlock).map(liftedRun);
  return { work, lifted, final, tools, notes };
}

/** The same answer boundary for the page fold and every result preview. */
function finishedAnswerBoundary(
  blocks: readonly AssistantBlock[], toolCalls: readonly ToolCallState[],
  showsText: (block: AssistantBlock) => boolean = answerBlockShowsText,
): { lastWork: number; answerAt: number } {
  const byId = new Map(toolCalls.map((tool) => [tool.id, tool]));
  const toolOf = (block: AssistantBlock) => block.kind === 'tool' ? byId.get(block.toolCallId) : undefined;
  // The answer starts at the first text after the last call that did work. A card, a question or a note
  // to memory the agent adds after writing it, a thought about them, a failed show_blocks and its retry,
  // all stay with the answer: what the agent wrote before them is the answer, not a note.
  let lastWork = -1;
  blocks.forEach((block, i) => {
    const tool = toolOf(block);
    if (tool && didReplyWork(tool)) lastWork = i;
  });

  const answerAt = blocks.findIndex((block, i) => i > lastWork && showsText(block));

  return { lastWork, answerAt };
}

/** Final prose only; a tool-only or unfinished answer never falls back to the work notes.
 * Older messages without blocks retain their stored text. */
export function finalAnswerText(message: {
  content?: string | null; blocks?: readonly AssistantBlock[] | null; toolCalls?: readonly ToolCallState[] | null;
}): string {
  const blocks = message.blocks;
  if (!blocks?.length) return finalizeTurnContent(message.content ?? '');
  const { answerAt } = finishedAnswerBoundary(blocks, message.toolCalls ?? []);
  if (answerAt < 0) return '';
  return finalizeTurnContent(blocks.slice(answerAt).map((block) => block.kind === 'answer' ? block.rawText : '').join(''));
}

/** Stored message columns, decoded once before the shared answer rule. */
export function storedFinalAnswerText(content: string | null, blocks: string | null, toolCalls: string | null): string {
  const array = (raw: string | null): unknown[] => {
    try { const value: unknown = JSON.parse(raw ?? 'null'); return Array.isArray(value) ? value : []; } catch { return []; }
  };
  const parsedBlocks = array(blocks).filter((block): block is AssistantBlock => !!block && typeof block === 'object'
    && 'kind' in block && (block.kind !== 'answer' || ('rawText' in block && typeof block.rawText === 'string')));
  const parsedTools = array(toolCalls).filter((tool): tool is ToolCallState => !!tool && typeof tool === 'object'
    && 'id' in tool && 'title' in tool && typeof tool.title === 'string');
  return finalAnswerText({ content, blocks: parsedBlocks, toolCalls: parsedTools });
}
