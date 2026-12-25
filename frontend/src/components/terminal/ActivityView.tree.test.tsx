/**
 * ActivityView shares WorkspaceTree's tree controller: switching threads keeps
 * every row's expand/collapse state, and the branch context menu offers the
 * same actions (including "Extract as new thread").
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { act, render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import ActivityView from './ActivityView';
import { SidebarViewTabs } from './sidebar/SidebarChrome';
import { ACTIVITY_PREVIEW_LIMIT } from './activityTruncation';
import { ChatProvider, useChatActions, useChatStore } from '../../state/chatStore';
import { PREFS_KEY, PrefsProvider } from '../../state/prefs';
import type { ChatNodeState, Project } from '../../state/chatTypes';
import { resetScheduledJobsStore } from './scheduled/useScheduledJobs';
import * as api from '../../services/api';

const mocks = vi.hoisted(() => ({ extractNodeTree: vi.fn(), listJobs: vi.fn() }));

// The machines' job lists Recent's Scheduled section names its rows by.
vi.mock('../../services/api/scheduledJobs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api/scheduledJobs')>()),
  listScheduledJobs: (...args: unknown[]) => mocks.listJobs(...args),
}));

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
    fetchAllWorkspacesMeta: vi.fn().mockResolvedValue([]),
    fetchTreeMessages: vi.fn().mockResolvedValue([]),
    fetchWorkspaces: vi.fn().mockResolvedValue([]),
    warmCwd: vi.fn().mockResolvedValue(undefined),
  };
});

// Spy on the store's extract action; everything else stays real.
vi.mock('../../state/chatStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../state/chatStore')>();
  return {
    ...actual,
    useChatActions: () => ({ ...actual.useChatActions(), extractNodeTree: mocks.extractNodeTree }),
  };
});

if (typeof (globalThis as { CSS?: unknown }).CSS === 'undefined') {
  (globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`) };
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  // Pane state lives in sessionStorage: a pane an earlier test focused would
  // be restored after the click and expand its thread again.
  sessionStorage.clear();
  mocks.extractNodeTree.mockReset();
  mocks.extractNodeTree.mockResolvedValue(false);
  vi.mocked(api.fetchAllWorkspacesMeta).mockResolvedValue([]);
  resetScheduledJobsStore();
  mocks.listJobs.mockReset();
  mocks.listJobs.mockResolvedValue({ jobs: [], scheduler: null });
  Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView;
});

function chat(nodeId: string, projectId: string, title: string, parentNodeId?: string): ChatNodeState {
  return {
    nodeId, chatId: null, projectId, kind: 'chat', title,
    messages: [], followUps: [], status: 'idle',
    ...(parentNodeId ? { parentNodeId } : {}),
  };
}

function fixture() {
  const now = Date.now();
  const nodes: Record<string, ChatNodeState> = {
    rootA: chat('rootA', 'p1', 'Thread A'),
    childA: chat('childA', 'p1', 'Child of A', 'rootA'),
    childA2: chat('childA2', 'p1', 'Second child of A', 'rootA'),
    rootB: chat('rootB', 'p1', 'Thread B'),
    childB: chat('childB', 'p1', 'Child of B', 'rootB'),
    rootC: chat('rootC', 'p2', 'Thread C'),
    childC: chat('childC', 'p2', 'Child of C', 'rootC'),
  };
  const projects: Project[] = [
    {
      id: 'p1', name: 'Workspace one', cwd: '~/x',
      chatIds: ['rootA', 'childA', 'childA2', 'rootB', 'childB'],
      edges: [
        { source: 'rootA', target: 'childA', kind: 'branch' },
        { source: 'rootA', target: 'childA2', kind: 'branch' },
        { source: 'rootB', target: 'childB', kind: 'branch' },
      ],
      trees: [
        { id: 'tA', rootNodeId: 'rootA', createdAt: 0, lastActiveAt: now - 1_000 },
        { id: 'tB', rootNodeId: 'rootB', createdAt: 0, lastActiveAt: now - 2_000 },
      ],
      activeTreeId: 'tA', createdAt: 0,
    },
    {
      id: 'p2', name: 'Workspace two', cwd: '~/y',
      chatIds: ['rootC', 'childC'],
      edges: [{ source: 'rootC', target: 'childC', kind: 'branch' }],
      trees: [{ id: 'tC', rootNodeId: 'rootC', createdAt: 0, lastActiveAt: now - 3_000 }],
      activeTreeId: 'tC', createdAt: 0,
    },
  ];
  return { nodes, projects };
}

const storeRef: { current: ReturnType<typeof useChatStore> | null } = { current: null };
const actionsRef: { current: ReturnType<typeof useChatActions> | null } = { current: null };
function StoreProbe() {
  storeRef.current = useChatStore();
  actionsRef.current = useChatActions();
  return null;
}

/** The phone drawer as the shell runs it: choosing a row closes it, which unmounts the list. */
function PhoneDrawer() {
  const [open, setOpen] = React.useState(true);
  return <>
    <button onClick={() => setOpen(true)}>Open drawer</button>
    {open && <ActivityView phoneDrawer onActivate={() => setOpen(false)} />}
  </>;
}

