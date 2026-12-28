import type React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor, within } from '@testing-library/react';
import WorkspaceTree from './WorkspaceTree';
import { sidebarRowGeom } from './sidebarRowStyle';
import { ChatProvider, useChatActions, useChatProjects } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import type { ChatNodeState, Project } from '../../state/chatTypes';
import * as api from '../../services/api';
import { receiveServerAttentionFrame, resetServerAttentionStore } from '../../services/serverAttentionStore';
import { PhoneDrawerCloseContext } from './sidebar/phoneDrawer';

// Stub the API surface so workspacePersistence falls back to localStorage seed
// instead of populating from a real backend (which the dev machine would hit).
// Partial mock: keep every export, override just the network-touching ones.
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
    fetchAllWorkspacesMeta: vi.fn().mockResolvedValue([]),
    fetchTreeMessages: vi.fn().mockResolvedValue([]),
    warmCwd: vi.fn().mockResolvedValue(undefined),
  };
});

// jsdom has no CSS.escape; opening another workspace's thread scrolls its row into view with it.
if (typeof CSS === 'undefined') (globalThis as { CSS?: unknown }).CSS = {};
if (!CSS.escape) CSS.escape = (value: string) => value;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView;
  cleanup();
  localStorage.clear();
});

function fixture() {
  const nodes: Record<string, ChatNodeState> = {
    rootA: {
      nodeId: 'rootA', chatId: null, projectId: 'p1', kind: 'chat',
      title: 'Active thread', messages: [], followUps: [], status: 'idle',
    },
    childA: {
      nodeId: 'childA', chatId: null, projectId: 'p1', kind: 'chat',
      title: 'Child of A', messages: [], followUps: [], status: 'idle',
    },
    rootB: {
      nodeId: 'rootB', chatId: null, projectId: 'p1', kind: 'chat',
      title: 'Other thread', messages: [], followUps: [], status: 'idle',
    },
    rootP2: {
      nodeId: 'rootP2', chatId: null, projectId: 'p2', kind: 'chat',
      title: 'P2 thread', messages: [], followUps: [], status: 'idle',
    },
  };
  // Both used recently (A, then B, then P2), so neither folds into Earlier.
  const now = Date.now();
  const projects: Project[] = [
    {
      id: 'p1', name: 'Active workspace', cwd: '~/x',
      chatIds: ['rootA', 'childA', 'rootB'],
      edges: [{ source: 'rootA', target: 'childA', kind: 'branch' }],
      trees: [
        { id: 'tA', rootNodeId: 'rootA', createdAt: 0, lastActiveAt: now - 100 },
        { id: 'tB', rootNodeId: 'rootB', createdAt: 0, lastActiveAt: now - 150 },
      ],
      activeTreeId: 'tA', createdAt: 0,
    },
    {
      id: 'p2', name: 'Other workspace', cwd: '~/y',
      chatIds: ['rootP2'], edges: [],
      trees: [{ id: 'tP2', rootNodeId: 'rootP2', createdAt: 0, lastActiveAt: now - 200 }],
      activeTreeId: 'tP2', createdAt: 0,
    },
  ];
  return { nodes, projects };
}

const DAY = 24 * 60 * 60 * 1000;

function renderTreeWith(
  seed: { nodes: Record<string, ChatNodeState>; projects: Project[] },
  props: React.ComponentProps<typeof WorkspaceTree> = {},
) {
  // ChatProvider hydrates via fetchAllWorkspacesMeta (mocked empty above); when
  // that returns nothing, persistence falls back to localStorage. Pre-seed
  // v2 state and mark the localStorage→SQLite migration as already done so
  // the fallback skips the migration path entirely.
  localStorage.setItem(
    'michi:v1:state',
    JSON.stringify({
      version: 2,
      projects: seed.projects,
      nodes: seed.nodes,
      activeProjectId: 'p1',
    }),
  );
  localStorage.setItem('michi:migrated', '1');
  return render(
    <PrefsProvider>
      <ChatProvider>
        <WorkspaceTree {...props} />
      </ChatProvider>
    </PrefsProvider>,
  );
}

function renderTree() {
  renderTreeWith(fixture());
}


/** Where a row's title starts, from the sidebar edge: the row box starts
 *  the geometry's inset in, less what it bleeds on the left, and its left
 *  padding carries the rest. */
const titleX = (el: HTMLElement) => {
  const geom = sidebarRowGeom();
  return geom.inset - geom.bleedLeft + parseFloat(el.style.paddingLeft);
};

