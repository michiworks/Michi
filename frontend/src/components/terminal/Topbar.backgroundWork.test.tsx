/**
 * Topbar → PaneCaption wiring for the background work badge: each caption
 * gets its own pane's counts (browser panes have no caption, so indexes must
 * stay aligned after they are filtered out), and only chat panes show one.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { AgentRunEventType, AgentRunInvocationMode, AgentRunStatus, type AgentRunDtoV1, type AgentRunEventV1, type AgentRunInteractionDtoV1, type WorkflowRunDtoV1 } from 'michi-shared';
import TerminalTopbar from './Topbar';
import { ChatNodeStoreContext } from '../../state/chatStore';
import type { ChatMessage, ChatNodeState, SubagentInfo } from '../../state/chatTypes';
import { PrefsProvider } from '../../state/prefs';
import { WorkflowDomainProvider, useOptionalWorkflowDomain, type WorkflowDomainApi } from '../../state/workflowDomain';
import { AgentDomainProvider, type AgentDomainApi } from '../../state/agentDomain';
import BackgroundWorkDrawer from './backgroundWork/BackgroundWorkDrawer';

const panes = vi.hoisted(() => ({
  phone: false,
  focusedPane: 'n1',
  tabPanes: undefined as string[] | undefined,
  openPanes: ['n1', 'web', 'd1', 'n2', 'n3', 'launcher'],
  paneItems: {
    web: { id: 'web', kind: 'browser', projectId: 'ws', treeId: 't1', title: 'Web', createdAt: 1, url: 'https://example.com' },
    launcher: { id: 'launcher', kind: 'launcher', projectId: 'ws', treeId: 't1', title: 'New pane', createdAt: 1 },
  } as Record<string, unknown>,
}));

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../state/chatStore')>('../../state/chatStore');
  const project = {
    id: 'ws', name: 'WS', chatIds: ['n1', 'd1', 'n2', 'n3'], createdAt: 0, activeTreeId: 't1',
    trees: [{ id: 't1', rootNodeId: 'n1', createdAt: 0 }], edges: [],
  };
  const noop = () => {};
  return {
    ...actual,
    useChatProjects: () => ({ activeProject: project, projects: [project], focusedNodeId: 'n1', agentStatus: { customAgentsEnabled: true } }),
    useChatPanes: () => ({ openPanes: panes.tabPanes ? [panes.focusedPane] : panes.openPanes,
      pagePane: panes.tabPanes ? panes.focusedPane : '', tabPanes: panes.tabPanes, focusedPane: panes.focusedPane, paneItems: panes.paneItems }),
    useChatActions: () => ({ focusPane: noop, closePane: noop, reorderPane: noop, setPaneWidth: noop }),
  };
});

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return { ...actual, checkVersion: vi.fn().mockResolvedValue({ updateAvailable: false }), triggerUpdate: vi.fn() };
});

vi.mock('../../lib/electronBridge', () => ({ getElectron: () => null }));

vi.mock('../../hooks/usePhoneLayout', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../hooks/usePhoneLayout')>(),
  usePhoneLayout: () => panes.phone,
  isPhoneLayout: () => panes.phone,
}));

const navigation = { canBack: false, canForward: false, onBack: () => {}, onForward: () => {} };
function subagent(patch: Partial<SubagentInfo> & { sessionId: string }): SubagentInfo {
  return { sessionName: '', agentName: '', initialQuery: '', status: 'working', group: '', dependsOn: [], ...patch };
}

function node(nodeId: string, patch: Partial<ChatNodeState> = {}, roster?: SubagentInfo[]): ChatNodeState {
  const messages: ChatMessage[] = [
    { id: `${nodeId}-u`, role: 'user', text: 'go', toolCalls: [] },
    { id: `${nodeId}-a`, role: 'assistant', text: '', toolCalls: [], subagents: roster },
  ];
  return { nodeId, kind: 'chat', chatId: null, projectId: 'ws', title: `title-${nodeId}`, messages, followUps: [], status: 'idle', ...patch } as ChatNodeState;
}

function run(patch: Partial<WorkflowRunDtoV1> & { id: string; nodeId: string }): WorkflowRunDtoV1 {
  return {
    version: 1, runtime: 'kiro', nativeId: `native-${patch.id}`, workspaceId: 'ws', parentToolCallId: null,
    name: patch.id, status: 'running', nodes: [], log: [], actions: ['stop'], startedAt: 1, updatedAt: 1, revision: 1,
    ...patch,
  };
}

function nodeStore(initial: Record<string, ChatNodeState>) {
  let nodes = initial;
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    value: {
      getNode: (id: string) => nodes[id],
      getNodes: () => nodes, getSettledNodes: () => nodes,
      subscribeNode: () => () => {},
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getStructureVersion: () => version,
      subscribeStructure: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
    set(next: Record<string, ChatNodeState>) { nodes = next; version += 1; for (const listener of listeners) listener(); },
  };
}

function Subscribe() {
  const domain = useOptionalWorkflowDomain();
  React.useEffect(() => domain?.subscribeWorkspace('ws'), [domain]);
  return null;
}

describe('Topbar background work badges', () => {
  it('gives each chat pane caption its own counts', () => {
    const store = nodeStore({
      // A working agent in the streaming turn.
      n1: node('n1', { status: 'streaming' }, [subagent({ sessionId: 'a' })]),
      // A digest pane never shows a badge, whatever it holds.
      d1: node('d1', { kind: 'digest', status: 'streaming' }, [subagent({ sessionId: 'b' })]),
      // Nothing runs.
      n2: node('n2'),
      // A background agent and a workflow.
      n3: node('n3', {}, [subagent({ sessionId: 'c', status: 'terminated', background: true })]),
    });
    const handlers: Array<Parameters<WorkflowDomainApi['subscribe']>[1]> = [];
    const api: WorkflowDomainApi = {
      get: vi.fn(), act: vi.fn(), answer: vi.fn(),
      subscribe: vi.fn((_workspaceId, options) => { handlers.push(options); return () => {}; }),
    };
    const { container } = render(
      <PrefsProvider>
        <ChatNodeStoreContext.Provider value={store.value}>
          <WorkflowDomainProvider api={api}>
            <Subscribe />
            <TerminalTopbar page="dashboard" onNav={() => {}} sidebarCollapsed={false} onToggleSidebar={() => {}} navigation={navigation} />
          </WorkflowDomainProvider>
        </ChatNodeStoreContext.Provider>
      </PrefsProvider>,
    );
    act(() => handlers[0].onRun(run({ id: 'wf', nodeId: 'n3' })));

    const captions = Array.from(container.querySelectorAll<HTMLElement>('[data-pane-caption-id]'));
    // The browser pane has no caption.
    expect(captions.map((cell) => cell.dataset.paneCaptionId)).toEqual(['n1', 'd1', 'n2', 'n3', 'launcher']);
    const badgeOf = (id: string) => container.querySelector(`[data-pane-caption-id="${id}"] [data-testid="pane-background-work-badge"]`);
    expect(badgeOf('n1')?.getAttribute('aria-label')).toBe('1 subagent running. Show background work');
    expect(badgeOf('n3')?.getAttribute('aria-label')).toBe('1 subagent · 1 workflow running. Show background work');
    expect(badgeOf('n3')?.textContent).toBe('2');
    expect(badgeOf('d1')).toBeNull();
    expect(badgeOf('n2')).toBeNull();
    expect(badgeOf('launcher')).toBeNull();

    // n1's agent finishes: only its badge goes.
    act(() => store.set({ ...store.value.getNodes(), n1: node('n1', { status: 'streaming' }, [subagent({ sessionId: 'a', status: 'terminated', outcome: 'completed' })]) }));
    expect(badgeOf('n1')?.closest('[inert][aria-hidden="true"]')).toBeTruthy();
    expect(badgeOf('n3')?.textContent).toBe('2');

    // The feed's snapshot lists no live background agent for n3: the
    // process that ran it ended, so only the workflow still counts.
    act(() => handlers[0].onBackgroundSubagents?.({ snapshot: true, nodes: {} }));
    expect(badgeOf('n3')?.textContent).toBe('1');
    expect(badgeOf('n3')?.getAttribute('aria-label')).toBe('1 workflow running. Show background work');
  });
});

describe('Topbar background work button', () => {
  function delegatedRun(patch: Partial<AgentRunDtoV1> = {}) {
    return { backendConnectionId: 'local', value: {
      id: 'r1', workspaceId: 'ws', parentNodeId: 'n1', parentMessageId: 'earlier-turn', parentRunId: null, invocationMode: AgentRunInvocationMode.Delegated,
      task: 'Check the fixtures', title: 'Fixture review', status: AgentRunStatus.Queued, latestEventSeq: 0,
      createdAt: 10, startedAt: null, completedAt: null, archivedAt: null, waitingReason: null, definitionId: null,
      effectiveDefinition: { name: 'reviewer', runtimeProfile: { runtimeId: 'codex' } },
      executionEnvironment: { kind: 'shared_workspace' },
      ...patch,
    } as AgentRunDtoV1 };
  }

  it.each([[AgentRunStatus.Failed, 'Failed'], [AgentRunStatus.Cancelled, 'Stopped']] as const)(
    'discovers a %s Run’s historical denial from the topbar after the parent answered', async (status, label) => {
      const store = nodeStore({ n1: node('n1') });
      const resource = delegatedRun({ status, completedAt: 50, latestEventSeq: 1 });
      const interaction: AgentRunInteractionDtoV1 = { version: 1, id: 'old', attemptId: null, runId: 'r1',
        kind: 'permission', status: 'resolved', createdAt: 25, resolvedAt: 30, request: { title: 'Write file' },
        response: { decision: 'deny', reason: 'Read-only directory.' } };
      const events: AgentRunEventV1[] = [
        { version: 1, runId: 'r1', seq: 0, attemptId: null, type: AgentRunEventType.InteractionResolved,
          payload: { version: 1, interactionId: 'old', status: 'resolved' }, createdAt: 30 },
        { version: 1, runId: 'r1', seq: 1, attemptId: null, type: AgentRunEventType.RunStatusChanged,
          payload: { version: 1, from: 'running', to: status }, createdAt: 50 },
      ];
      let feed!: Parameters<AgentDomainApi['subscribe']>[1];
      const api: AgentDomainApi = {
        subscribe: (_ws, options) => { feed = options; return () => {}; },
        listRuns: vi.fn(async () => [resource]),
        getDetail: vi.fn(async () => ({ backendConnectionId: 'local', value: { run: resource.value, events, interactions: [interaction], attempts: [], delegation: null } })),
        getEvents: vi.fn(async () => []), cancelRun: vi.fn(),
      };
      // Map has no pane captions, so the button speaks for the panes there.
      render(<PrefsProvider><ChatNodeStoreContext.Provider value={store.value}><AgentDomainProvider api={api}>
        <TerminalTopbar page="map" onNav={() => {}} sidebarCollapsed onToggleSidebar={() => {}} navigation={navigation} />
      </AgentDomainProvider></ChatNodeStoreContext.Provider></PrefsProvider>);
      await act(async () => feed.onOpen?.());
      const button = await screen.findByRole('button', { name: `Background work · ${label} 1 · Restricted 1 · Write file · Read-only directory.` });
      expect(button.textContent).toBe(`${label}1·Restricted1`);
      expect(button.querySelectorAll('svg')).toHaveLength(2);
      expect(api.getDetail).toHaveBeenCalledTimes(1);
    },
  );

  it('updates from the Run feed alone, follows the focused chat, and keeps the last result available', async () => {
    const store = nodeStore({ n1: node('n1'), n2: node('n2') });
    const resource = delegatedRun();
    let snapshot = resource.value;
    const events: AgentRunEventV1[] = [];
    const feeds: Array<Parameters<AgentDomainApi['subscribe']>[1]> = [];
    const api: AgentDomainApi = {
      subscribe: vi.fn((_ws, options) => { feeds.push(options); return () => {}; }),
      listRuns: vi.fn(async () => [{ ...resource, value: { ...resource.value, id: 'foreign', workspaceId: 'elsewhere', title: 'Wrong workspace' } }]),
      getDetail: vi.fn(async () => ({ backendConnectionId: 'local', value: { run: snapshot, events: [...events], interactions: [], attempts: [], delegation: null } })),
      getEvents: vi.fn(async () => []),
      cancelRun: vi.fn(),
    };
    const ui = (showDrawer: boolean, page: 'dashboard' | 'map' = 'dashboard') => (
      <PrefsProvider><ChatNodeStoreContext.Provider value={store.value}><AgentDomainProvider api={api}>
        <TerminalTopbar page={page} onNav={() => {}} sidebarCollapsed onToggleSidebar={() => {}} navigation={navigation} />
        {showDrawer && <BackgroundWorkDrawer open onClose={() => {}} motion="instant" request={{ nodeId: 'n1' }} requestSeq={1} />}
      </AgentDomainProvider></ChatNodeStoreContext.Provider></PrefsProvider>
    );
    // Map has no pane captions: the button speaks for the panes there.
    const view = render(ui(false, 'map'));
    const send = async (seq: number, type: AgentRunEventType, payload: AgentRunEventV1['payload']) => {
      const event = { version: 1 as const, runId: 'r1', seq, type, attemptId: null, payload, createdAt: 20 + seq };
      events.push(event);
      await act(async () => { await feeds[0].onEnvelope({ version: 1, event: 'agent_run_event', runId: 'r1', seq, eventData: event, gapAfterSeq: null, emittedAt: event.createdAt }); });
    };
    const button = () => screen.queryByTestId('topbar-background-work');
    // n1's caption badge states its Run as the button does (it counted no Runs before).
    const caption = () => view.container.querySelector('[data-pane-caption-id="n1"] [data-testid="pane-background-work-badge"]');
    await act(async () => feeds[0].onOpen?.());
    expect(button()).toBeNull();
    await send(0, AgentRunEventType.RunStatusChanged, { from: null, to: 'queued' });
    expect(button()?.getAttribute('aria-label')).toBe('Background work · Queued 1');
    view.rerender(ui(true, 'map'));
    const listed = () => screen.getByTestId('background-work-row');
    expect(listed().textContent).toContain('Fixture review');
    expect(listed().dataset.state).toBe('running');
    await send(1, AgentRunEventType.RunStatusChanged, { from: 'queued', to: 'preparing' });
    await send(2, AgentRunEventType.RunStatusChanged, { from: 'preparing', to: 'running' });
    view.rerender(ui(true));
    expect(caption()?.getAttribute('aria-label')).toBe('Background work · Running 1');
    expect(caption()?.textContent).toBe('1');
    // On Dashboard the captions state each pane's work: no top-bar button.
    expect(button()).toBeNull();
    view.rerender(ui(true, 'map'));
    expect(button()?.textContent).toBe('Running1');
    await send(3, AgentRunEventType.InteractionRequested, { interactionId: 'p', kind: 'permission' });
    expect(button()?.getAttribute('aria-label')).toBe('Background work · Waiting 1');
    // Its approval goes to its parent, so it is no card for the person.
    expect(listed().dataset.state).toBe('running');
    expect(screen.queryByTestId('background-work-card')).toBeNull();
    expect(screen.queryByText(/Waiting for parent approval/)).toBeNull();
    await send(4, AgentRunEventType.InteractionResolved, { interactionId: 'p', status: 'resolved' });
    await send(5, AgentRunEventType.PermissionDenied, { version: 1, tool: 'Write', reason: 'Outside the worktree.' });
    expect(button()?.getAttribute('aria-label')).toBe('Background work · Running 1 · Restricted 1 · Write · Outside the worktree.');
    view.rerender(ui(true));
    expect(caption()?.getAttribute('aria-label')).toBe('Background work · Running 1 · Restricted 1 · Write · Outside the worktree.');
    expect(caption()?.textContent).toBe('1·1');
    view.rerender(ui(true, 'map'));
    act(() => listed().click());
    expect(screen.getByTestId('background-work-restricted').textContent).toContain('Outside the worktree.');
    expect(screen.queryByRole('button', { name: /^(Allow|Deny)$/ })).toBeNull();
    act(() => screen.getByRole('button', { name: 'Back to All' }).click());
    await send(6, AgentRunEventType.InteractionRequested, { interactionId: 'i', kind: 'user_input' });
    expect(button()?.getAttribute('aria-label')).toContain('Needs you 1 · Restricted 1');
    expect(screen.getByTestId('background-work-card').dataset.reason).toBe('asks');
    const scrollIntoView = Element.prototype.scrollIntoView;
    try {
      Element.prototype.scrollIntoView = vi.fn(); // jsdom does not lay out the selected tab.
      panes.tabPanes = ['n1', 'n2'];
      panes.focusedPane = 'n2';
      view.rerender(ui(false));
      // Tabs show n2 alone: the button states n2's work, and n1's Run is not on screen.
      expect(button()).toBeNull();
      // Map shows no conversation: the button speaks for the open panes.
      view.rerender(ui(false, 'map'));
      expect(button()?.getAttribute('aria-label')).toContain('Needs you 1 · Restricted 1 · title-n1');
      const opened = vi.fn();
      window.addEventListener('michi:open-background-work', opened, { once: true });
      act(() => button()!.click());
      expect((opened.mock.calls[0][0] as CustomEvent).detail.nodeId).toBe('n1');
      // The foreign Run's own workspace is held live too; this one keeps its one feed.
      expect(vi.mocked(api.subscribe).mock.calls.map(([workspaceId]) => workspaceId)).toEqual(['ws', 'elsewhere']);
      await send(7, AgentRunEventType.InteractionResolved, { interactionId: 'i', status: 'resolved' });
      snapshot = { ...resource.value, status: AgentRunStatus.Completed, latestEventSeq: 8, completedAt: 28,
        resultBundle: { version: 1, status: 'completed', source: 'submitted', artifacts: [], resourceMutations: [], externalActions: [],
          handoff: { conclusion: 'Checked the fixtures.', artifactsOrChanges: '', unresolvedIssues: '' },
          permissionDenial: { tool: 'Write', reason: 'Read-only workspace.' } } };
      await send(8, AgentRunEventType.RunStatusChanged, { from: 'running', to: 'completed' });
      expect(button()?.getAttribute('aria-label')).toBe('Background work · Done 1 · Restricted 1 · title-n1 · Write · Read-only workspace.');
      panes.focusedPane = 'n1';
      view.rerender(ui(true));
      expect(button()?.getAttribute('aria-label')).toBe('Background work · Done 1 · Restricted 1 · Write · Read-only workspace.');
      // It finished before the drawer opened: it is behind the done line.
      expect(screen.queryByTestId('background-work-row')).toBeNull();
      act(() => screen.getByTestId('background-work-done').click());
      expect(listed().dataset.state).toBe('done');
      expect(screen.queryByText('Wrong workspace')).toBeNull();
    } finally {
      if (scrollIntoView) Element.prototype.scrollIntoView = scrollIntoView;
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      panes.focusedPane = 'n1';
      panes.tabPanes = undefined;
    }
  });

  function mount(nodes: Record<string, ChatNodeState>, page: 'dashboard' | 'map' = 'map') {
    const store = nodeStore(nodes);
    const handlers: Array<Parameters<WorkflowDomainApi['subscribe']>[1]> = [];
    const api: WorkflowDomainApi = {
      get: vi.fn(), act: vi.fn(), answer: vi.fn(),
      subscribe: vi.fn((_workspaceId, options) => { handlers.push(options); return () => {}; }),
    };
    const view = render(
      <PrefsProvider>
        <ChatNodeStoreContext.Provider value={store.value}>
          <WorkflowDomainProvider api={api}>
            <Subscribe />
            <TerminalTopbar page={page} onNav={() => {}} sidebarCollapsed={false} onToggleSidebar={() => {}} navigation={navigation} />
          </WorkflowDomainProvider>
        </ChatNodeStoreContext.Provider>
      </PrefsProvider>,
    );
    const button = () => view.container.querySelector<HTMLElement>('[data-testid="topbar-background-work"]');
    return { store, handlers, button };
  }

  it("speaks for the focused conversation's crew: running, waiting for approval, then finished", () => {
    const crew = (status: SubagentInfo['status'], outcome?: SubagentInfo['outcome']) =>
      ['a', 'b', 'c'].map((sessionId) => subagent({ sessionId, status, ...(outcome ? { outcome } : {}) }));
    const { store, button } = mount({ n1: node('n1', { status: 'streaming' }, crew('working')), n2: node('n2'), n3: node('n3') });
    expect(button()?.dataset.state).toBe('running');
    expect(button()?.textContent).toBe('3');
    expect(button()?.getAttribute('aria-label')).toBe('3 subagents running. Show background work');

    // A subagent's approval is shown in the parent's chat.
    act(() => store.set({ ...store.value.getNodes(), n1: node('n1', {
      status: 'streaming', pendingPermission: { requestId: 1, title: 'Running: ls (subagent probe)', options: [] },
    }, crew('working')) }));
    expect(button()?.dataset.state).toBe('waiting');
    expect(button()?.getAttribute('aria-label')).toBe('3 subagents running · waiting for your approval. Show background work');

    // The turn ended: what it started stays listed, muted.
    act(() => store.set({ ...store.value.getNodes(), n1: node('n1', {}, crew('terminated', 'completed')) }));
    expect(button()?.dataset.state).toBe('done');
    expect(button()?.textContent).toBe('3');
    expect(button()?.getAttribute('aria-label')).toBe('3 background items finished. Show background work');

    const opened: unknown[] = [];
    const listener = (event: Event) => opened.push((event as CustomEvent).detail);
    window.addEventListener('michi:open-background-work', listener);
    act(() => button()!.click());
    window.removeEventListener('michi:open-background-work', listener);
    expect(opened).toEqual([{ nodeId: 'n1' }]);
  });

  it('is not shown over Dashboard pane captions, which state each pane themselves', () => {
    const store = nodeStore({ n1: node('n1', { status: 'streaming' }, [subagent({ sessionId: 'a' })]), n2: node('n2'), n3: node('n3') });
    const api: WorkflowDomainApi = { get: vi.fn(), act: vi.fn(), answer: vi.fn(), subscribe: vi.fn(() => () => {}) };
    const ui = (page: 'dashboard' | 'map') => (
      <PrefsProvider><ChatNodeStoreContext.Provider value={store.value}><WorkflowDomainProvider api={api}>
        <TerminalTopbar page={page} onNav={() => {}} sidebarCollapsed={false} onToggleSidebar={() => {}} navigation={navigation} />
      </WorkflowDomainProvider></ChatNodeStoreContext.Provider></PrefsProvider>
    );
    const view = render(ui('dashboard'));
    const button = () => view.container.querySelector('[data-testid="topbar-background-work"]');
    expect(view.container.querySelector('[data-pane-caption-id="n1"] [data-testid="pane-background-work-badge"]')?.textContent).toBe('1');
    expect(button()).toBeNull();
    view.rerender(ui('map'));
    expect(button()?.getAttribute('aria-label')).toBe('1 subagent running. Show background work');
  });

  it('falls back to another open conversation with running work, and hides when there is none', () => {
    const { store, handlers, button } = mount({ n1: node('n1'), n2: node('n2'), n3: node('n3') });
    expect(button()).toBeNull();
    act(() => handlers[0].onRun(run({ id: 'wf', nodeId: 'n3' })));
    expect(button()?.getAttribute('aria-label')).toBe('1 workflow running. Show background work');
    act(() => handlers[0].onRun(run({ id: 'wf', nodeId: 'n3', status: 'completed', actions: [], revision: 2 })));
    // n3 is not focused and nothing of it runs any more.
    expect(button()).toBeNull();
    act(() => store.set({ ...store.value.getNodes(), d1: node('d1', { kind: 'digest', status: 'streaming' }, [subagent({ sessionId: 'x' })]) }));
    expect(button()).toBeNull();
  });

  it('on a phone, speaks for the conversation on screen only, so another pane\'s commands do not make it come and go', () => {
    panes.phone = true;
    try {
      const { handlers, button } = mount({ n1: node('n1'), n2: node('n2'), n3: node('n3') }, 'dashboard');
      const command = { taskId: 't', kind: 'shell' as const, description: 'Run t', status: 'running' as const, startedAt: 1, live: true };
      // The screen shows n1; n2 runs a command, then another.
      act(() => handlers[0].onBackgroundTasks?.({ snapshot: true, nodes: { n2: [command] } }));
      expect(button()).toBeNull();
      act(() => handlers[0].onBackgroundTasks?.({ snapshot: true, nodes: { n2: [{ ...command, status: 'completed', endedAt: 2 }] } }));
      expect(button()).toBeNull();
      // n1's own command lights it.
      act(() => handlers[0].onBackgroundTasks?.({ snapshot: true, nodes: { n1: [command] } }));
      expect(button()?.dataset.state).toBe('running');
    } finally {
      panes.phone = false;
    }
  });
});