function renderActivity(
  patch: Record<string, Partial<ChatNodeState>> = {},
  props: React.ComponentProps<typeof ActivityView> = {},
  edit?: (seed: ReturnType<typeof fixture>) => void,
  list: React.ReactNode = <ActivityView {...props} />,
) {
  const { nodes, projects } = fixture();
  for (const [id, extra] of Object.entries(patch)) nodes[id] = { ...nodes[id], ...extra };
  edit?.({ nodes, projects });
  localStorage.setItem(
    'michi:v1:state',
    JSON.stringify({ version: 2, projects, nodes, activeProjectId: 'p1' }),
  );
  localStorage.setItem('michi:migrated', '1');
  return render(
    <PrefsProvider>
      <ChatProvider>
        <StoreProbe />
        {list}
      </ChatProvider>
    </PrefsProvider>,
  );
}

function renderDrawer(patch: Record<string, Partial<ChatNodeState>> = {}) {
  return renderActivity(patch, {}, undefined, <PhoneDrawer />);
}

const row = (nodeId: string) => document.querySelector<HTMLElement>(`[data-sidebar-row="${nodeId}"]`);
const bucketOf = (nodeId: string) => {
  let label: string | null = null;
  for (const el of document.querySelectorAll('.activity-time-label, [data-sidebar-row]')) {
    if (el.classList.contains('activity-time-label')) label = el.textContent;
    else if (el.getAttribute('data-sidebar-row') === nodeId) return label;
  }
  return null;
};