describe('WorkspaceTree', () => {
  it('closes a branch menu on a second press of its ⋯', async () => {
    renderTree();
    const kebab = await screen.findByRole('button', { name: 'Actions for Child of A' });
    fireEvent.click(kebab);
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.mouseDown(kebab);
    fireEvent.click(kebab);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('hangs branches off their thread by indent alone, one step per level', async () => {
    // rootA → [childA → [grand], second]: two sibling branches, the first with
    // a branch of its own.
    const { nodes, projects } = fixture();
    const extra = (nodeId: string, title: string): ChatNodeState => ({
      nodeId, chatId: null, projectId: 'p1', kind: 'chat',
      title, messages: [], followUps: [], status: 'idle',
    });
    nodes.second = extra('second', 'Second child');
    nodes.grand = extra('grand', 'Grandchild');
    projects[0].chatIds.push('second', 'grand');
    projects[0].edges.push(
      { source: 'rootA', target: 'second', kind: 'branch' },
      { source: 'childA', target: 'grand', kind: 'branch' },
    );
    renderTreeWith({ nodes, projects });
    await screen.findByText('Second child');
    fireEvent.click(screen.getByText('Child of A'));
    await screen.findByText('Grandchild');

    const row = (nodeId: string) =>
      document.querySelector<HTMLElement>(`[data-sidebar-row="${nodeId}"]`)!;
    // Every label on the one spine (owner 2026-12-23): the workspace's name and its thread at 12, a branch 14 further per level.
    expect(titleX(document.querySelector<HTMLElement>('[data-testid="workspace-row-p1"] .ws-head')!)).toBe(12);
    expect(titleX(row('rootA'))).toBe(12);
    expect(titleX(row('childA'))).toBe(26);
    expect(titleX(row('second'))).toBe(26);
    expect(titleX(row('grand'))).toBe(40);
    // Nothing stands before the name: no folder glyph, and an open workspace's › shows on hover only.
    const head = document.querySelector<HTMLElement>('[data-testid="workspace-row-p1"] .ws-head')!;
    expect(head.querySelector('[data-testid="workspace-folder-icon"]')).toBeNull();
    expect(head.style.color).toBe('var(--term-muted)');
    expect(head.style.fontSize).toBe('var(--fs-lg)');
    expect(head.querySelector<HTMLElement>('.ws-hover-chevron')!.style.opacity).toBe('');
    // A folded workspace has no closed folder to say so: its › stays.
    const folded = document.querySelector<HTMLElement>('.ws-head[aria-expanded="false"]')!;
    expect(folded.querySelector<HTMLElement>('.ws-hover-chevron')!.style.opacity).toBe('1');
    // No connector lines: nothing bordered sits in front of a branch title.
    for (const id of ['childA', 'second', 'grand']) {
      const lines = [...row(id).querySelectorAll<HTMLElement>('[aria-hidden]')].filter(
        (el) => el.style.borderLeft !== '' || el.style.borderBottom !== '' || el.style.borderTop !== '',
      );
      expect(lines).toHaveLength(0);
    }
  });

  it('clicking or pressing Enter on a workspace header only folds it: the active workspace stays', async () => {
    function ActiveProbe() {
      const { activeProjectId } = useChatProjects();
      return <span data-testid="active">{activeProjectId}</span>;
    }
    const seed = fixture();
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 2, ...seed, activeProjectId: 'p1' }));
    localStorage.setItem('michi:migrated', '1');
    render(
      <PrefsProvider>
        <ChatProvider>
          <WorkspaceTree />
          <ActiveProbe />
        </ChatProvider>
      </PrefsProvider>,
    );
    const other = await screen.findByRole('button', { name: 'Other workspace' });
    fireEvent.click(other);
    expect(await screen.findByText('P2 thread')).toBeTruthy();
    expect(screen.getByTestId('active').textContent).toBe('p1');
    // The active workspace folds and unfolds the same way, and p2 keeps its state.
    fireEvent.click(screen.getByRole('button', { name: 'Active workspace' }));
    expect(screen.queryByText('Active thread')).toBeNull();
    expect(screen.getByText('P2 thread')).toBeTruthy();
    fireEvent.keyDown(other, { key: 'Enter' });
    expect(screen.queryByText('P2 thread')).toBeNull();
    fireEvent.keyDown(other, { key: ' ' });
    expect(screen.getByText('P2 thread')).toBeTruthy();
    expect(screen.getByTestId('active').textContent).toBe('p1');
    // Opening one of its threads is what switches.
    fireEvent.click(screen.getByText('P2 thread'));
    await waitFor(() => expect(screen.getByTestId('active').textContent).toBe('p2'));
  });

  it('switching threads from a thread row keeps every thread expanded as it was', async () => {
    const { nodes, projects } = fixture();
    const extra = (nodeId: string, projectId: string, title: string): ChatNodeState => ({
      nodeId, chatId: null, projectId, kind: 'chat',
      title, messages: [], followUps: [], status: 'idle',
    });
    nodes.childB = extra('childB', 'p1', 'Child of B');
    nodes.childP2 = extra('childP2', 'p2', 'Child of P2');
    projects[0].chatIds.push('childB');
    projects[0].edges.push({ source: 'rootB', target: 'childB', kind: 'branch' });
    projects[1].chatIds.push('childP2');
    projects[1].edges.push({ source: 'rootP2', target: 'childP2', kind: 'branch' });
    renderTreeWith({ nodes, projects });
    await screen.findByText('Child of A');

    // Same workspace: thread B opens, thread A stays open.
    fireEvent.click(screen.getByText('Other thread'));
    expect(await screen.findByText('Child of B')).toBeTruthy();
    expect(screen.getByText('Child of A')).toBeTruthy();

    // Unfold the other workspace; p1 stays active, and p2's active thread
    // shows expanded by default.
    fireEvent.click(screen.getByRole('button', { name: 'Other workspace' }));
    expect(await screen.findByText('Child of P2')).toBeTruthy();

    // Cross workspace: switching to that thread must not collapse it.
    fireEvent.click(screen.getByText('P2 thread'));
    await act(async () => {});
    expect(screen.getByText('Child of P2')).toBeTruthy();
    expect(screen.getByText('Child of A')).toBeTruthy();
    expect(screen.getByText('Child of B')).toBeTruthy();
  });

  it('shows only the five most recent live threads until expanded', async () => {
    const nodes: Record<string, ChatNodeState> = {};
    const trees = Array.from({ length: 7 }, (_, index) => {
      const n = index + 1;
      const rootNodeId = `root${n}`;
      nodes[rootNodeId] = {
        nodeId: rootNodeId,
        chatId: null,
        projectId: 'p1',
        kind: 'chat',
        title: `Thread ${n}`,
        messages: [],
        followUps: [],
        status: 'idle',
      };
      return {
        id: `t${n}`,
        rootNodeId,
        createdAt: n,
        lastActiveAt: 1000 - n,
      };
    });
    const projects: Project[] = [
      {
        id: 'p1',
        name: 'Active workspace',
        cwd: '~/x',
        chatIds: Object.keys(nodes),
        edges: [],
        trees,
        activeTreeId: 't1',
        createdAt: 0,
      },
    ];

    renderTreeWith({ nodes, projects });

    expect(await screen.findByText('Thread 1')).toBeTruthy();
    expect(screen.getByText('Thread 5')).toBeTruthy();
    expect(screen.queryByText('Thread 6')).toBeNull();
    // It names what the click brings in.
    fireEvent.click(screen.getByText('Show 2 more'));
    expect(await screen.findByText('Thread 6')).toBeTruthy();
  });

  it.each([false, true])('keeps a thread that runs, waits, failed or answered you out of "Show more" (phone drawer: %s)', async (phoneDrawer) => {
    const now = Date.now();
    const unread = { completion_seq: 1, seen_completion_seq: 0 };
    const columns: Record<string, Record<string, unknown>> = {
      'cap-6': { status: 'streaming' },
      'cap-7': { status: 'error', last_turn_id: 'turn-7', last_turn_status: 'error', last_turn_error: 'Agent exited', last_turn_completed_at: now },
      'cap-8': unread,
      'cap-9': { ...unread, origin: 'michi' },
      'cap-10': { ...unread, origin: 'scheduled', origin_job_id: 'job' },
      'cap-11': { ...unread, origin: 'michi', claimed_at: now },
      branch: { status: 'streaming' },
    };
    const ids = Array.from({ length: 20 }, (_, i) => `cap-${i}`);
    vi.mocked(api.fetchAllWorkspacesMeta).mockResolvedValueOnce([{
      workspace: { id: 'p1', name: 'Capped workspace', created_at: 1, updated_at: 1, settings: null, active_tree_id: 't-cap-1', deleted_at: null, archived_at: null, pinned_at: null },
      trees: ids.map((id, i) => ({ id: `t-${id}`, workspace_id: 'p1', root_node_id: id, name: null, last_active_at: now - i, created_at: 1, archived_at: null, pinned_at: null })),
      nodes: [...ids, 'branch'].map((id, i) => ({
        id, workspace_id: 'p1', tree_id: id === 'branch' ? 't-cap-19' : `t-${id}`, parent_node_id: id === 'branch' ? 'cap-19' : null,
        kind: 'chat', status: 'idle', title: id, minimized: 0, spawned_by_agent: 0, created_at: i + 1, message_count: 0, ...columns[id],
      })),
      edges: [{ id: 'branch-cap-19-branch', workspace_id: 'p1', source_node_id: 'cap-19', target_node_id: 'branch', kind: 'branch' }],
      messages: [],
      contexts: [],
    }] as never);
    renderTreeWith({ nodes: {}, projects: [] }, { phoneDrawer });
    try {
      await screen.findByText('cap-0');
      act(() => receiveServerAttentionFrame('local', 'attention_snapshot', JSON.stringify({ protocol: 'v1', notifications: [{
        id: 'attn-1', key: 'node:cap-12', kind: 'needs_input', reason: 'question', title: 'Agent needs your input', body: 'Trip',
        target: { type: 'node', nodeId: 'cap-12', workspaceId: 'p1' }, createdAt: now, claimedByWindowId: 'another-window', claimedAt: now,
      }] })));
      const rows = () => [...document.querySelectorAll('[data-sidebar-row]')].map((row) => row.getAttribute('data-sidebar-row'));
      const first = ['cap-0', 'cap-1', 'cap-2', 'cap-3', 'cap-4'];
      await waitFor(() => expect(rows()).toEqual([...first, 'cap-6', 'cap-7', 'cap-8', 'cap-11', 'cap-12', 'cap-19']));
      // 9 threads are left; the click brings them all.
      fireEvent.click(screen.getByRole('button', { name: 'Show 9 more' }));
      expect(rows()).toHaveLength(20);
      expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull();
    } finally {
      resetServerAttentionStore();
    }
  });

  it('lists no Bot conversation, and a Bot thread takes no place among the five shown', async () => {
    // As the backend lists them: Bot rows carry bot_id (a Bot's main chat, a task session and its branch), newer than every thread.
    const now = Date.now();
    const root = (id: string, title: string, lastActiveAt: number, cols: Record<string, unknown> = {}) => ({ id, title, lastActiveAt, cols });
    const roots = [
      ...Array.from({ length: 5 }, (_, i) => root(`root${i + 1}`, `Thread ${i + 1}`, now - 1_000 - i)),
      root('botMain', 'Builder main chat', now, { bot_id: 'bot-builder' }),
      root('botTask', 'Fix phone keyboard', now - 1, { bot_id: 'bot-builder' }),
    ];
    const nodeRow = (id: string, title: string, treeId: string, cols: Record<string, unknown>, parent: string | null = null) => ({
      id, workspace_id: 'p1', tree_id: treeId, parent_node_id: parent, kind: 'chat', status: 'idle', title,
      minimized: 0, spawned_by_agent: 0, created_at: 1, message_count: 0, ...cols,
    });
    vi.mocked(api.fetchAllWorkspacesMeta).mockResolvedValue([{
      workspace: { id: 'p1', name: 'Active workspace', created_at: 1, updated_at: 1, settings: null, active_tree_id: 't-root1', deleted_at: null, archived_at: null, pinned_at: null },
      trees: roots.map((r) => ({ id: `t-${r.id}`, workspace_id: 'p1', root_node_id: r.id, name: null, last_active_at: r.lastActiveAt, created_at: 1, archived_at: null, pinned_at: null })),
      nodes: [
        ...roots.map((r) => nodeRow(r.id, r.title, `t-${r.id}`, r.cols)),
        nodeRow('botBranch', 'Keyboard branch', 't-botTask', { bot_id: 'bot-builder' }, 'botTask'),
      ],
      edges: [{ id: 'branch-botTask-botBranch', workspace_id: 'p1', source_node_id: 'botTask', target_node_id: 'botBranch', kind: 'branch' }],
      messages: [],
      contexts: [],
    }] as never);
    try {
      render(<PrefsProvider><ChatProvider><WorkspaceTree /></ChatProvider></PrefsProvider>);
      expect(await screen.findByText('Thread 1')).toBeTruthy();
      expect(screen.getByText('Thread 5')).toBeTruthy();
      expect(screen.queryByText(/^Show \d+ more$/)).toBeNull();
      for (const title of ['Builder main chat', 'Fix phone keyboard', 'Keyboard branch']) expect(screen.queryByText(title)).toBeNull();
    } finally {
      vi.mocked(api.fetchAllWorkspacesMeta).mockResolvedValue([]);
    }
  });

  it('shows the one thread over the limit instead of a row that says "Show 1 more"', async () => {
    const nodes: Record<string, ChatNodeState> = {};
    const trees = Array.from({ length: 6 }, (_, index) => {
      const n = index + 1;
      const rootNodeId = `root${n}`;
      nodes[rootNodeId] = {
        nodeId: rootNodeId,
        chatId: null,
        projectId: 'p1',
        kind: 'chat',
        title: `Thread ${n}`,
        messages: [],
        followUps: [],
        status: 'idle',
      };
      return {
        id: `t${n}`,
        rootNodeId,
        createdAt: n,
        lastActiveAt: 1000 - n,
      };
    });
    const projects: Project[] = [
      {
        id: 'p1',
        name: 'Active workspace',
        cwd: '~/x',
        chatIds: Object.keys(nodes),
        edges: [],
        trees,
        activeTreeId: 't1',
        createdAt: 0,
      },
    ];

    renderTreeWith({ nodes, projects });

    expect(await screen.findByText('Thread 1')).toBeTruthy();
    expect(screen.getByText('Thread 6')).toBeTruthy();
    expect(screen.queryByText('Show 1 more')).toBeNull();
  });

  it('counts Merged threads separately from regular threads', async () => {
    const nodes: Record<string, ChatNodeState> = {};
    const regularTrees = Array.from({ length: 7 }, (_, index) => {
      const n = index + 1;
      const rootNodeId = `regular${n}`;
      nodes[rootNodeId] = {
        nodeId: rootNodeId,
        chatId: null,
        projectId: 'p1',
        kind: 'chat',
        title: `Thread ${n}`,
        messages: [],
        followUps: [],
        status: 'idle',
      };
      return {
        id: `t${n}`,
        rootNodeId,
        createdAt: n,
        lastActiveAt: 2000 - n,
      };
    });
    const mergeTrees = Array.from({ length: 6 }, (_, index) => {
      const n = index + 1;
      const rootNodeId = `merge${n}`;
      nodes[rootNodeId] = {
        nodeId: rootNodeId,
        chatId: null,
        projectId: 'p1',
        kind: 'chat',
        title: `Merged ${n}`,
        mergeSources: [],
        messages: [],
        followUps: [],
        status: 'idle',
      };
      return {
        id: `m${n}`,
        rootNodeId,
        createdAt: n,
        lastActiveAt: 1000 - n,
        kind: 'merge' as const,
      };
    });
    const projects: Project[] = [
      {
        id: 'p1',
        name: 'Active workspace',
        cwd: '~/x',
        chatIds: Object.keys(nodes),
        edges: [],
        trees: [...regularTrees, ...mergeTrees],
        activeTreeId: 't1',
        createdAt: 0,
      },
    ];

    renderTreeWith({ nodes, projects });

    expect(await screen.findByText('Thread 5')).toBeTruthy();
    expect(screen.queryByText('Thread 6')).toBeNull();
    expect(screen.getByText('Merged 5')).toBeTruthy();
    expect(screen.queryByText('Merged 6')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show more merged threads' }));

    expect(await screen.findByText('Merged 6')).toBeTruthy();
    expect(screen.queryByText('Thread 6')).toBeNull();
  });

  it('starts the desktop list with the first workspace: no "Workspaces" label and no "All N ›"', async () => {
    renderTreeWith(fixture(), { onOpenWorkspaces: vi.fn() });
    const first = await screen.findByTestId('workspace-row-p1');
    expect(screen.queryByTestId('section-label-workspaces')).toBeNull();
    expect(screen.queryByRole('button', { name: /^All \d+ workspaces$/ })).toBeNull();
    expect(document.querySelector('.sidebar-section-label')).toBeNull();
    // Nothing above the first workspace in the list.
    expect(first.closest('.sb-section-items')?.previousElementSibling).toBeNull();
  });

  it('lists pinned workspaces first on the desktop with no label: the star after the name says it', async () => {
    const { nodes, projects } = fixture();
    projects[1] = { ...projects[1], pinnedAt: Date.now() };
    renderTreeWith({ nodes, projects }, { onOpenWorkspaces: vi.fn() });
    const pinned = await screen.findByTestId('workspace-row-p2');
    expect(document.querySelector('.sidebar-section-label')).toBeNull();
    expect(screen.queryByText('Pinned')).toBeNull();
    expect(within(pinned).getByLabelText('Pinned')).toBeTruthy();
    // Nothing above it, and the unpinned group follows it directly.
    const group = pinned.closest('.sb-section-items');
    expect(group?.previousElementSibling).toBeNull();
    expect(group?.nextElementSibling?.contains(screen.getByTestId('workspace-row-p1'))).toBe(true);
  });

  it('puts the way to Workspaces at the right end of the phone drawer\'s Workspaces header as "All N ›"', async () => {
    const onOpenWorkspaces = vi.fn();
    renderTreeWith(fixture(), { onOpenWorkspaces, phoneDrawer: true });
    const header = await screen.findByTestId('section-label-workspaces');
    expect(header.firstChild?.textContent).toBe('Workspaces');
    const all = within(header).getByRole('button', { name: 'All 2 workspaces' });
    expect(all.textContent).toBe('All 2 ›');
    expect(all.hasAttribute('aria-current')).toBe(false);
    fireEvent.click(all);
    expect(onOpenWorkspaces).toHaveBeenCalledTimes(1);
  });

  it('keeps the phone drawer\'s one Workspaces header, with "All N ›", above the pinned workspaces', async () => {
    const { nodes, projects } = fixture();
    projects[0] = { ...projects[0], pinnedAt: Date.now() };
    renderTreeWith({ nodes, projects }, { onOpenWorkspaces: vi.fn(), phoneDrawer: true });
    const header = await screen.findByTestId('section-label-workspaces');
    expect(within(header).getByRole('button', { name: 'All 2 workspaces' })).toBeTruthy();
    expect([...document.querySelectorAll('.sidebar-section-label')]).toEqual([header]);
    expect(header.nextElementSibling?.contains(screen.getByTestId('workspace-row-p1'))).toBe(true);
  });

  it('folds workspaces left alone for 30 days into a closed Earlier group, in their own order, and remembers it open', async () => {
    const { nodes, projects } = fixture();
    const old = Date.now() - 31 * DAY;
    const idle = (id: string, name: string): Project => {
      nodes[`root-${id}`] = { nodeId: `root-${id}`, chatId: null, projectId: id, kind: 'chat', title: `${name} thread`, messages: [], followUps: [], status: 'idle' };
      return {
        id, name, cwd: `~/${id}`, chatIds: [`root-${id}`], edges: [],
        trees: [{ id: `t-${id}`, rootNodeId: `root-${id}`, createdAt: old, lastActiveAt: old }],
        activeTreeId: `t-${id}`, createdAt: old,
      };
    };
    // p1 is old too, but it is the active workspace; p2 was used today.
    projects.push(idle('p3', 'Dusty one'), idle('p4', 'Dusty two'));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ workspaceOrder: ['p1', 'p4', 'p2', 'p3'] }));
    renderTreeWith({ nodes, projects });

    const toggle = await screen.findByRole('button', { name: 'Earlier, 2 workspaces' });
    // The word on the spine, its › after it.
    expect(toggle.textContent).toBe('Earlier· 2›');
    expect(titleX(toggle)).toBe(12);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Dusty one')).toBeNull();
    // Projects keeps the rest, active one included, in the manual order.
    const names = () => [...document.querySelectorAll('[data-testid^="workspace-row-"]')].map((row) => row.getAttribute('data-testid'));
    expect(names()).toEqual(['workspace-row-p1', 'workspace-row-p2']);
    // Earlier sits at the end of Projects.
    expect(screen.getByTestId('workspace-row-p1').closest('.sb-section-items')?.lastElementChild?.contains(toggle)).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(screen.getByRole('group', { name: 'Earlier workspaces' })).getByText('Dusty two')).toBeTruthy();
    expect(names()).toEqual(['workspace-row-p1', 'workspace-row-p2', 'workspace-row-p4', 'workspace-row-p3']);
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem('michi:v1:prefs') ?? '{}').sidebarExpanded?.groups?.earlier).toBe(true);
    }, { timeout: 2000 });

    // Enter on the focused group header folds it again.
    toggle.focus();
    fireEvent.keyDown(toggle, { key: 'Enter' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Dusty two')).toBeNull();
  });

  // Running work, open panes and pins: earlierWorkspaces.test.ts.
  it('moves a workspace out of Earlier when one of its threads is opened', async () => {
    const { nodes, projects } = fixture();
    projects[1].trees[0].lastActiveAt = Date.now() - 60 * DAY;
    renderTreeWith({ nodes, projects });
    fireEvent.click(await screen.findByRole('button', { name: 'Earlier, 1 workspace' }));
    const group = screen.getByRole('group', { name: 'Earlier workspaces' });
    // Its header only unfolds it in place; opening its thread makes it active.
    fireEvent.click(within(group).getByRole('button', { name: 'Other workspace' }));
    fireEvent.click(await within(group).findByText('P2 thread'));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Earlier workspaces' })).toBeNull());
    expect(screen.queryByRole('button', { name: /^Earlier/ })).toBeNull();
    // Now p1 is the one not active, but it was used today.
    expect(screen.getByRole('button', { name: 'Active workspace' })).toBeTruthy();
  });

  it('reaches workspace and thread rows with Tab and opens them with Enter or Space', async () => {
    renderTreeWith(fixture());
    const workspace = await screen.findByRole('button', { name: 'Other workspace' });
    expect(workspace.tabIndex).toBe(0);
    expect(workspace.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(workspace, { key: 'Enter' });
    expect(await screen.findByText('P2 thread')).toBeTruthy();
    expect(workspace.getAttribute('aria-expanded')).toBe('true');
    // ← folds it.
    fireEvent.keyDown(workspace, { key: 'ArrowLeft' });
    expect(screen.queryByText('P2 thread')).toBeNull();

    const thread = screen.getByRole('button', { name: 'Other thread' });
    expect(thread.tabIndex).toBe(0);
    expect(thread.hasAttribute('aria-current')).toBe(false);
    fireEvent.keyDown(thread, { key: ' ' });
    await waitFor(() => expect(thread.getAttribute('aria-current')).toBe('true'));
    // The current row is marked, so its ⋯ stays showing (sidebar.css).
    expect(screen.getByRole('button', { name: 'Active thread' }).hasAttribute('aria-current')).toBe(false);
    // Keys inside the row belong to what has focus there.
    const kebab = within(thread).getByRole('button', { name: 'Actions for Other thread' });
    fireEvent.keyDown(kebab, { key: 'Enter' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('moves a workspace without dragging: ⌥↓ on its row and Move up in its menu save the order a drop would', async () => {
    renderTree();
    const names = () => [...document.querySelectorAll('[data-testid^="workspace-row-"]')].map((row) => row.getAttribute('data-testid'));
    const saved = () => JSON.parse(localStorage.getItem('michi:v1:prefs') ?? '{}').workspaceOrder;
    const active = await screen.findByRole('button', { name: 'Active workspace' });
    expect(names()).toEqual(['workspace-row-p1', 'workspace-row-p2']);

    active.focus();
    fireEvent.keyDown(active, { key: 'ArrowDown', altKey: true });
    expect(names()).toEqual(['workspace-row-p2', 'workspace-row-p1']);
    expect(document.activeElement).toBe(active);
    await waitFor(() => expect(saved()).toEqual(['p2', 'p1']), { timeout: 2000 });

    fireEvent.contextMenu(active);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /Move down/ }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Move up/ }));
    await waitFor(() => expect(names()).toEqual(['workspace-row-p1', 'workspace-row-p2']));
  });

  it('makes a merged row a title button with its caret beside it, keyed like the other rows', async () => {
    const { nodes, projects } = fixture();
    nodes.mMerge = {
      nodeId: 'mMerge', chatId: null, projectId: 'p1', kind: 'chat', title: 'Merged chat',
      mergeSources: ['rootB'], messages: [], followUps: [], status: 'idle',
    };
    projects[0].chatIds.push('mMerge');
    projects[0].trees.push({ id: 'tM', rootNodeId: 'mMerge', createdAt: 0, lastActiveAt: 30, kind: 'merge' });
    renderTreeWith({ nodes, projects });

    const group = await screen.findByTestId('merge-group-mMerge');
    const title = within(group).getByRole('button', { name: 'Merged chat' });
    const source = () => within(group).queryByRole('button', { name: 'Other thread' });
    expect(within(group).getByRole('button', { name: 'Collapse Merged chat' }).getAttribute('aria-expanded')).toBe('true');
    expect(source()).toBeTruthy();

    fireEvent.keyDown(title, { key: 'ArrowLeft' });
    expect(source()).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Expand Merged chat' }));
    expect(source()).toBeTruthy();

    fireEvent.keyDown(title, { key: 'Enter' });
    await waitFor(() => expect(title.getAttribute('aria-current')).toBe('true'));
    fireEvent.keyDown(title, { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  it('leaves merge chats in Trash or the archive out of the Merged section', async () => {
    const { nodes, projects } = fixture();
    const merge = (nodeId: string, title: string, extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
      nodeId, chatId: null, projectId: 'p1', kind: 'chat', title, mergeSources: [], messages: [], followUps: [], status: 'idle', ...extra,
    });
    nodes.mLive = merge('mLive', 'Merged live');
    nodes.mBinned = merge('mBinned', 'Merged binned', { deletedAt: 5, deletionGroupId: 'del-m' });
    nodes.mOld = merge('mOld', 'Merged archived');
    projects[0].chatIds.push('mLive', 'mBinned', 'mOld');
    projects[0].trees.push(
      { id: 'tmLive', rootNodeId: 'mLive', createdAt: 0, lastActiveAt: 30, kind: 'merge' },
      { id: 'tmBinned', rootNodeId: 'mBinned', createdAt: 0, lastActiveAt: 20, kind: 'merge' },
      { id: 'tmOld', rootNodeId: 'mOld', createdAt: 0, lastActiveAt: 10, kind: 'merge', archivedAt: 15 },
    );

    renderTreeWith({ nodes, projects });

    expect(await screen.findByText('Merged live')).toBeTruthy();
    expect(screen.queryByText('Merged binned')).toBeNull();
    expect(screen.queryByText('Merged archived')).toBeNull();
  });
});

describe('WorkspaceTree collapsed workspace rail', () => {
  const actionsRef: { current: ReturnType<typeof useChatActions> | null } = { current: null };
  function ActionsProbe() {
    actionsRef.current = useChatActions();
    return null;
  }
  function renderTreeWithActions() {
    const { nodes, projects } = fixture();
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 2, projects, nodes, activeProjectId: 'p1' }));
    localStorage.setItem('michi:migrated', '1');
    render(
      <PrefsProvider>
        <ChatProvider>
          <ActionsProbe />
          <WorkspaceTree />
        </ChatProvider>
      </PrefsProvider>,
    );
  }
  const rail = (projectId: string) =>
    screen.getByTestId(`workspace-row-${projectId}`).querySelector('[data-context-target]')!.lastElementChild as HTMLElement;

  it('runs in the run colour while a chat inside streams', async () => {
    renderTreeWithActions();
    await screen.findByText('Child of A');
    act(() => {
      actionsRef.current!.dispatch({ type: 'user-send', nodeId: 'rootP2', userText: 'hi', assistantId: 'a1' });
    });
    await waitFor(() => expect(rail('p2').style.background).toBe('var(--term-run)'));
    expect(rail('p2').style.color).toBe('var(--term-run)');
    expect(rail('p2').style.right).toBe('3px');
  });

  it('marks an open pane inside with the threads\' idle rail', async () => {
    renderTreeWithActions();
    await screen.findByText('Child of A');
    act(() => {
      actionsRef.current!.openPane('childA');
      actionsRef.current!.openPane('rootA');
      actionsRef.current!.focusPane('rootA');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Active workspace' }));
    await waitFor(() => expect(screen.queryByText('Child of A')).toBeNull());
    expect(rail('p1').style.background).toBe('var(--term-line-s)');
  });
});

describe('WorkspaceTree in the phone drawer (ST-36)', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  const row = (nodeId: string) => document.querySelector<HTMLElement>(`[data-sidebar-row="${nodeId}"]`);
  const chat = (nodeId: string, projectId: string, title: string): ChatNodeState => ({
    nodeId, chatId: null, projectId, kind: 'chat', title, messages: [], followUps: [], status: 'idle',
  });
  /** fixture() with a branch under every thread. */
  function branching() {
    const { nodes, projects } = fixture();
    nodes.childB = chat('childB', 'p1', 'Child of B');
    nodes.childP2 = chat('childP2', 'p2', 'Child of P2');
    projects[0].chatIds.push('childB');
    projects[0].edges.push({ source: 'rootB', target: 'childB', kind: 'branch' });
    projects[1].chatIds.push('childP2');
    projects[1].edges.push({ source: 'rootP2', target: 'childP2', kind: 'branch' });
    return { nodes, projects };
  }

  it('gives each conversation one line and lists no branch, whatever is unfolded on the desktop', async () => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      sidebarExpanded: { workspaces: { p2: true }, threads: { tA: true, tB: true, tP2: true }, branches: {} },
    }));
    renderTreeWith(branching(), { phoneDrawer: true });
    await screen.findByText('P2 thread');
    for (const branch of ['childA', 'childB', 'childP2']) expect(row(branch)).toBeNull();
    // Nothing on the row folds; its name says how many branches it has.
    expect(document.querySelector('[data-card-caret]')).toBeNull();
    expect(row('rootA')!.hasAttribute('aria-expanded')).toBe(false);
    expect(row('rootA')!.getAttribute('aria-label')).toBe('Active thread, 1 branch');
  });

  // Owner 2026-12-23: the phone follows the desktop.
  it('draws its rows as the desktop does: one spine, no folder glyph, the star after the title', async () => {
    const { nodes, projects } = branching();
    projects[0].trees[0].pinnedAt = 1;
    renderTreeWith({ nodes, projects }, { phoneDrawer: true });
    await screen.findByText('Active thread');
    const head = document.querySelector<HTMLElement>('[data-testid="workspace-row-p1"] .ws-head')!;
    expect([titleX(head), titleX(row('rootA')!)]).toEqual([12, 12]);
    expect(head.querySelector('svg.sb-pin, [data-testid="workspace-folder-icon"]')).toBeNull();
    expect([head.style.color, head.style.fontSize]).toEqual(['var(--term-muted)', 'var(--fs-lg)']);
    expect(row('rootA')!.querySelector('svg[aria-label="Pinned"]')!.previousElementSibling?.textContent).toBe('Active thread');
  });

  it('opens a conversation on a tap and lists no branch of it either', async () => {
    renderTreeWith(branching(), { phoneDrawer: true });
    fireEvent.click(await screen.findByText('Other thread'));
    await waitFor(() => expect(row('rootB')!.getAttribute('aria-current')).toBe('true'));
    expect(row('rootA')!.hasAttribute('aria-current')).toBe(false);
    expect(row('childB')).toBeNull();
    // The keyboard has nothing to unfold.
    fireEvent.keyDown(row('rootB')!, { key: 'ArrowRight' });
    expect(row('childB')).toBeNull();
  });

  // The drawer hides in the tap's own frame; the conversation, a whole
  // transcript to render, opens once that frame is on screen.
  it('closes the drawer on a tap and opens the conversation after the drawer is gone', async () => {
    const { nodes, projects } = branching();
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 2, projects, nodes, activeProjectId: 'p1' }));
    localStorage.setItem('michi:migrated', '1');
    const order: string[] = [];
    const close = vi.fn(() => { order.push('close'); });
    const onActivate = vi.fn(() => { order.push('open'); });
    render(
      <PrefsProvider>
        <ChatProvider>
          <PhoneDrawerCloseContext.Provider value={close}>
            <WorkspaceTree phoneDrawer onActivate={onActivate} />
          </PhoneDrawerCloseContext.Provider>
        </ChatProvider>
      </PrefsProvider>,
    );
    fireEvent.click(await screen.findByText('Other thread'));
    expect(order).toEqual(['close']);
    expect(row('rootB')!.hasAttribute('aria-current')).toBe(false);
    await waitFor(() => expect(order).toEqual(['close', 'open']));
    await waitFor(() => expect(row('rootB')!.getAttribute('aria-current')).toBe('true'));
  });
});
