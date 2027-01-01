import { describe, expect, it } from 'vitest';
import type { AssistantBlock, ToolCallState } from '../../../state/chatTypes';
import { withoutWorkflowCardCalls } from './scriptToolResult';

const started = JSON.stringify({ status: 'workflow_started', runId: 'wfr_1', revision: 1 });
const tool = (id: string, title: string, status: string, output?: string): ToolCallState => ({ id, title, status, kind: 'other', output });
const blocks: AssistantBlock[] = [
  { id: 't', kind: 'answer', rawText: 'Started.' },
  { id: 'b', kind: 'tool', toolCallId: 'c', section: 'answer', rawOffset: 0 },
];
const shown = (call: ToolCallState) => withoutWorkflowCardCalls(blocks, [call])?.map((block) => block.id);

describe('withoutWorkflowCardCalls', () => {
  it('drops the call its card stands for, in any runtime’s spelling', () => {
    for (const title of ['run_workflow', 'mcp____michi_internal____propose_workflow', '@michi/run_workflow']) {
      expect(shown(tool('c', title, 'completed', started)), title).toEqual(['t']);
    }
  });

  it('keeps a call that runs, failed or answered no run', () => {
    expect(shown(tool('c', 'run_workflow', 'in_progress'))).toEqual(['t', 'b']);
    expect(shown(tool('c', 'run_workflow', 'failed', started))).toEqual(['t', 'b']);
    expect(shown(tool('c', 'run_workflow', 'completed', 'run_workflow failed: no such workflow'))).toEqual(['t', 'b']);
  });

  it('drops the row of the Code Mode script that made only that call', () => {
    const scripted: AssistantBlock[] = [blocks[0], { id: 'r', kind: 'tool', toolCallId: 'script', section: 'answer', rawOffset: 8 }, blocks[1]];
    const calls = [tool('script', 'REPL', 'completed'), tool('c', 'run_workflow', 'completed', started)];
    expect(withoutWorkflowCardCalls(scripted, calls)?.map((block) => block.id)).toEqual(['t']);
  });

  it('gives back the same list when there is nothing to drop', () => {
    expect(withoutWorkflowCardCalls(blocks, [tool('c', 'Bash', 'completed')])).toBe(blocks);
    expect(withoutWorkflowCardCalls(undefined, [])).toBeUndefined();
  });
});