describe('ActivityView tree controller', () => {
  it('marks the active thread only while the chat view is showing', async () => {
    const { unmount } = renderActivity();
    await screen.findByText('Child of A');
    expect(row('rootA')?.classList.contains('is-active')).toBe(true);
    expect(row('rootA')?.getAttribute('aria-current')).toBe('true');
    unmount();

    renderActivity({}, { chatViewActive: false });
    await screen.findByText('Child of A');
    expect(row('rootA')?.classList.contains('is-active')).toBe(false);
    expect(row('rootA')?.hasAttribute('aria-current')).toBe(false);
  });

  it('labels its time groups in sentence case', async () => {
    renderActivity();
    await screen.findByText('Child of A');
    const label = document.querySelector<HTMLElement>('.activity-time-label')!;
    expect(label.textContent).toBe('Today');
    expect(label.style.textTransform).toBe('');
  });

  it('opens a thread and a branch from the keyboard', async () => {
    renderActivity();
    await screen.findByText('Thread B');
    const thread = screen.getByRole('button', { name: 'Thread B, Workspace one, 1 branch' });
    expect(thread.tabIndex).toBe(0);
    fireEvent.keyDown(thread, { key: 'Enter' });
    await waitFor(() => expect(storeRef.current?.activeProject?.activeTreeId).toBe('tB'));
    const branch = await screen.findByRole('button', { name: 'Child of B' });
    fireEvent.keyDown(branch, { key: ' ' });
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('childB'));
    expect(branch.getAttribute('aria-current')).toBe('true');
    expect(thread.hasAttribute('aria-current')).toBe(false);
    fireEvent.click(thread);
    await waitFor(() => expect(row('childB')).toBeNull());
    expect(thread.getAttribute('aria-current')).toBe('true');
  });

  it('shows no row for a blank branch, as Structure does', async () => {
    renderActivity({ childA2: { title: '' } });
    await screen.findByText('Child of A');
    expect(row('childA2')).toBeNull();
  });

  it('keeps the previous thread expanded when switching to another thread in the same workspace', async () => {
    renderActivity();
    await screen.findByText('Child of A');
    expect(row('childB')).toBeNull();

    fireEvent.click(screen.getByText('Thread B'));

    await waitFor(() => expect(row('childB')).not.toBeNull());
    expect(row('childA')).not.toBeNull();
  });

  it("keeps another workspace's expanded thread open when switching to it", async () => {
    renderActivity();
    await screen.findByText('Child of C');

    fireEvent.click(screen.getByText('Thread C'));

    await waitFor(() => expect(storeRef.current?.activeProject?.id).toBe('p2'));
    expect(row('childC')).not.toBeNull();
    expect(row('childA')).not.toBeNull();
  });

  it('extends the selection with shift+click from the last clicked branch', async () => {
    renderActivity();
    await screen.findByText('Second child of A');

    fireEvent.click(row('childA')!);
    fireEvent.click(row('childA2')!, { shiftKey: true });

    await waitFor(() => expect([...storeRef.current!.selection].sort()).toEqual(['childA', 'childA2']));
  });

  it('collapses the open active thread on a plain click, as Structure does', async () => {
    renderActivity();
    await screen.findByText('Child of A');
    fireEvent.click(screen.getByText('Thread A'));
    await waitFor(() => expect(row('childA')).toBeNull());
  });

  it('lists no branch in the phone drawer: the conversation\'s one row is the current one while a branch is on screen', async () => {
    renderActivity({}, { phoneDrawer: true });
    await screen.findByText('Thread A');
    act(() => { actionsRef.current!.openPane('childA'); actionsRef.current!.setFocusedNodeId('childA'); });
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('childA'));
    expect(row('childA')).toBeNull();
    expect(row('childC')).toBeNull();
    expect(row('rootA')?.getAttribute('aria-current')).toBe('true');
    // A tap goes to the start of the conversation, as on the desktop.
    fireEvent.click(row('rootA')!);
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('rootA'));
    expect(row('childA')).toBeNull();
  });

  // Owner decision 14 (F26): ⌘/⇧ select threads as in Structure, across the
  // workspaces this list mixes.
  it('⌘-click toggles a thread of any workspace in the selection without opening it', async () => {
    renderActivity();
    await screen.findByText('Child of A');
    fireEvent.click(screen.getByText('Thread C'), { metaKey: true });
    fireEvent.click(screen.getByText('Thread B'), { metaKey: true });
    await waitFor(() => expect([...storeRef.current!.treeSelection].sort()).toEqual(['tB', 'tC']));
    fireEvent.click(screen.getByText('Thread B'), { metaKey: true });
    await waitFor(() => expect([...storeRef.current!.treeSelection]).toEqual(['tC']));
    expect(storeRef.current!.activeProject?.id).toBe('p1');
    expect(storeRef.current!.activeProject?.activeTreeId).toBe('tA');
  });

  it('⇧-click adds the rows the list shows from the anchor through the clicked one', async () => {
    renderActivity();
    await screen.findByText('Child of A');
    fireEvent.click(screen.getByText('Thread C'), { metaKey: true });
    fireEvent.click(screen.getByText('Thread A'), { shiftKey: true });
    await waitFor(() => expect([...storeRef.current!.treeSelection].sort()).toEqual(['tA', 'tB', 'tC']));
    expect(storeRef.current!.activeProject?.id).toBe('p1');
  });

  it('offers "Extract as new thread" for a live child and extracts it', async () => {
    renderActivity();
    await screen.findByText('Child of A');

    fireEvent.contextMenu(row('childA')!, { clientX: 10, clientY: 10 });
    fireEvent.click(await screen.findByRole('menuitem', { name: /Extract as new thread/ }));

    // The menu blinks the chosen row before running it.
    await waitFor(() => expect(mocks.extractNodeTree).toHaveBeenCalledWith('childA'));
  });
});

