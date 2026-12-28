/**
 * Thread views open outside the Topbar; their fullscreen pages retain the
 * thread title and back crumb.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import TerminalTopbar from './Topbar';
import { ChatProvider, useChatProjects } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import type { ChatNodeState, Project, Tree } from '../../state/chatTypes';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    checkVersion: vi.fn().mockResolvedValue({ updateAvailable: false }),
    triggerUpdate: vi.fn(),
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
    fetchAllWorkspacesMeta: vi.fn().mockResolvedValue([]),
    fetchTreeMessages: vi.fn().mockResolvedValue([]),
    fetchPersistenceCapabilities: vi.fn().mockRejectedValue('not available'),
    warmCwd: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../lib/electronBridge', () => ({
  getElectron: () => null,
}));

beforeEach(() => {
  if (typeof window !== 'undefined') {
    window.localStorage.clear();
    window.sessionStorage.clear();
  }
});

/** Open panes in the p1::t1 slot, so Dashboard shows them instead of Home. */
function openPanes(ids: string[]) {
  sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'p1::t1': ids }));
}

const NOW = 1_000_000;
const BEFORE = NOW - 10_000;

function makeChatNode(id: string): ChatNodeState {
  return {
    nodeId: id,
    chatId: null,
    projectId: 'p1',
    kind: 'chat',
    title: `title-${id}`,
    messages: [],
    followUps: [],
    status: 'idle',
  };
}

/** Seed localStorage so ChatProvider hydrates with pre-built nodes/trees. */
function seed(nodes: Record<string, ChatNodeState>, trees: Tree[] = [], activeTreeId: string | null = null) {
  const proj: Project = {
    id: 'p1',
    name: 'Test workspace',
    chatIds: Object.keys(nodes),
    trees,
    activeTreeId,
    edges: [],
    createdAt: BEFORE,
  };
  localStorage.setItem(
    'michi:v1:state',
    JSON.stringify({ version: 6, projects: [proj], nodes, activeProjectId: proj.id }),
  );
  localStorage.setItem('michi:migrated', '1');
}

function Wrap({ children }: { children: React.ReactNode }) {
  return (
    <PrefsProvider>
      <ChatProvider>{children}</ChatProvider>
    </PrefsProvider>
  );
}

function HydratedProbe() {
  const { activeProject } = useChatProjects();
  return activeProject?.activeTreeId ? <span data-testid={`hydrated-${activeProject.activeTreeId}`} /> : null;
}

const baseProps = {
  page: 'dashboard' as const,
  sidebarCollapsed: false,
  onToggleSidebar: vi.fn(),
  navigation: { canBack: false, canForward: false, onBack: () => {}, onForward: () => {} },
};

describe('Topbar thread views', () => {

  it('omits Map', async () => {
    seed(
      { n1: makeChatNode('n1') },
      [{ id: 't1', rootNodeId: 'n1', createdAt: BEFORE, lastActiveAt: BEFORE }],
      't1',
    );
    openPanes(['n1']);
    render(
      <Wrap>
        <HydratedProbe />
        <TerminalTopbar {...baseProps} onNav={vi.fn()} />
      </Wrap>,
    );
    await screen.findByTestId('hydrated-t1');
    expect(screen.queryByLabelText('Map')).toBeNull();
    expect(document.querySelector('.terminal-topbar-right .shell-badge-dot')).toBeNull();
    expect(screen.getByLabelText('Artifacts')).toBeTruthy();
  });

  it.each([
    ['the Home page', 'home' as const],
    ['a dashboard with no pane left', 'dashboard' as const],
  ])('leaves the conversation controls off %s', async (_label, page) => {
    seed(
      { n1: makeChatNode('n1') },
      [{ id: 't1', rootNodeId: 'n1', createdAt: BEFORE, lastActiveAt: BEFORE }],
      't1',
    );
    openPanes([]);
    render(
      <Wrap>
        <HydratedProbe />
        <TerminalTopbar {...baseProps} page={page} onNav={vi.fn()} />
      </Wrap>,
    );
    // Before hydration there is no thread, so the controls are absent anyway.
    await screen.findByTestId('hydrated-t1');
    for (const label of ['Map', 'Artifacts']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('renders the ‹ back crumb with the active thread title on the Map page', async () => {
    seed(
      { n1: makeChatNode('n1') },
      [{ id: 't1', rootNodeId: 'n1', createdAt: BEFORE, lastActiveAt: BEFORE, name: 'My thread' }],
      't1',
    );
    const onNav = vi.fn();
    render(
      <Wrap>
        <TerminalTopbar {...baseProps} page="map" onNav={onNav} />
      </Wrap>,
    );
    await act(async () => {});
    expect(await screen.findByText('Map')).toBeTruthy();
    // The crumb labels the page with the thread, not the workspace.
    expect(screen.getByText('My thread')).toBeTruthy();
    fireEvent.click(screen.getByText('‹ back'));
    expect(onNav).toHaveBeenCalledWith('dashboard');
  });

  it('falls back to the root node title when the active thread is unnamed', async () => {
    seed(
      { n1: makeChatNode('n1') },
      [{ id: 't1', rootNodeId: 'n1', createdAt: BEFORE, lastActiveAt: BEFORE }],
      't1',
    );
    render(
      <Wrap>
        <TerminalTopbar {...baseProps} page="map" onNav={vi.fn()} />
      </Wrap>,
    );
    await act(async () => {});
    expect(await screen.findByText('title-n1')).toBeTruthy();
  });
});
