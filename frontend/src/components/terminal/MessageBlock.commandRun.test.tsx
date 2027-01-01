import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatNodeState, Project } from '../../state/chatTypes';
import { MessageBlock } from './MessageBlock';
import { CommandOutputQuoteContext } from '../CodeBlockRunContext';

const state = vi.hoisted(() => ({
  projects: [] as Project[],
  nodes: {} as Record<string, ChatNodeState>,
  openTerminalPane: vi.fn(),
  list: vi.fn(),
}));
vi.mock('../../state/chatStore', () => ({
  useOptionalChatProjects: () => ({ projects: state.projects }),
  useOptionalChatActions: () => ({ openTerminalPane: state.openTerminalPane }),
  useChatActions: () => ({}),
  useOptionalNodesSelector: (selector: (nodes: typeof state.nodes) => unknown) => selector(state.nodes),
}));
vi.mock('../../services/api/commandRuns', () => ({
  listCommandRuns: state.list,
  startCommandRun: vi.fn(), stopCommandRun: vi.fn(), clearCommandRun: vi.fn(),
  CommandRunLink: class {},
  CommandRunApiError: class extends Error {},
}));

const text = '```sh\necho hello\n```';
const message = { id: 'message', role: 'assistant', text, toolCalls: [], streaming: false } as ChatMessage;
const props = { index: 0, showThoughts: true, density: 'comfortable' as const, copyText: () => text };
beforeEach(() => {
  state.projects = [{
    id: `workspace-${Math.random()}`, name: 'Workspace', cwd: '/workspace', chatIds: ['node'], edges: [], createdAt: 1,
    trees: [{ id: 'tree', rootNodeId: 'node', name: 'Thread', createdAt: 1 }], activeTreeId: 'tree',
  } as unknown as Project];
  state.nodes = { node: { nodeId: 'node', projectId: state.projects[0].id, kind: 'chat', messages: [] } as unknown as ChatNodeState };
  state.list.mockReset().mockResolvedValue({ available: true, runs: [] });
});
afterEach(cleanup);

function view(m = message, readOnly = false) {
  return render(<CommandOutputQuoteContext.Provider value={vi.fn()}>
    <MessageBlock {...props} m={m} workspaceId={state.projects[0].id} nodeId="node" readOnly={readOnly} />
  </CommandOutputQuoteContext.Provider>);
}

it('offers Run in a completed answer but never in its thoughts or a user message', async () => {
  const rendered = view({ ...message, thought: '```sh\necho secret\n```' });
  expect(await screen.findByRole('button', { name: 'Run' })).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Run' })).toHaveLength(1);
  rendered.unmount();
  view({ ...message, role: 'user' });
  expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
});

it('waits for the whole message to finish, including completed fences in a live answer', async () => {
  const rendered = view({ ...message, streaming: true });
  expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
  rendered.rerender(<CommandOutputQuoteContext.Provider value={vi.fn()}>
    <MessageBlock {...props} m={message} workspaceId={state.projects[0].id} nodeId="node" />
  </CommandOutputQuoteContext.Provider>);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy());
});

it.each(['read-only', 'workspace-archive', 'tree-archive', 'system', 'no-folder'] as const)('omits Run in %s', (kind) => {
  const workspace = state.projects[0];
  if (kind === 'workspace-archive') workspace.archivedAt = 10;
  if (kind === 'tree-archive') workspace.trees[0].archivedAt = 10;
  if (kind === 'system') workspace.system = 'assistant';
  if (kind === 'no-folder') workspace.cwd = undefined;
  view(message, kind === 'read-only');
  expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
  expect(state.list).not.toHaveBeenCalled();
});
