/**
 * ⌘K in Bot mode (owner decision D13): a Bot's conversation opens in Bot
 * mode (its task's page beside the Bot it belongs to) instead of as a pane.
 * From any other area it goes to revealNode alone, which opens it in the
 * Bots area (owner 2026-12-18). Every other row, and every row while Bots
 * is off, opens as it always has.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from './CommandPalette';
import { paletteRow } from '../../test/paletteRow';
import type { NodeGroupedResult } from '../../services/api';

const store = vi.hoisted(() => ({
  selectProject: vi.fn(), revealNode: vi.fn(), activateTree: vi.fn(),
  prefs: { bypassPermissions: false, enableBotMode: true } as Record<string, unknown>,
  /** The conversations the Bot lookup knows as a Bot's. */
  botNodes: new Set<string>(),
  openBotConversation: vi.fn((_nodeId: string, _opts?: { messageId?: string }): boolean => false),
  searchNodes: [] as NodeGroupedResult[],
}));

vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({
    activeProject: { id: 'workspace-1', name: 'Workspace A', trees: [], activeTreeId: null },
    projects: [
      { id: 'workspace-1', name: 'Workspace A', trees: [] },
      { id: 'workspace-2', name: 'Workspace B', chatIds: ['task-session'], edges: [], createdAt: 1, activeTreeId: 't1',
        trees: [{ id: 't1', rootNodeId: 'task-session', name: 'Fix phone keyboard', createdAt: 1, lastActiveAt: 9 }] },
    ],
    selection: new Set<string>(),
    clearSelection: vi.fn(), openPane: vi.fn(), createDigest: vi.fn(), createMergedChat: vi.fn(), createThread: vi.fn(),
    activateTree: store.activateTree, archiveTree: vi.fn(), unarchiveTree: vi.fn(),
    selectProject: store.selectProject, revealNode: store.revealNode,
  }),
  useChatNodesSnapshot: () => ({ 'task-session': { nodeId: 'task-session', title: 'Fix phone keyboard', botId: 'bot-builder' } }),
  selectAllChats: () => [
    { id: 'task-session', title: 'Fix phone keyboard', projectId: 'workspace-2', projectName: 'Workspace B' },
    { id: 'chat-2', title: 'Pricing', projectId: 'workspace-2', projectName: 'Workspace B' },
  ],
}));
// The two sets a conversation row's state reads, as the sidebar's rows do: none here.
vi.mock('../../state/runningWork', () => ({ useRunningWorkNodeIds: () => new Set<string>() }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => new Set<string>() }));
vi.mock('../../state/prefs', () => ({
  usePrefsContext: () => null, usePrefs: () => ({ prefs: store.prefs, setPref: vi.fn() }) }));
vi.mock('../../lib/digestPrompt', () => ({ requestDigest: vi.fn() }));
vi.mock('../../state/useNodeSearch', () => ({
  useNodeSearch: () => ({ nodes: store.searchNodes, totalNodes: store.searchNodes.length, status: 'ready' }),
}));
vi.mock('../../state/bots/botDestination', () => ({ openBotConversation: store.openBotConversation }));

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.clearAllMocks();
  store.prefs = { bypassPermissions: false, enableBotMode: true };
  store.botNodes = new Set(['task-session']);
  store.openBotConversation.mockImplementation((nodeId) => store.botNodes.has(nodeId));
  store.searchNodes = [];
});

const input = () => screen.getByPlaceholderText('Find or do anything');
const pick = (name: string) => {
  fireEvent.change(input(), { target: { value: name } });
  fireEvent.click(screen.getByText(paletteRow(name)).closest('li')!);
};

