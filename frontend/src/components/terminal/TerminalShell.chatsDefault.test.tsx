import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import TerminalShell from './TerminalShell';
import { PrefsProvider } from '../../state/prefs';

const store = vi.hoisted(() => ({
  hydrated: true,
  projects: [] as Array<Record<string, unknown>>,
  enterChatsWorkspace: vi.fn(() => Promise.resolve('chats-default')),
}));

vi.mock('./pages/Home', () => ({ default: () => <div>Conversation home</div> }));
vi.mock('./pages/Dashboard', () => ({ default: () => <div>Conversation dashboard</div> }));
vi.mock('./pages/settings/AppearancePane', () => ({ AppearancePane: () => <div>Appearance pane</div> }));
vi.mock('../../state/pages/useSpaces', () => ({ useSpaces: () => ({ spaces: [], status: 'ready', error: null, refresh: vi.fn() }) }));
vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  return {
    ...actual,
    useChatProjects: () => ({
      activeProject: null, activeProjectId: null, projects: store.projects, order: [], edges: [], theme: 'light', availableModes: [],
      agentStatus: null, warmFailedError: null, focusedNodeId: null, selection: new Set<string>(), hydrated: store.hydrated,
      treeSelection: new Set<string>(), searchHighlightTerm: null,
    }),
    useChatPanes: () => ({ openPanes: [], focusedPane: null, focusNonce: 0, paneItems: {}, viewMode: 'single' as const }),
    useChatActions: () => ({
      createProject: vi.fn(), enterChatsWorkspace: store.enterChatsWorkspace, focusPane: () => {}, closePane: () => {},
      openPane: () => {}, createBlankChild: vi.fn(), restoreLastDeletion: vi.fn(), clearSelection: () => {}, clearTreeSelection: () => {},
      selectAllTrees: () => {}, selectProject: () => {},
    }),
    useStructuralSelector: (s: (n: Record<string, unknown>) => unknown) => s({}),
    useChatNodesSnapshot: () => ({}),
    useNodesSelector: (s: (n: Record<string, unknown>) => unknown) => s({}),
    useChatNodeReader: () => () => undefined,
    useChatNode: () => null,
    chatLabel: () => '',
  };
});

const shell = () => <PrefsProvider><TerminalShell /></PrefsProvider>;
const setUp = (onboardingCompletedAt: number | null) => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt, sidebarCollapsed: false }));

describe('TerminalShell with no workspace', () => {
  beforeEach(() => {
    store.hydrated = true;
    store.projects = [];
    store.enterChatsWorkspace.mockClear();
    setUp(1);
  });

  it('starts in Chats instead of asking for a workspace, once the workspaces have loaded', async () => {
    store.hydrated = false;
    const view = render(shell());
    expect(store.enterChatsWorkspace).not.toHaveBeenCalled();
    store.hydrated = true;
    view.rerender(shell());
    await waitFor(() => expect(store.enterChatsWorkspace).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'New workspace' })).toBeNull();
  });

  it('waits for first-run setup, which shows only while there is no workspace', async () => {
    setUp(null);
    render(shell());
    await screen.findByText('Conversation home');
    expect(store.enterChatsWorkspace).not.toHaveBeenCalled();
  });

  it('does not bring back a workspace from the Trash', async () => {
    store.projects = [{ id: 'chats-default', name: 'Chats', chatIds: [], edges: [], trees: [], folders: [], artifacts: [], activeTreeId: null, createdAt: 1, deletedAt: 2 }];
    render(shell());
    await screen.findByText('Conversation home');
    expect(store.enterChatsWorkspace).not.toHaveBeenCalled();
  });
});
