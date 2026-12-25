/**
 * Hydration gate: while the store is loading from the backend (hydrated===false),
 * TerminalShell paints navigation but not empty-workspace content or commands.
 * This is the view-layer half of the hydration barrier —
 * it prevents the cold-start flash where the backend isn't listening yet and
 * `projects` is momentarily empty.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import TerminalShell from './TerminalShell';
import { PrefsProvider } from '../../state/prefs';

const renderShell = () => render(
  <PrefsProvider>
    <TerminalShell />
  </PrefsProvider>,
);

const gate = vi.hoisted(() => ({ hydrated: false, hydrationError: null as string | null, retryHydration: vi.fn() }));
const mutations = vi.hoisted(() => ({ createProject: vi.fn(), createBlankChild: vi.fn(), restoreLastDeletion: vi.fn(), closePane: vi.fn(), openLauncherPane: vi.fn() }));

vi.mock('./pages/settings/AppearancePane', () => ({ AppearancePane: () => <div>Appearance pane</div> }));
vi.mock('./pages/Home', () => ({ default: () => <div>Workspace content</div> }));
vi.mock('./companion/CompanionPanel', () => ({ CompanionPanelHost: () => null }));
vi.mock('./companion/CompanionTodayLine', () => ({
  CompanionTodayLine: ({ narrow }: { narrow: boolean }) => <div data-testid="today-line" data-narrow={narrow} />,
}));

const projectsValue = () => ({
  activeProject: null,
  activeProjectId: null,
  projects: [],
  order: [],
  edges: [],
  theme: 'light',
  availableModes: [],
  agentStatus: null,
  warmFailedError: null,
  focusedNodeId: null,
  selection: new Set<string>(),
  hydrated: gate.hydrated,
  hydrationError: gate.hydrationError,
  retryHydration: gate.retryHydration,
  treeSelection: new Set<string>(),
});
vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  return {
    ...actual,
    useChatProjects: () => projectsValue(),
    useChatPanes: () => ({ openPanes: [], focusedPane: null, focusNonce: 0, paneItems: {}, viewMode: 'single' as const }),
    useChatActions: () => ({
      createProject: mutations.createProject,
      enterChatsWorkspace: () => Promise.resolve('chats-default'),
      focusPane: () => {}, closePane: mutations.closePane, openPane: () => {},
      createBlankChild: mutations.createBlankChild, restoreLastDeletion: mutations.restoreLastDeletion,
      openLauncherPane: mutations.openLauncherPane,
      clearSelection: () => {}, clearTreeSelection: () => {}, selectAllTrees: () => {},
    }),
    useStructuralSelector: (s: (n: Record<string, unknown>) => unknown) => s({}),
    useChatNodesSnapshot: () => ({}),
    useNodesSelector: (s: (n: Record<string, unknown>) => unknown) => s({}),
    useChatNode: () => null,
    useChatNodeReader: () => () => undefined,
    chatLabel: () => '',
  };
});

describe('TerminalShell hydration gate', () => {
  beforeEach(() => {
    gate.hydrated = false;
    gate.hydrationError = null;
    vi.clearAllMocks();
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false }));
  });
  afterEach(() => vi.useRealTimers());

  it('mounts Today’s line first in the content column, above the page, only after hydration', () => {
    const view = renderShell();
    expect(screen.queryByTestId('today-line')).toBeNull();
    gate.hydrated = true;
    view.rerender(<PrefsProvider><TerminalShell /></PrefsProvider>);
    const row = screen.getByTestId('today-line');
    const column = document.querySelector('.terminal-content-col')!;
    expect(column.firstElementChild).toBe(row);
    expect(row.nextElementSibling).toBe(screen.getByText('Workspace content'));
    expect(row.getAttribute('data-narrow')).toBe('false');
  });

  it('offers Retry after eight seconds of loading', () => {
    vi.useFakeTimers();
    renderShell();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    act(() => { vi.advanceTimersByTime(8000); });
    expect(screen.getByText('Still loading…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(gate.retryHydration).toHaveBeenCalledOnce();
  });

  it('shows a connection failure and its details until hydration recovers', () => {
    vi.useFakeTimers();
    gate.hydrationError = 'Failed to fetch';
    const view = renderShell();
    // A failed first read can be a backend still starting: loading stays until it is slow.
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => { vi.advanceTimersByTime(8000); });
    expect(screen.getByRole('alert').textContent).toBe('Can’t reach Michi');
    fireEvent.click(screen.getByText('Details'));
    expect(screen.getByText('Failed to fetch')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(gate.retryHydration).toHaveBeenCalledOnce();
    expect(screen.queryByText(/new workspace/i)).toBeNull();
    gate.hydrated = true;
    gate.hydrationError = null;
    view.rerender(<PrefsProvider><TerminalShell /></PrefsProvider>);
    expect(screen.queryByText('Can’t reach Michi')).toBeNull();
    expect(screen.queryByText('Loading workspaces…')).toBeNull();
    expect(screen.getByText('Workspace content')).toBeTruthy();
  });

  it('paints shell navigation while keeping unknown workspaces behind the barrier', () => {
    gate.hydrated = false;
    renderShell();
    expect(screen.getByText(/loading workspaces/i)).toBeTruthy();
    expect(document.querySelector('.terminal-topbar')).not.toBeNull();
    const skeleton = screen.getByRole('status', { name: 'Loading workspaces…' });
    expect(skeleton.classList.contains('ui-skeleton--side')).toBe(true);
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
    // The topbar's Search waits for workspaces.
    expect(screen.getByRole('button', { name: 'Search' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByText(/new workspace/i)).toBeNull();
    expect(screen.queryByText('No project chats')).toBeNull();
    // Neither view of a list it does not have yet, nor its way to Workspaces.
    expect(screen.queryByRole('tablist', { name: 'Sidebar view' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^All \d+ workspaces$/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(screen.getByText('Loading workspaces…').getAttribute('role')).toBe('status');
  });

  it('allows settings to open before workspace hydration', async () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText('Appearance pane')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByText('Loading workspaces…').getAttribute('role')).toBe('status');
    fireEvent.click(screen.getByRole('button', { name: 'Runtime & model' }));
    // A page that needs workspaces holds its rows' place with skeleton rows until they load.
    expect(await within(screen.getByRole('dialog', { name: 'Settings' })).findByRole('status', { name: 'Loading' })).toBeTruthy();
  });

  it('blocks workspace commands and dialogs while hydration is pending', () => {
    renderShell();
    for (const key of ['z', 'w', 't', 'n']) {
      fireEvent.keyDown(window, { key, ctrlKey: true });
    }
    fireEvent.keyDown(window, { key: 't', ctrlKey: true, altKey: true });
    fireEvent(window, new CustomEvent('michi:open-new-workspace'));
    fireEvent(window, new CustomEvent('michi:toggle-artifacts'));
    fireEvent(window, new CustomEvent('michi:open-background-work', { detail: { nodeId: 'n1' } }));
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const mutation of Object.values(mutations)) expect(mutation).not.toHaveBeenCalled();
  });
  // The hydrated-path render (full shell chrome, no splash) is exercised by
  // TerminalShell.shortcut.test.tsx, which mounts the shell with hydrated:true.
});