describe('CommandPalette in Bot mode', () => {
  it('opens a Bot task’s conversation in Bot mode: no workspace switch, no pane', () => {
    const onClose = vi.fn();
    const setPage = vi.fn();
    render(<CommandPalette activePage="bots" setPage={setPage} onClose={onClose} />);
    pick('Fix phone keyboard');
    expect(store.openBotConversation).toHaveBeenCalledWith('task-session', { messageId: undefined });
    expect(store.selectProject).not.toHaveBeenCalled();
    expect(store.revealNode).not.toHaveBeenCalled();
    expect(setPage).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('opens a Recent thread that is a Bot task the same way', () => {
    const onClose = vi.fn();
    const setPage = vi.fn();
    render(<CommandPalette activePage="bots" setPage={setPage} onClose={onClose} />);
    fireEvent.click(screen.getByRole('list', { name: 'Recent' }).querySelector('.ui-menu-item')!);
    expect(store.openBotConversation).toHaveBeenCalledWith('task-session', { messageId: undefined });
    expect(store.activateTree).not.toHaveBeenCalled();
    expect(setPage).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('opens a message found in a Bot task there too, at that message', () => {
    store.searchNodes = [{
      nodeId: 'task-session', nodeTitle: 'Fix phone keyboard', workspaceId: 'workspace-2', workspaceName: 'Workspace B', treeId: 't1',
      lastMessageAt: 1, totalMatches: 1, breadcrumb: ['Fix phone keyboard'],
      snippets: [{ messageId: 'm2', role: 'assistant', snippet: 'blur the input first' }],
    }];
    render(<CommandPalette activePage="bots" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'blur' } });
    const activeRow = () => document.querySelector('[data-active="true"]')?.textContent ?? '';
    // The conversation's one row shows the sentence, and opens it.
    for (let i = 0; i < 20 && !activeRow().includes('blur the input first'); i += 1) fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(store.openBotConversation).toHaveBeenCalledWith('task-session', { messageId: 'm2' });
    expect(store.revealNode).not.toHaveBeenCalled();
  });

  it('hands a Bot’s conversation it has not read to revealNode, with no workspace switch', () => {
    store.botNodes = new Set();
    const onClose = vi.fn();
    render(<CommandPalette activePage="bots" setPage={vi.fn()} onClose={onClose} />);
    pick('Fix phone keyboard');
    expect(store.revealNode).toHaveBeenCalledWith('task-session', { messageId: undefined });
    expect(store.selectProject).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('opens an ordinary conversation as it always has', () => {
    render(<CommandPalette activePage="bots" setPage={vi.fn()} onClose={vi.fn()} />);
    pick('Pricing');
    expect(store.openBotConversation).toHaveBeenCalledWith('chat-2', { messageId: undefined });
    expect(store.selectProject).toHaveBeenCalledWith('workspace-2');
    expect(store.revealNode).toHaveBeenCalledWith('chat-2');
  });
});

describe('CommandPalette outside Bot mode', () => {
  it('hands a Bot task’s conversation to revealNode alone, which opens the Bots area: no workspace or thread switch here', () => {
    const onClose = vi.fn();
    const setPage = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={onClose} />);
    pick('Fix phone keyboard');
    expect(store.openBotConversation).not.toHaveBeenCalled();
    expect(store.revealNode).toHaveBeenCalledTimes(1);
    expect(store.revealNode).toHaveBeenCalledWith('task-session', { messageId: undefined });
    expect(store.selectProject).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();

    fireEvent.change(input(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('list', { name: 'Recent' }).querySelector('.ui-menu-item')!);
    expect(store.revealNode).toHaveBeenCalledTimes(2);
    expect(store.activateTree).not.toHaveBeenCalled();
    expect(setPage).not.toHaveBeenCalled();
  });

  it('opens an ordinary conversation as it always has there too', () => {
    render(<CommandPalette activePage="dashboard" setPage={vi.fn()} onClose={vi.fn()} />);
    pick('Pricing');
    expect(store.selectProject).toHaveBeenCalledWith('workspace-2');
    expect(store.revealNode).toHaveBeenCalledWith('chat-2');
  });

  it('does not while Settings › Experimental › Bots is off either, and offers no Bots command', () => {
    store.prefs = { bypassPermissions: false, enableBotMode: false };
    render(<CommandPalette activePage="bots" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'Bots' } });
    expect(screen.queryByText(paletteRow('Bots'))).toBeNull();
    pick('Fix phone keyboard');
    expect(store.openBotConversation).not.toHaveBeenCalled();
    expect(store.selectProject).toHaveBeenCalledWith('workspace-2');
    expect(store.revealNode).toHaveBeenCalledWith('task-session');
  });

  it('offers Bots under Navigate while the setting is on, and goes there', () => {
    const setPage = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={vi.fn()} />);
    pick('Bots');
    expect(setPage).toHaveBeenCalledWith('bots');
  });
});