describe('ActivityView re-sort', () => {
  const labels = () => Array.from(document.querySelectorAll('.activity-time-label')).map((label) => label.textContent);

  it('moves a thread that starts streaming into Now without remounting its row', async () => {
    renderActivity();
    await screen.findByText('Child of C');
    const before = row('rootC');
    expect(labels()).toEqual(['Today']);

    act(() => {
      actionsRef.current!.dispatch({ type: 'user-send', nodeId: 'rootC', userText: 'hi', assistantId: 'a1' });
    });

    await waitFor(() => expect(labels()).toEqual(['Now', 'Today']));
    // The same element, now listed first: it glides to its new place
    // (layout="position") instead of being rebuilt under the Now label.
    expect(row('rootC')).toBe(before);
    const threadRows = Array.from(document.querySelectorAll('[data-sidebar-row]'))
      .map((el) => el.getAttribute('data-sidebar-row'))
      .filter((id) => id?.startsWith('root'));
    expect(threadRows).toEqual(['rootC', 'rootA', 'rootB']);
  });

  it('keeps a thread opened from Unread there until the user switches to another thread', async () => {
    renderActivity({ rootB: { lastAssistantAt: Date.now() - 500 } });
    await screen.findByText('Child of A');
    expect(bucketOf('rootB')).toBe('Unread');

    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('rootB'));
    expect(bucketOf('rootB')).toBe('Unread');

    fireEvent.click(screen.getByText('Thread A'));
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('rootA'));
    await waitFor(() => expect(bucketOf('rootB')).toBe('Today'));
    expect(labels()).toEqual(['Today']);
  });

  it('keeps an opened unread thread in Unread after the phone drawer unmounts and reopens', async () => {
    renderDrawer({ rootB: { lastAssistantAt: Date.now() - 500 } });
    await screen.findByText('Thread B');
    expect(bucketOf('rootB')).toBe('Unread');
    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('rootB'));
    expect(row('rootB')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open drawer' }));
    await screen.findByText('Thread B');
    expect(bucketOf('rootB')).toBe('Unread');
  });

  it('keeps the hold through a file pane and releases it when another conversation opens with the drawer closed', async () => {
    renderDrawer({ rootB: { lastAssistantAt: Date.now() - 500 } });
    await screen.findByText('Thread B');
    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('rootB'));
    act(() => { actionsRef.current!.openPane('childB'); });
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('childB'));
    act(() => { actionsRef.current!.openFilePane('notes.md'); });
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Open drawer' }));
    expect(bucketOf('rootB')).toBe('Unread');

    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(row('rootB')).toBeNull());
    act(() => { actionsRef.current!.openPane('rootC'); });
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('rootC'));
    fireEvent.click(screen.getByRole('button', { name: 'Open drawer' }));
    expect(bucketOf('rootB')).toBe('Today');
  });

  it('releases the hold when the thread starts streaming with the drawer closed, including after the reply ends', async () => {
    renderDrawer({ rootB: { lastAssistantAt: Date.now() - 500 } });
    await screen.findByText('Thread B');
    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(row('rootB')).toBeNull());
    act(() => {
      actionsRef.current!.dispatch({ type: 'user-send', nodeId: 'rootB', userText: 'reply', assistantId: 'a-reply' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open drawer' }));
    expect(bucketOf('rootB')).toBe('Now');
    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(row('rootB')).toBeNull());
    act(() => {
      actionsRef.current!.dispatch({ type: 'done', nodeId: 'rootB', assistantId: 'a-reply' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open drawer' }));
    expect(bucketOf('rootB')).toBe('Today');
  });

  it('scrolls a revealed row into view, without gliding under reduce motion', async () => {
    const scroll = Element.prototype.scrollIntoView as unknown as ReturnType<typeof vi.fn>;
    renderActivity();
    await screen.findByText('Child of A');
    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.calls.at(-1)?.[0]).toEqual({ block: 'nearest', behavior: 'smooth' });

    cleanup();
    localStorage.clear();
    scroll.mockClear();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ reduceMotion: true }));
    renderActivity();
    await screen.findByText('Child of A');
    fireEvent.click(screen.getByText('Thread B'));
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.calls.at(-1)?.[0]).toEqual({ block: 'nearest', behavior: 'auto' });
  });

  it('renders and scrolls to a thread past the cap when it is opened from elsewhere', async () => {
    const scroll = Element.prototype.scrollIntoView as unknown as ReturnType<typeof vi.fn>;
    renderActivity({}, {}, ({ nodes, projects }) => {
      const p2 = projects[1];
      for (let i = 0; i < ACTIVITY_PREVIEW_LIMIT; i++) {
        nodes[`rootN${i}`] = chat(`rootN${i}`, 'p2', `Newer ${i}`);
        p2.chatIds.push(`rootN${i}`);
        p2.trees.push({ id: `tN${i}`, rootNodeId: `rootN${i}`, createdAt: 0, lastActiveAt: Date.now() - 4_000 - i });
      }
      p2.trees.push({ id: 'tOld', rootNodeId: 'rootOld', createdAt: 0, lastActiveAt: 0 });
      nodes.rootOld = chat('rootOld', 'p2', 'Old thread');
      p2.chatIds.push('rootOld');
    });
    await screen.findByText('Child of A');
    expect(row('rootOld')).toBeNull();

    act(() => {
      actionsRef.current!.openPaneInTree('p2', 'tOld', 'rootOld');
      actionsRef.current!.selectProject('p2');
      actionsRef.current!.activateTree('tOld', 'p2');
      actionsRef.current!.setFocusedNodeId('rootOld');
    });
    await waitFor(() => expect(scroll.mock.contexts).toContain(row('rootOld')));
    act(() => {
      actionsRef.current!.selectProject('p1');
      actionsRef.current!.activateTree('tA', 'p1');
      actionsRef.current!.setFocusedNodeId('rootA');
    });
    await waitFor(() => expect(row('rootOld')).toBeNull());
    expect(row(`rootN${ACTIVITY_PREVIEW_LIMIT - 1}`), 'the old focus must not permanently enlarge the preview').toBeNull();
  });
});

