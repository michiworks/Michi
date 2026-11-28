import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TerminalShell from './TerminalShell';

const shell = vi.hoisted(() => ({ activeProjectId: 'local-ws' }));
vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../state/chatStore')>('../../state/chatStore');
  const project = () => ({ id: shell.activeProjectId, name: shell.activeProjectId, artifacts: [], trees: [], chatIds: [], edges: [], activeTreeId: null, createdAt: 0 });
  return { ...actual, useChatProjects: () => ({ activeProject: project(), activeProjectId: shell.activeProjectId, projects: [project()], order: [], edges: [], theme: 'light', availableModes: [], agentStatus: { customAgentsEnabled: true }, warmFailedError: null, focusedNodeId: null, selection: new Set(), hydrated: true, treeSelection: new Set(), searchHighlightTerm: null }), useChatPanes: () => ({ openPanes: [], focusedPane: null, focusNonce: 0, paneItems: {}, viewMode: 'single' as const }), useChatActions: () => ({ createProject: async () => 'p', enterChatsWorkspace: async () => 'p', focusPane: () => {}, closePane: () => {}, openPane: () => {}, createBlankChild: async () => {}, restoreLastDeletion: () => null, clearSelection: () => {}, clearTreeSelection: () => {}, selectAllTrees: () => {} }), useStructuralSelector: (selector: (nodes: Record<string, never>) => unknown) => selector({}), useChatNodesSnapshot: () => ({}), useNodesSelector: () => 0, chatLabel: () => '' };
});
vi.mock('../../state/prefs', async () => { const actual = await vi.importActual<typeof import('../../state/prefs')>('../../state/prefs'); return { ...actual, usePrefs: () => ({ prefs: actual.DEFAULT_PREFS, setPref: vi.fn() }) }; });
vi.mock('../../state/featureFlags', () => ({ PROFILE_PAGE_ENABLED: true }));
vi.mock('./useTerminalColors', () => ({ useTerminalColors: () => ({}) }));
vi.mock('./Topbar', () => ({ default: ({ onToggleSidebar }: { onToggleSidebar: () => void }) => <button onClick={onToggleSidebar}>toggle sidebar</button> }));
vi.mock('./Sidebar', () => ({ default: ({ onNav, narrowMode, narrowOverlayOpen }: { onNav: (page: string) => void; narrowMode: boolean; narrowOverlayOpen: boolean }) => narrowMode && !narrowOverlayOpen ? null : <nav aria-label="test sidebar"><button onClick={() => onNav('profile')}>Profile</button></nav> }));
vi.mock('./WarmFailedBanner', () => ({ default: () => null }));
vi.mock('./ShellNotices', () => ({ default: () => null }));
vi.mock('./pages/Home', () => ({ default: () => <div>Home page</div> }));
vi.mock('./pages/Dashboard', () => ({ default: () => <div>Dashboard page</div> }));
vi.mock('./pages/Profile', () => ({ default: ({ onNav }: { onNav: (page: string) => void }) => <div>Profile page<button onClick={() => onNav('home')}>Profile home</button></div> }));
vi.mock('../NewWorkspaceDialog', () => ({ default: () => null }));

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
});

describe('TerminalShell narrow sidebar', () => {
  it('closes the narrow sidebar overlay after sidebar navigation', async () => {
    render(<TerminalShell />);
    fireEvent.click(screen.getByRole('button', { name: 'toggle sidebar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    expect(await screen.findByText('Profile page')).not.toBeNull();
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'test sidebar' })).toBeNull());
  });

  it('clears a narrow sidebar overlay while Profile is fullscreen', async () => {
    render(<TerminalShell />);
    fireEvent.click(screen.getByRole('button', { name: 'toggle sidebar' }));
    expect(screen.getByRole('navigation', { name: 'test sidebar' })).not.toBeNull();

    fireEvent.keyDown(window, { key: 'p', metaKey: true });
    expect(await screen.findByText('Profile page')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Profile home' }));

    expect(await screen.findByText('Home page')).not.toBeNull();
    expect(screen.queryByRole('navigation', { name: 'test sidebar' })).toBeNull();
  });
});
