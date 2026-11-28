/**
 * Regression test for: clicking a branch inside an inactive thread (same
 * workspace) must activate that thread *and* leave focus on the clicked
 * branch — not on the destination tree's root.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import { ChatProvider, useChatNodesSnapshot, useChatStore } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import type { ChatNodeState, Project } from '../../state/chatTypes';
import { hasUnseenCompletion } from '../../state/completionFacts';
import { useSidebarTreeController } from './sidebar/useSidebarTreeController';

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
});

function setupSeeded(seed: { projects: Project[]; nodes: Record<string, ChatNodeState> }) {
  localStorage.setItem(
    'michi:v1:state',
    JSON.stringify({ version: 2, projects: seed.projects, nodes: seed.nodes, activeProjectId: 'p1' }),
  );
  localStorage.setItem('michi:migrated', '1');
  const ref: { current: SidebarProbeValue | null } = { current: null };
  render(
    <PrefsProvider>
      <ChatProvider>
        <SidebarProbe outRef={ref} />
      </ChatProvider>
    </PrefsProvider>,
  );
  return ref;
}

function crossWorkspaceFixture() {
  const nodes: Record<string, ChatNodeState> = {
    rootA: { nodeId: 'rootA', chatId: null, projectId: 'p1', kind: 'chat',
      title: 'Thread A', messages: [], followUps: [], status: 'idle' },
    rootB: { nodeId: 'rootB', chatId: null, projectId: 'p2', kind: 'chat',
      title: 'Thread B', messages: [], followUps: [], status: 'idle' },
    branchB: { nodeId: 'branchB', chatId: null, projectId: 'p2', kind: 'chat',
      title: 'Branch under B', messages: [], followUps: [], status: 'idle' },
  };
  const projects: Project[] = [
    {
      id: 'p1', name: 'Workspace one', cwd: '~/x',
      chatIds: ['rootA'], edges: [],
      trees: [{ id: 'tA', rootNodeId: 'rootA', createdAt: 0, lastActiveAt: 100 }],
      activeTreeId: 'tA', createdAt: 0,
    },
    {
      id: 'p2', name: 'Workspace two', cwd: '~/y',
      chatIds: ['rootB', 'branchB'],
      edges: [{ source: 'rootB', target: 'branchB', kind: 'branch' }],
      trees: [{ id: 'tB', rootNodeId: 'rootB', createdAt: 0, lastActiveAt: 50 }],
      activeTreeId: 'tB', createdAt: 0,
    },
  ];
  return { nodes, projects };
}

describe('cross-thread branch click', () => {
  it('cross workspace: clicks branchB in p2 → p2/tB activated, focus on branchB, pane = [branchB]', async () => {
    const ref = setupSeeded(crossWorkspaceFixture());
    await waitFor(() => expect(ref.current?.store.activeProject?.id).toBe('p1'));

    act(() => {
      ref.current!.sidebar.selectBranch('branchB', { metaKey: false, ctrlKey: false, shiftKey: false } as never);
    });

    await waitFor(() => {
      expect(ref.current?.store.activeProject?.id).toBe('p2');
    });
    expect(ref.current?.store.activeProject?.activeTreeId).toBe('tB');
    expect(ref.current?.store.focusedNodeId).toBe('branchB');
    expect(ref.current?.store.openPanes).toEqual(['branchB']);
    expect(ref.current?.store.focusedPane).toBe('branchB');
  });
});

function SidebarProbe({ outRef }: { outRef: { current: SidebarProbeValue | null } }) {
  outRef.current = {
    store: useChatStore(),
    nodes: useChatNodesSnapshot(),
    sidebar: useSidebarTreeController({ branchIdsForProject: () => [] }),
  };
  return null;
}
interface SidebarProbeValue {
  store: ReturnType<typeof useChatStore>;
  nodes: Record<string, ChatNodeState>;
  sidebar: ReturnType<typeof useSidebarTreeController>;
}

describe('sidebar thread row of another workspace', () => {
  it("marks that workspace's shown thread read, as it does any other thread it opens", async () => {
    const seed = crossWorkspaceFixture();
    seed.nodes.branchB = { ...seed.nodes.branchB, lastAssistantAt: 2_000, viewedAt: 1_000 };
    localStorage.setItem(
      'michi:v1:state',
      JSON.stringify({ version: 2, projects: seed.projects, nodes: seed.nodes, activeProjectId: 'p1' }),
    );
    localStorage.setItem('michi:migrated', '1');
    const ref: { current: SidebarProbeValue | null } = { current: null };
    render(
      <PrefsProvider>
        <ChatProvider>
          <SidebarProbe outRef={ref} />
        </ChatProvider>
      </PrefsProvider>,
    );
    await waitFor(() => expect(ref.current?.store.activeProject?.id).toBe('p1'));
    await waitFor(() => expect(ref.current?.nodes.branchB).toBeDefined());
    expect(hasUnseenCompletion(ref.current!.nodes.branchB)).toBe(true);

    const p2 = ref.current!.store.projects.find((p) => p.id === 'p2')!;
    act(() => {
      ref.current!.sidebar.clickThreadRow(p2.trees[0], p2, undefined, { hasBranches: true, expanded: false, isActive: false, shownTreeIds: [p2.trees[0].id] });
    });

    await waitFor(() => expect(ref.current?.store.activeProject?.id).toBe('p2'));
    expect(ref.current!.store.activeProject?.activeTreeId).toBe('tB');
    expect(ref.current!.store.focusedPane).toBe('rootB');
    expect(ref.current!.store.focusedNodeId).toBe('rootB');
    expect(hasUnseenCompletion(ref.current!.nodes.branchB)).toBe(false);
  });
});
