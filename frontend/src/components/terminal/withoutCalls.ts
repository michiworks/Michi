import { isCodeModeScript } from 'michi-shared';
import type { AssistantBlock, ToolCallState } from '../../state/chatTypes';

/**
 * A reply's blocks without the calls `gone` names, which something else on
 * screen stands for, nor the row of a Code Mode script left with none of its
 * calls. The same list when nothing goes.
 */
export function withoutCalls(blocks: AssistantBlock[], toolCalls: readonly ToolCallState[], gone: ReadonlySet<string>): AssistantBlock[] {
  if (gone.size === 0) return blocks;
  const scripts = new Set(toolCalls.filter(isCodeModeScript).map((tool) => tool.id));
  const dropped = new Set(gone);
  // From the end, so a script's calls are known at its row. Text or a thought starts the next step, whose calls are not its.
  let lost = false;
  let kept = false;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.kind === 'tool' && !scripts.has(block.toolCallId)) {
      if (gone.has(block.toolCallId)) lost = true;
      else kept = true;
      continue;
    }
    if (block.kind === 'tool' && lost && !kept) dropped.add(block.toolCallId);
    if (block.kind === 'tool' || block.kind === 'answer' || block.kind === 'thinking') lost = kept = false;
  }
  const left = blocks.filter((block) => block.kind !== 'tool' || !dropped.has(block.toolCallId));
  return left.length === blocks.length ? blocks : left;
}
