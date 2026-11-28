import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import WorkspaceTree from './WorkspaceTree';
import { ChatProvider, useChatActions, useChatPanes, useChatProjects } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import type { ChatNodeState, Project } from '../../state/chatTypes';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
    fetchAllWorkspacesMeta: vi.fn().mockResolvedValue([]),
    fetchTreeMessages: vi.fn().mockResolvedValue([]),
    fetchWorkspaces: vi.fn().mockResolvedValue([]),
    fetchWorkspace: vi.fn().mockResolvedValue(null),
    warmCwd: vi.fn().mockResolvedValue(undefined),
  };
});

beforeEach(() => {
  localStorage.clear();
  // Open, focused and zoomed panes live in sessionStorage (paneState).
  sessionStorage.clear();
});

const chat = (nodeId: string, title: string): ChatNodeState => ({
  nodeId, chatId: null, projectId: 'p1', kind: 'chat',
  title, messages: [], followUps: [], status: 'idle',
});

// Thread A (rootA → childA → grand) is shown; thread B (rootB → childB) is not.
function seed() {
  const now = Date.now();
  const nodes = {
    rootA: chat('rootA', 'Thread A'),
    childA: chat('childA', 'Branch A'),
    grand: chat('grand', 'Grandchild'),
    rootB: chat('rootB', 'Thread B'),
    childB: chat('childB', 'Branch B'),
  };
  const projects: Project[] = [{
    id: 'p1', name: 'Workspace', cwd: '~/x',
    chatIds: Object.keys(nodes),
    edges: [
      { source: 'rootA', target: 'childA', kind: 'branch' },
      { source: 'childA', target: 'grand', kind: 'branch' },
      { source: 'rootB', target: 'childB', kind: 'branch' },
    ],
    trees: [
      { id: 'tA', rootNodeId: 'rootA', createdAt: 0, lastActiveAt: now - 100 },
      { id: 'tB', rootNodeId: 'rootB', createdAt: 0, lastActiveAt: now - 200 },
    ],
    activeTreeId: 'tA', createdAt: 0,
  }];
  localStorage.setItem('michi:v1:state', JSON.stringify({ version: 2, projects, nodes, activeProjectId: 'p1' }));
  localStorage.setItem('michi:migrated', '1');
}

type Probe = ReturnType<typeof useChatPanes> & ReturnType<typeof useChatActions> & ReturnType<typeof useChatProjects>;

function renderTree() {
  seed();
  const probe: { current: Probe | null } = { current: null };
  function StoreProbe() {
    probe.current = { ...useChatPanes(), ...useChatActions(), ...useChatProjects() };
    return null;
  }
  render(
    <PrefsProvider>
      <ChatProvider>
        <StoreProbe />
        <WorkspaceTree />
      </ChatProvider>
    </PrefsProvider>,
  );
  return probe;
}

/** What a browser sends for a double-click: two clicks, then dblclick. */
function doubleClick(el: HTMLElement) {
  fireEvent.click(el, { detail: 1 });
  fireEvent.click(el, { detail: 2 });
  fireEvent.doubleClick(el, { detail: 2 });
}

const row = (nodeId: string) => document.querySelector<HTMLElement>(`[data-sidebar-row="${nodeId}"]`)!;

describe('double-clicking a sidebar row', () => {
  it('zooms the branch it opens and leaves the branch unfolded', async () => {
    const probe = renderTree();
    await screen.findByText('Branch A');
    act(() => probe.current!.openPane('rootA'));

    doubleClick(row('childA'));

    await waitFor(() => expect(probe.current!.zoomedPane).toBe('childA'));
    expect(probe.current!.openPanes).toEqual(['rootA', 'childA']);
    expect(screen.getByText('Grandchild')).toBeTruthy();
  });

  it('zooms a thread root that shares the strip', async () => {
    const probe = renderTree();
    await screen.findByText('Branch A');
    act(() => probe.current!.openPane('childA'));

    doubleClick(row('rootA'));

    await waitFor(() => expect(probe.current!.zoomedPane).toBe('rootA'));
  });

  it('opens another thread unfolded, with nothing to zoom while its pane is alone', async () => {
    const probe = renderTree();
    await screen.findByText('Thread B');

    doubleClick(row('rootB'));

    await waitFor(() => expect(probe.current!.activeProject?.activeTreeId).toBe('tB'));
    expect(probe.current!.openPanes).toEqual(['rootB']);
    expect(probe.current!.zoomedPane).toBeNull();
    expect(screen.getByText('Branch B')).toBeTruthy();
  });

  it('leaves the zoom alone when the double-click lands on the caret', async () => {
    const probe = renderTree();
    await screen.findByText('Branch A');
    act(() => probe.current!.openPane('rootA'));
    act(() => probe.current!.openPane('childA'));

    const caret = row('childA').querySelector<HTMLElement>('[data-card-caret]')!;
    fireEvent.doubleClick(caret, { detail: 2 });

    expect(probe.current!.zoomedPane).toBeNull();
  });
});