describe('ActivityView Scheduled section', () => {
  const job = (id: string, name: string, over: Record<string, unknown> = {}) =>
    ({ id, name, enabled: true, autoPaused: false, visibility: 'workspace', ...over });
  const JOBS = [job('job-a', 'Daily CR'), job('job-b', 'Weekly audit', { enabled: false })];

  /** An unseen completion, as the backend's node row says it. */
  const UNREAD = { completion_seq: 1, seen_completion_seq: 0 };

  /**
   * The fixture as the backend lists it (who started a thread is the
   * backend's to say: node rows' origin columns). Workspace one also holds
   * job-a's two runs (Tuesday's the newest), job-b's one and a conversation
   * Michi started; `columns` adds to any node's row; `extraJobs` more jobs
   * (job-x0…), one older run each, x0 the newest. The tabs render beside the
   * list, for Recent's count.
   */
  function renderScheduled(columns: Record<string, Record<string, unknown>> = {}, extraJobs = 0) {
    const { nodes, projects } = fixture();
    const now = Date.now();
    const origin: Record<string, Record<string, unknown>> = {};
    const add = (id: string, title: string, ago: number, createdAt: number, cols: Record<string, unknown>) => {
      nodes[id] = chat(id, 'p1', title);
      projects[0].chatIds.push(id);
      projects[0].trees.push({ id: `t-${id}`, rootNodeId: id, createdAt, lastActiveAt: now - ago });
      origin[id] = cols;
    };
    add('runA1', 'CR run Monday', 500, 1, { origin: 'scheduled', origin_job_id: 'job-a' });
    add('runA2', 'CR run Tuesday', 4_000, 2, { origin: 'scheduled', origin_job_id: 'job-a' });
    add('runB', 'Audit run', 600, 1, { origin: 'scheduled', origin_job_id: 'job-b' });
    add('prework', 'Prework for Today', 100, 1, { origin: 'michi' });
    for (let i = 0; i < extraJobs; i += 1) add(`runX${i}`, `Run of job ${i}`, 10_000 + i * 1_000, 1, { origin: 'scheduled', origin_job_id: `job-x${i}` });
    const treeOf = (project: Project, id: string): string | null =>
      project.trees.find((tree) => tree.rootNodeId === id)?.id ?? (nodes[id].parentNodeId ? treeOf(project, nodes[id].parentNodeId!) : null);
    vi.mocked(api.fetchAllWorkspacesMeta).mockResolvedValue(projects.map((project) => ({
      workspace: { id: project.id, name: project.name, created_at: 1, updated_at: 1, settings: null, active_tree_id: project.activeTreeId, deleted_at: null, archived_at: null, pinned_at: null },
      trees: project.trees.map((tree) => ({
        id: tree.id, workspace_id: project.id, root_node_id: tree.rootNodeId, name: null,
        last_active_at: tree.lastActiveAt, created_at: tree.createdAt, archived_at: null, pinned_at: null,
      })),
      nodes: project.chatIds.map((id, index) => ({
        id, workspace_id: project.id, tree_id: treeOf(project, id), parent_node_id: nodes[id].parentNodeId ?? null,
        kind: 'chat', status: 'idle', title: nodes[id].title, minimized: 0, spawned_by_agent: 0, created_at: index + 1,
        message_count: 0, ...origin[id], ...columns[id],
      })),
      edges: project.edges.map((edge) => ({
        id: `${edge.kind}-${edge.source}-${edge.target}`, workspace_id: project.id,
        source_node_id: edge.source, target_node_id: edge.target, kind: edge.kind,
      })),
      messages: [],
      contexts: [],
    })) as never);
    return render(
      <PrefsProvider>
        <ChatProvider>
          <StoreProbe />
          <SidebarViewTabs id="tabs" />
          <ActivityView />
        </ChatProvider>
      </PrefsProvider>,
    );
  }

  const header = () => document.querySelector<HTMLElement>('[data-scheduled-header]');
  const jobRow = (jobId: string) => document.querySelector<HTMLElement>(`[data-scheduled-job="${jobId}"]`);
  const jobNames = () => Array.from(document.querySelectorAll('[data-scheduled-job]')).map((el) => el.querySelector('.sb-row-title')?.textContent);
  /** The list's labels, header and job rows, top to bottom. */
  const listParts = () => Array.from(document.querySelectorAll('.activity-time-label, [data-scheduled-header], [data-scheduled-job]'))
    .map((el) => el.hasAttribute('data-scheduled-header') ? 'Scheduled' : el.getAttribute('data-scheduled-job') ?? el.textContent);
  const recentTab = () => screen.getByRole('tab', { name: /^Recent/ });

  it('lists the runs under a folded Scheduled header after Unread, and Michi’s own work nowhere', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: JOBS, scheduler: null });
    renderScheduled({ rootB: UNREAD });
    await screen.findByText('Child of A');
    expect(listParts()).toEqual(['Unread', 'Scheduled', 'Today']);
    expect(header()?.getAttribute('aria-expanded')).toBe('false');
    for (const id of ['runA1', 'runA2', 'runB', 'prework']) expect(row(id), id).toBeNull();
    expect(screen.queryByText('Prework for Today')).toBeNull();
  });

  it('opens and closes only from its header, one row per job by its newest run, and starts folded after a remount', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: JOBS, scheduler: null });
    const first = renderScheduled();
    await screen.findByText('Child of A');
    fireEvent.click(header()!);
    expect(header()?.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(jobNames()).toEqual(['Weekly audit', 'Daily CR']));
    expect(listParts()).toEqual(['Scheduled', 'job-b', 'job-a', 'Today']);
    // Flush with the thread rows, no workspace line; the paused job dimmed in place.
    expect(jobRow('job-a')?.style.paddingLeft).toBe(row('rootA')?.style.paddingLeft);
    // On the spine the bucket labels start on: the row's fill 4px in, its title at 12.
    expect(row('rootA')?.style.paddingLeft).toBe('8px');
    expect(jobRow('job-a')?.textContent).not.toContain('Workspace one');
    expect(jobRow('job-b')?.hasAttribute('data-paused')).toBe(true);
    expect(jobRow('job-a')?.hasAttribute('data-paused')).toBe(false);
    // Monday's run is history.
    expect(row('runA2')).toBe(jobRow('job-a'));
    expect(row('runA1')).toBeNull();

    fireEvent.keyDown(header()!, { key: 'Enter' });
    expect(header()?.getAttribute('aria-expanded')).toBe('false');
    expect(jobRow('job-a')).toBeNull();
    fireEvent.keyDown(header()!, { key: ' ' });
    expect(header()?.getAttribute('aria-expanded')).toBe('true');

    // A row opens its job's newest run, as a thread row opens its thread.
    fireEvent.click(jobRow('job-a')!);
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('runA2'));
    expect(storeRef.current?.activeProject?.activeTreeId).toBe('t-runA2');
    expect(jobRow('job-a')?.getAttribute('aria-current')).toBe('true');

    first.unmount();
    renderScheduled();
    await screen.findByText('Child of A');
    // Not remembered, and the open run does not open it.
    expect(header()?.getAttribute('aria-expanded')).toBe('false');
    expect(jobRow('job-a')).toBeNull();
  });

  it('names a job its machine has not listed by its newest run', async () => {
    mocks.listJobs.mockReturnValue(new Promise(() => {}));
    renderScheduled();
    await screen.findByText('Child of A');
    fireEvent.click(header()!);
    expect(jobNames()).toEqual(['Audit run', 'CR run Tuesday']);
    expect(jobRow('job-b')?.hasAttribute('data-paused')).toBe(false);
  });

  it('shows no row for a job the loaded list lacks or that keeps its runs in Scheduled', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: [job('job-b', 'Weekly audit')], scheduler: null });
    const first = renderScheduled();
    await screen.findByText('Child of A');
    fireEvent.click(header()!);
    await waitFor(() => expect(jobNames()).toEqual(['Weekly audit']));
    first.unmount();

    resetScheduledJobsStore();
    mocks.listJobs.mockResolvedValue({ jobs: [job('job-b', 'Weekly audit', { visibility: 'scheduled' })], scheduler: null });
    renderScheduled();
    await screen.findByText('Child of A');
    await waitFor(() => expect(header()).toBeNull());
    expect(listParts()).toEqual(['Today']);
  });

  it('says on the folded header that a job row is unread, and counts it on the tab', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: JOBS, scheduler: null });
    const unreadMark = () => header()?.querySelector('[data-rail]')?.getAttribute('data-rail') ?? 'none';
    // Only a superseded run is unread: nothing to say, nothing to count.
    const quiet = renderScheduled({ runA1: UNREAD });
    await screen.findByText('Child of A');
    await waitFor(() => expect(mocks.listJobs).toHaveBeenCalled());
    expect(unreadMark()).toBe('none');
    expect(header()?.querySelector('.sb-attn')).toBeNull();
    expect(recentTab().getAttribute('aria-label')).toBeNull();
    quiet.unmount();

    renderScheduled({ runA2: UNREAD, prework: UNREAD });
    await screen.findByText('Child of A');
    expect(unreadMark()).toBe('unread');
    // The job row, not Michi's unclaimed conversation.
    expect(recentTab().getAttribute('aria-label')).toBe('Recent, 1 unread');
    // No count on the header itself; the word on the spine, its › after it.
    expect(header()?.textContent).toBe('Scheduled›');
    expect(header()?.style.paddingLeft).toBe('8px');
    // Open, the rows say it themselves.
    fireEvent.click(header()!);
    expect(unreadMark()).toBe('none');
  });

  const extraJobList = (n: number) => Array.from({ length: n }, (_, i) => job(`job-x${i}`, `Job ${i}`));
  const moreButton = () => document.querySelector<HTMLButtonElement>('[data-scheduled-more]');

  it('lists no Bot conversation, counts none on the tab, and gives a Bot’s run no job row (owner 2026-12-18)', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: JOBS, scheduler: null });
    const bot = { bot_id: 'bot-builder' };
    renderScheduled({ rootB: { ...UNREAD, ...bot }, childB: { ...UNREAD, ...bot }, runB: { ...UNREAD, ...bot } });
    await screen.findByText('Child of A');
    await waitFor(() => expect(mocks.listJobs).toHaveBeenCalled());
    for (const id of ['rootB', 'childB']) expect(row(id), id).toBeNull();
    expect(screen.queryByText('Thread B')).toBeNull();
    expect(recentTab().getAttribute('aria-label')).toBeNull();
    fireEvent.click(header()!);
    await waitFor(() => expect(jobNames()).toEqual(['Daily CR']));
    expect(jobRow('job-b')).toBeNull();
  });

  it('opens on the five newest job rows, packed, with Show N more for the rest, and starts over when it folds', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: [...JOBS, ...extraJobList(6)], scheduler: null });
    renderScheduled({}, 6);
    await screen.findByText('Child of A');
    fireEvent.click(header()!);
    await waitFor(() => expect(jobNames()).toEqual(['Weekly audit', 'Daily CR', 'Job 0', 'Job 1', 'Job 2']));
    // One row against the next, as a workspace's threads.
    for (const id of ['job-a', 'job-b', 'job-x0']) expect(jobRow(id)?.parentElement?.style.marginTop, id).toBe('');
    expect(moreButton()?.textContent).toBe('Show 3 more');
    expect(moreButton()?.getAttribute('aria-expanded')).toBe('false');
    expect(listParts()).toEqual(['Scheduled', 'job-b', 'job-a', 'job-x0', 'job-x1', 'job-x2', 'Today']);

    fireEvent.click(moreButton()!);
    expect(jobNames()).toEqual(['Weekly audit', 'Daily CR', 'Job 0', 'Job 1', 'Job 2', 'Job 3', 'Job 4', 'Job 5']);
    expect(moreButton()).toBeNull();

    fireEvent.click(header()!);
    fireEvent.click(header()!);
    expect(jobNames()).toHaveLength(5);
    expect(moreButton()?.textContent).toBe('Show 3 more');
  });

  it('shows a sixth job row rather than Show 1 more', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: [...JOBS, ...extraJobList(4)], scheduler: null });
    renderScheduled({}, 4);
    await screen.findByText('Child of A');
    fireEvent.click(header()!);
    await waitFor(() => expect(jobNames()).toHaveLength(6));
    expect(moreButton()).toBeNull();
  });

  it('never hides an unread job row behind Show more, nor the open one', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: [...JOBS, ...extraJobList(6)], scheduler: null });
    renderScheduled({ runX5: UNREAD }, 6);
    await screen.findByText('Child of A');
    fireEvent.click(header()!);
    await waitFor(() => expect(jobNames()).toEqual(['Weekly audit', 'Daily CR', 'Job 0', 'Job 1', 'Job 2', 'Job 5']));
    expect(moreButton()?.textContent).toBe('Show 2 more');

    fireEvent.click(moreButton()!);
    fireEvent.click(jobRow('job-x4')!);
    await waitFor(() => expect(storeRef.current?.focusedNodeId).toBe('runX4'));
    fireEvent.click(header()!);
    fireEvent.click(header()!);
    expect(jobNames()).toEqual(['Weekly audit', 'Daily CR', 'Job 0', 'Job 1', 'Job 2', 'Job 4', 'Job 5']);
    expect(moreButton()?.textContent).toBe('Show 1 more');
  });

  it('says Needs you, else Failed, on the folded header', async () => {
    mocks.listJobs.mockResolvedValue({ jobs: JOBS, scheduler: null });
    renderScheduled({ runA2: { status: 'error', last_turn_id: 'turn-1', last_turn_status: 'error', last_turn_error: 'boom', last_turn_completed_at: Date.now() - 1_000 } });
    await screen.findByText('Child of A');
    await waitFor(() => expect(header()?.querySelector('.sb-attn')?.textContent).toBe('Failed'));
    expect(header()?.getAttribute('aria-label')).toBe('Scheduled, last turn failed');

    act(() => {
      actionsRef.current!.dispatch({ type: 'permission-request', nodeId: 'runB', permission: { requestId: 1, title: 'Run rg', options: [] } as never });
    });
    await waitFor(() => expect(header()?.querySelector('.sb-attn')?.textContent).toBe('Needs you'));
    expect(header()?.querySelector('[data-rail]')?.getAttribute('data-rail')).toBe('waiting');

    fireEvent.click(header()!);
    expect(header()?.querySelector('.sb-attn')).toBeNull();
    expect(jobRow('job-b')?.querySelector('.sb-attn')?.textContent).toBe('Needs you');
    expect(jobRow('job-a')?.querySelector('.sb-attn')?.textContent).toBe('Failed');
  });
});
