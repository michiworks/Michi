import type { AssistantBlock, ToolCallState } from '../../../state/chatTypes';
import { michiToolName } from '../michiToolCopy';
import { isFailedStatus, isRunningStatus, isStoppedStatus } from '../toolCallGrouping/toolStatus';
import { withoutCalls } from '../withoutCalls';

/** What show_blocks answers when it refuses a call (agents/showBlocks.ts), whatever status a runtime gives the call. */
const REFUSED = /show_blocks failed:/;

/**
 * A reply's blocks without the finished show_blocks calls whose blocks it
 * draws: the cards say what the call did, so its tool row would only say it
 * again. A call still running, one that failed, was refused or stopped, and
 * one whose blocks never came keep their rows. Calls and the block sets they
 * drew pair up in order, in the same message; a call that drew nothing takes
 * no set. Nothing in the stream names the call a set came from.
 */
export function withoutDrawnBlocksCalls(blocks: AssistantBlock[] | undefined, toolCalls: readonly ToolCallState[]): AssistantBlock[] | undefined {
  if (!blocks?.some((block) => block.kind === 'blocks')) return blocks;
  const byId = new Map(toolCalls.map((tool) => [tool.id, tool]));
  const calls: ToolCallState[] = [];
  const drawn = new Set<string>();
  blocks.forEach((block) => {
    if (block.kind === 'tool') {
      const tool = byId.get(block.toolCallId);
      if (tool && michiToolName(tool.title) === 'show_blocks' && !isFailedStatus(tool.status) && !isStoppedStatus(tool.status)
        && !REFUSED.test(tool.output ?? '')) calls.push(tool);
    } else if (block.kind === 'blocks') {
      const call = calls.shift();
      if (call && !isRunningStatus(call.status)) drawn.add(call.id);
    }
  });
  return withoutCalls(blocks, toolCalls, drawn);
}
