import { parseWorkflowScriptToolResult, type WorkflowScriptToolResult } from 'michi-shared';
import { michiToolNamed, normalizeToolResultEnvelope } from '../../../lib/turnPageReceipt';
import type { AssistantBlock, ToolCallState } from '../../../state/chatTypes';

const TOOL_NAMES = ['propose_workflow', 'run_workflow', 'michi_call_tool'] as const;

/** What a completed propose_workflow or run_workflow call answered, known by its output (JSON first); null for any other call. */
export function scriptToolResult(tool: ToolCallState): WorkflowScriptToolResult | null {
  if (tool.status !== 'completed' || !michiToolNamed(tool, TOOL_NAMES)) return null;
  const values = normalizeToolResultEnvelope(tool.output);
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const result = parseWorkflowScriptToolResult(values[i]);
    if (result) return result;
  }
  return null;
}

/**
 * A reply's blocks without the calls whose workflow has its card under the
 * reply (WorkflowScriptReceipt): the card says what the call did, so its tool
 * row would only say it again. A call still running, and one that failed or
 * was refused, keep their rows.
 */
export function withoutWorkflowCardCalls(blocks: AssistantBlock[] | undefined, toolCalls: readonly ToolCallState[]): AssistantBlock[] | undefined {
  const carded = new Set(toolCalls.filter(scriptToolResult).map((tool) => tool.id));
  if (!blocks || carded.size === 0) return blocks;
  const kept = blocks.filter((block) => block.kind !== 'tool' || !carded.has(block.toolCallId));
  return kept.length === blocks.length ? blocks : kept;
}
