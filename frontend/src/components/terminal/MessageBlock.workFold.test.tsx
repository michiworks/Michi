import { describe, expect, it } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { PaneReadingContext, type PaneReading } from './PaneReadingContext';
import { MessageBlock } from './MessageBlock';
import type { AssistantBlock, ChatMessage, SubagentInfo, ToolCallState } from '../../state/chatTypes';

const NOTE = 'No file overlap with dev. Committing and merging.';
const FINAL = 'Merged into dev as abc12345.';

const bash = (id: string, description: string): ToolCallState => ({
  id, title: 'Bash', kind: 'bash', status: 'completed', startedAt: 1_000, endedAt: 2_000,
  inputJson: JSON.stringify({ command: `git ${id}`, description }),
});
const tools = [bash('t1', 'Check git status'), bash('t2', 'Merge the fix branch')];
const blocks: AssistantBlock[] = [
  { id: 'b0', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 0 },
  { id: 'b1', kind: 'answer', rawText: NOTE },
  { id: 'b2', kind: 'tool', toolCallId: 't2', section: 'answer', rawOffset: NOTE.length },
  { id: 'b3', kind: 'answer', rawText: `\n\n[TITLE: Merge the fix]\n\n${FINAL}` },
];
const message: ChatMessage = { id: 'a1', role: 'assistant', text: NOTE + FINAL, toolCalls: tools, blocks, streaming: false };

function renderTurn(m: ChatMessage, opts: { hideActions?: boolean; subagents?: SubagentInfo[]; reading?: PaneReading } = {}) {
  return render(turn(m, opts));
}

function turn(m: ChatMessage, opts: { hideActions?: boolean; subagents?: SubagentInfo[]; reading?: PaneReading } = {}) {
  return (
    <PaneReadingContext.Provider value={opts.reading ?? null}>
    <div data-msg-id={m.id}>
    <MessageBlock
      m={m}
      index={1}
      isDark={false}
      copyText={() => ''}
      showThoughts
      density="comfortable"
      usageInfo={m.streaming ? undefined : { durationMs: 64_900 }}
      hideActions={opts.hideActions}
      subagents={opts.subagents}
    />
    </div>
    </PaneReadingContext.Provider>
  );
}

describe('MessageBlock — Work fold', () => {
  it('folds a finished turn’s work into one row above its final answer', () => {
    const { getByRole, queryByText, getByText } = renderTurn(message);
    const row = getByRole('button', { name: /Worked for/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    const words = row.textContent!.replace(/\u00A0/g, ' ');
    expect(words).toContain('Worked for 1m 5s');
    expect(words).toContain('ran 2 commands · 1 note');
    getByText(FINAL);
    expect(queryByText(NOTE)).toBeNull();
    expect(queryByText('[TITLE: Merge the fix]', { exact: false })).toBeNull();

    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    const note = getByText(NOTE);
    expect(note.closest('.agent-line-workfold__work')).not.toBeNull();
    expect(getByText(FINAL).closest('.agent-line-workfold')).toBeNull();
  });

  it('shows the work as it runs and folds it once the turn is over', () => {
    const live: ChatMessage = { ...message, streaming: true, blocks: blocks.map((b) => (b.id === 'b3' ? { ...b, streaming: true } : b)) };
    const { queryByRole, getByText, rerender } = renderTurn(live);
    getByText(NOTE);
    expect(queryByRole('button', { name: /Worked for/ })).toBeNull();

    rerender(
      <MessageBlock m={message} index={1} isDark={false} copyText={() => ''} showThoughts density="comfortable" usageInfo={{ durationMs: 64_900 }} />,
    );
    expect(queryByRole('button', { name: /Worked for/ })).not.toBeNull();
  });

  it('waits while the conversation still runs the turn, or an agent it started runs on', () => {
    expect(renderTurn(message, { hideActions: true }).queryByRole('button', { name: /Worked for/ })).toBeNull();
    const agent: SubagentInfo = {
      sessionId: 's1', sessionName: 'Explore', agentName: 'Explore', initialQuery: 'Run the suite', status: 'terminated',
      background: true, group: 'g', dependsOn: [],
    };
    expect(renderTurn(message, { subagents: [agent] }).queryByRole('button', { name: /Worked for/ })).toBeNull();
  });

  it('says nothing failed when the failed call was a SubAgent\'s own, relayed to the parent', () => {
    const relayed: ToolCallState = { ...bash('r1', 'Run the subagent check'), status: 'failed', output: 'Exit code 1' };
    const agent: SubagentInfo = {
      sessionId: 's1', sessionName: 'Explore', agentName: 'Explore', initialQuery: 'Check', status: 'terminated', group: 'g', dependsOn: [],
      activity: [{ id: 'r1', kind: 'tool', title: 'Bash', status: 'failed' }],
    };
    const withRelayed: ChatMessage = {
      ...message,
      toolCalls: [tools[0], relayed, tools[1]],
      blocks: [blocks[0], blocks[1], { id: 'br', kind: 'tool', toolCallId: 'r1', section: 'answer', rawOffset: NOTE.length }, blocks[2], blocks[3]],
    };
    const row = renderTurn(withRelayed, { subagents: [agent] }).getByRole('button', { name: /Worked for/ });
    expect(row.textContent).not.toMatch(/failed/);
  });
});

describe('MessageBlock — Work fold and the reader', () => {
  const shown = (view: ReturnType<typeof render>) => view.getByRole('button', { name: /Worked for/ }).getAttribute('aria-expanded');
  const pane = (): PaneReading => ({ openFolds: new Set(), position: { current: null } });

  it('comes back open in the pane it was opened in, and shut in another', () => {
    const reading = pane();
    const first = renderTurn(message, { reading });
    fireEvent.click(first.getByRole('button', { name: /Worked for/ }));
    first.unmount();
    const again = renderTurn(message, { reading });
    expect(shown(again)).toBe('true');
    again.unmount();
    expect(shown(renderTurn(message, { reading: pane() }))).toBe('false');
  });

  it('comes back with the steps open that were open inside it', () => {
    const reading = pane();
    const step = (view: ReturnType<typeof render>) => view.getByRole('button', { name: /Check git status/ });
    const first = renderTurn(message, { reading });
    fireEvent.click(first.getByRole('button', { name: /Worked for/ }));
    fireEvent.click(step(first));
    first.unmount();
    const again = renderTurn(message, { reading });
    expect(step(again).getAttribute('aria-expanded')).toBe('true');
    expect(again.getByRole('button', { name: /Merge the fix branch/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it.each([['its work', NOTE, 'true'], ['its answer', FINAL, 'false']])('as a turn ends with the reader in %s', (_where, text, open) => {
    const reading = pane();
    const live = { ...message, streaming: true };
    const view = renderTurn(live, { reading });
    const block = view.getByText(text);
    reading.position.current = { width: 600, columnWidth: 560, first: 'a1', atEnd: false, line: null, lead: null, selected: false, block, frame: block.closest<HTMLElement>('[data-msg-id]'), offset: 0, share: 0 };
    view.rerender(turn(message, { reading }));
    expect(shown(view)).toBe(open);
  });
});
