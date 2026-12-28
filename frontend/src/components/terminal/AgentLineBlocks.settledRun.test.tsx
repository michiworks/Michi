import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ToolCallState } from '../../state/chatTypes';
import { LineRun, type LineRunItem } from './AgentLineBlocks';
import { summarizeOutcome } from './toolCallGrouping';
import { indexBackendProjects, setKnownBackendConnections } from '../../config/backendConnections';

vi.mock('./toolCallGrouping', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./toolCallGrouping')>();
  return { ...actual, summarizeOutcome: vi.fn(actual.summarizeOutcome) };
});

const T0 = 1_000_000;
const tools: ToolCallState[] = [
  { id: 'a', title: 'Read', kind: 'read', status: 'completed', startedAt: T0, endedAt: T0 + 300, inputJson: JSON.stringify({ file_path: '/repo/src/index.css' }) },
  { id: 'b', title: 'Edit', kind: 'edit', status: 'completed', startedAt: T0 + 400, endedAt: T0 + 900, inputJson: JSON.stringify({ file_path: '/repo/src/index.css', old_string: 'a', new_string: 'b' }) },
  { id: 'c', title: 'Bash', kind: 'tool', status: 'completed', startedAt: T0 + 1000, endedAt: T0 + 4000, inputJson: JSON.stringify({ command: 'npm run typecheck -w frontend' }) },
];
const itemsOf = (calls: readonly ToolCallState[]): LineRunItem[] => calls.map((tool) => ({ kind: 'tool', key: tool.id, tool }));

/** A parent that re-renders for something else (another node, a clock). */
function Host({ items }: { items: LineRunItem[]; tick: number }) {
  return <LineRun items={items} live={false} kind="group" />;
}

afterEach(() => {
  cleanup();
  vi.mocked(summarizeOutcome).mockClear();
});

describe('a settled run line', () => {
  it('words its run once while its calls stay the same', () => {
    const items = itemsOf(tools);
    const { container, rerender } = render(<Host items={items} tick={0} />);
    const sentence = container.querySelector('.agent-line__sentence')?.getAttribute('title');
    expect(sentence).toBe('Edited index.css; typecheck passed');
    expect(summarizeOutcome).toHaveBeenCalledTimes(1);
    for (let tick = 1; tick <= 3; tick++) rerender(<Host items={items} tick={tick} />);
    expect(summarizeOutcome).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.agent-line__sentence')?.getAttribute('title')).toBe(sentence);
  });

  it('words it again when a call changes', () => {
    const { container, rerender } = render(<Host items={itemsOf(tools)} tick={0} />);
    const failed = { ...tools[2], status: 'failed', output: 'error TS2322' };
    rerender(<Host items={itemsOf([tools[0], tools[1], failed])} tick={1} />);
    expect(summarizeOutcome).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('typecheck failed');
  });

  it('names another machine once the window knows it, though the call was drawn before', () => {
    const send: ToolCallState = {
      id: 'd', title: 'mcp____michi_internal____send_to_thread', kind: 'tool', status: 'completed', startedAt: T0, endedAt: T0 + 300,
      inputJson: JSON.stringify({ workspaceId: 'remote:conn-dev:ws-dev', text: 'Run the soak test.' }),
    };
    const items = itemsOf([send]);
    const { container, rerender } = render(<Host items={items} tick={0} />);
    expect(container.textContent).toContain('Handed to another machine');
    try {
      setKnownBackendConnections([{ id: 'conn-dev', name: 'devbox', transport: 'ssh', sshHost: 'dev', hasToken: true, createdAt: 1, updatedAt: 1 }]);
      indexBackendProjects([{ id: 'remote:conn-dev:ws-dev', backendConnectionId: 'conn-dev', chatIds: [], name: 'michi-dev' }]);
      rerender(<Host items={items} tick={1} />);
      expect(container.textContent).toContain('Handed to devbox · New thread in michi-dev');
    } finally {
      setKnownBackendConnections([]);
      indexBackendProjects([]);
    }
  });
});
