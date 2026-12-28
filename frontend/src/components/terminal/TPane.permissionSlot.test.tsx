/**
 * The permission banner takes the composer's place in one slot: the outgoing
 * side fades (and stops being live at once), then the incoming one comes in.
 * The transcript's bottom clearance follows what is mounted, so it does not
 * drop while the composer is still fading out.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type WorkflowApprovalDto, type WorkflowRunDtoV1 } from 'michi-shared';
import TPane from './TPane';
import { glideToTail } from './sendScroll';
import type { ChatNodeState, PermissionRequest } from '../../state/chatTypes';
import * as agentDomain from '../../state/agentDomain';
import { agentResourceKey } from '../../state/agentIdentity';
import { useOptionalWorkflowDomain, WorkflowDomainProvider, type WorkflowDomainApi } from '../../state/workflowDomain';
import { respondAgentRunInteraction } from '../../services/api';

vi.mock('../../services/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/api')>(),
  respondAgentRunInteraction: vi.fn(async () => undefined),
}));

if (typeof CSS === 'undefined') {
  (globalThis as any).CSS = {};
}
if (!(CSS as any).highlights) {
  (CSS as any).highlights = new Map();
}

const store = vi.hoisted(() => {
  let node: any = null;
  const listeners = new Set<() => void>();
  return {
    get: () => node,
    set: (next: any) => {
      node = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
});

// Lets a test stand in for the browser: something in the commit that swaps
// the leaving banner for the composer reads layout and scrollTop is clamped.
const swapHooks = vi.hoisted(() => ({ bannerRemoved: undefined as undefined | (() => void) }));
vi.mock('./PermissionBanner', async () => {
  const ReactActual = await vi.importActual<typeof import('react')>('react');
  const actual = await vi.importActual<typeof import('./PermissionBanner')>('./PermissionBanner');
  function PermissionBannerProbe(props: React.ComponentProps<typeof actual.default>) {
    ReactActual.useLayoutEffect(() => () => swapHooks.bannerRemoved?.(), []);
    return ReactActual.createElement(actual.default, props);
  }
  return { default: PermissionBannerProbe };
});

const baseNode: ChatNodeState = {
  nodeId: 'n1', chatId: null, projectId: 'p1', kind: 'chat',
  title: 't', messages: [], followUps: [], status: 'streaming',
};
const permission: PermissionRequest = {
  requestId: 7,
  title: 'Run npm test?',
  options: [
    { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
    { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
  ],
};
store.set(baseNode);

const mockProject = {
  id: 'p1', name: 'P', cwd: '/tmp/p1', chatIds: ['n1'], edges: [],
  trees: [{ id: 'tr1', rootNodeId: 'n1', createdAt: 0, lastActiveAt: 0 }],
  activeTreeId: 'tr1', artifacts: [], createdAt: 0,
};

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  const ReactActual = await vi.importActual<typeof import('react')>('react');
  const useNode = () => ReactActual.useSyncExternalStore(store.subscribe, store.get);
  const actions = () => ({
    createContext: () => {},
    focusPane: () => {},
    closePane: () => {},
    reorderPane: () => {},
    sendMessage: () => {},
    retryLastTurn: () => {},
    cancelStream: () => {},
    createChildChat: () => Promise.resolve(),
    fanoutBranches: () => Promise.resolve(),
    setFocusedNodeId: () => {},
    switchAgent: () => Promise.resolve(),
    resolvePermission: () => store.set({ ...store.get(), pendingPermission: null }),
    addPendingComment: () => {},
    removePendingComment: () => {},
    clearPendingComments: () => {},
    queueMessage: () => {},
    steerMessage: async () => false,
    dequeueMessage: () => {},
    setComposerDraft: () => {},
    deleteContext: () => {},
  });
  const projects = () => ({
    activeProject: mockProject,
    availableModes: [],
    agentStatus: null,
    refreshAgentStatus: () => {},
  });
  const panes = () => ({
    focusedPane: 'n1',
    openPanes: ['n1'],
    focusNonce: 0,
    paneItems: {},
    viewMode: 'single' as const,
  });
  return {
    ...actual,
    useChatStore: () => ({ ...projects(), ...panes(), ...actions() }),
    useChatActions: () => actions(),
    useChatProjects: () => projects(),
    useChatPanes: () => panes(),
    useStructuralSelector: (selector: (nodes: Record<string, ChatNodeState>) => unknown) =>
      selector({ n1: useNode() }),
    useChatNodesSnapshot: () => ({ n1: store.get() }),
    useChatNode: () => useNode(),
    chatLabel: () => '',
  };
});

vi.mock('../../state/prefs', async () => {
  const actual = await vi.importActual<any>('../../state/prefs');
  return {
    ...actual,
    usePrefs: () => ({
      prefs: {
        fontFamily: 'sans', showThoughts: false, terminalPalette: 'michi',
        terminalDensity: 'compact', focusDim: 0, quoteMaxLines: 2,
      },
    }),
  };
});

vi.mock('../SelectionActions', () => ({ default: () => null }));
vi.mock('../MentionEditor', () => ({
  default: React.forwardRef((_props: any, ref: any) => {
    const field = React.useRef<HTMLTextAreaElement>(null);
    React.useImperativeHandle(ref, () => ({ editor: { commands: { focus: () => field.current?.focus() } } }));
    return <textarea ref={field} data-testid="composer" />;
  }),
}));
vi.mock('./PaneFind', () => ({ default: () => null }));
vi.mock('./sendScroll', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sendScroll')>();
  return { ...actual, glideToTail: vi.fn(actual.glideToTail) };
});
vi.mock('../ContextMenu', () => ({ default: () => null }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <span>{text}</span> }));

const transcript = () => document.querySelector('.terminal-pane__transcript') as HTMLElement;
const composerCard = () => document.querySelector('.terminal-composer') as HTMLElement | null;
const banner = () => screen.queryByRole('group', { name: 'Permission request' });

describe('TPane bottom slot: permission banner ↔ composer', () => {
  it('fades the composer out before the banner comes in, and back again', async () => {
    store.set(baseNode);
    render(<TPane nodeId="n1" />);
    await screen.findByTestId('composer');
    // The floating composer's clearance: its height (96 before a measurement)
    // + 40. The banner, in the flow, leaves 12.
    const clearance = transcript().style.paddingBottom;
    expect(clearance).toMatch(/^calc\(136px \+ var\(/);

    act(() => store.set({ ...baseNode, pendingPermission: permission }));
    // The composer is on its way out: still drawn, no longer live, and the
    // transcript keeps its clearance until it has gone.
    const ghost = composerCard()!.parentElement!;
    expect(ghost.hasAttribute('inert')).toBe(true);
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(transcript().style.paddingBottom).toBe(clearance);
    expect(banner()).toBeNull();

    await waitFor(() => expect(banner()).toBeTruthy());
    expect(composerCard()).toBeNull();
    expect(transcript().style.paddingBottom).toMatch(/^calc\(12px \+ var\(/);
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy();

    act(() => store.set({ ...baseNode, pendingPermission: null }));
    // The answered banner can no longer be answered while it leaves.
    const leaving = document.querySelector('[aria-label="Permission request"]')!.parentElement!;
    expect(leaving.hasAttribute('inert')).toBe(true);
    expect(banner()).toBeNull();

    await waitFor(() => expect(composerCard()).toBeTruthy());
    expect(document.querySelector('[aria-label="Permission request"]')).toBeNull();
    expect(transcript().style.paddingBottom).toBe(clearance);
    expect(composerCard()!.parentElement!.hasAttribute('inert')).toBe(false);
  });

  it('focuses the composer once it is back when the turn ends as its request is withdrawn', async () => {
    store.set({ ...baseNode, pendingPermission: permission });
    render(<TPane nodeId="n1" />);
    expect(composerCard()).toBeNull();
    act(() => store.set({ ...baseNode, status: 'idle', pendingPermission: null }));
    const field = await screen.findByTestId('composer');
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it('holds the 12px clearance while a request pending at mount leaves, even if the node arrived late', async () => {
    store.set(undefined);
    const view = render(<TPane nodeId="n1" />);
    act(() => store.set({ ...baseNode, pendingPermission: permission }));
    expect(banner()).toBeTruthy();
    expect(transcript().style.paddingBottom).toMatch(/^calc\(12px \+ var\(/);
    act(() => store.set({ ...baseNode, pendingPermission: null }));
    // The banner is leaving; the composer is not back yet.
    expect(composerCard()).toBeNull();
    expect(transcript().style.paddingBottom).toMatch(/^calc\(12px \+ var\(/);
    await waitFor(() => expect(composerCard()).toBeTruthy());
    expect(transcript().style.paddingBottom).toMatch(/^calc\(136px \+ var\(/);
    view.unmount();
  });

  it('puts the transcript back where it sat from its end when the composer returns', async () => {
    store.set({ ...baseNode, pendingPermission: permission });
    const view = render(<TPane nodeId="n1" />);
    const el = transcript();
    // Content 900px; the banner (108px, the composer's room) shortens the viewport.
    let bannerGone = false;
    let top = 0;
    const padding = () => Number(/^calc\((\d+)px/.exec(el.style.paddingBottom)?.[1] ?? 0);
    const scrollHeight = () => 900 + padding();
    const clientHeight = () => (bannerGone ? 508 : 400);
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: scrollHeight });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: clientHeight });
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    top = scrollHeight() - clientHeight() - 40; // 40px above the end
    swapHooks.bannerRemoved = () => {
      // The banner is out and the clearance is still 12px: a layout read now
      // clamps scrollTop to the taller, less padded transcript.
      bannerGone = true;
      top = Math.min(top, scrollHeight() - clientHeight());
    };
    try {
      act(() => store.set({ ...baseNode, pendingPermission: null }));
      await waitFor(() => expect(composerCard()).toBeTruthy());
      expect(el.style.paddingBottom).toMatch(/^calc\(136px \+ var\(/);
      expect(scrollHeight() - clientHeight() - top).toBe(40);
    } finally {
      swapHooks.bannerRemoved = undefined;
      view.unmount();
    }
  });

  it('shows a request that is already pending as it is, without the composer', async () => {
    store.set({ ...baseNode, pendingPermission: permission });
    render(<TPane nodeId="n1" />);
    expect(banner()).toBeTruthy();
    expect(composerCard()).toBeNull();
    expect(transcript().style.paddingBottom).toMatch(/^calc\(12px \+ var\(/);
    const slot = banner()!.parentElement as HTMLElement;
    expect(slot.style.opacity).not.toBe('0');
  });
});

describe('TPane bottom slot: what its Agent Runs and workflows wait for', () => {
  const tool = (id: string, title: string, requestedAt: number): WorkflowApprovalDto => ({
    id, nodeId: 's1', title, detail: `$ ${title}`, requestedAt,
    options: [
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'keep', name: 'Always', kind: 'allow_always' },
    ],
  });
  const workflow = (id: string, approvals: WorkflowApprovalDto[], patch: Partial<WorkflowRunDtoV1> = {}) => ({
    version: 1, id, runtime: 'claude', nativeId: id, workspaceId: 'p1', nodeId: 'n1', parentToolCallId: null, name: 'review-loop',
    status: 'running', nodes: [{ id: 's1', kind: 'agent', title: 'Sonnet 5', status: 'running' }], log: [], actions: [],
    startedAt: 1, updatedAt: 1, revision: 1, approvals, ...patch,
  }) as WorkflowRunDtoV1;

  /** The pane over real workflow state; none of the runs' messages is in its transcript. */
  async function openPane(runs: WorkflowRunDtoV1[], answer = vi.fn<WorkflowDomainApi['answer']>()) {
    const held = new Map(runs.map((run) => [run.id, run]));
    if (!answer.getMockImplementation()) {
      answer.mockImplementation(async (_connection, id, approvalId) => {
        const run = held.get(id)!;
        const next = { ...run, revision: run.revision + 1, approvals: run.approvals?.filter((item) => item.id !== approvalId) };
        held.set(id, next);
        return next;
      });
    }
    let domain: ReturnType<typeof useOptionalWorkflowDomain> = null;
    function Domain() { domain = useOptionalWorkflowDomain(); return null; }
    const api = { get: async (_connection: string, id: string) => held.get(id)!, answer, act: vi.fn(), subscribe: vi.fn() } as unknown as WorkflowDomainApi;
    render(<WorkflowDomainProvider api={api}><Domain /><TPane nodeId="n1" /></WorkflowDomainProvider>);
    const load = (id: string) => act(async () => { await domain!.load({ backendConnectionId: 'local', id }); });
    for (const run of runs) await load(run.id);
    return { answer, push: async (run: WorkflowRunDtoV1) => { held.set(run.id, run); await load(run.id); } };
  }

  /** One Agent Run of the conversation that asks at `createdAt`; answering it lets it go. */
  function askingRun(createdAt: number) {
    const key = agentResourceKey({ backendConnectionId: 'local', id: 'run-1' });
    const value = { id: 'run-1', workspaceId: 'p1', parentNodeId: 'n1', parentRunId: null, workflowRunId: null, invocationMode: AgentRunInvocationMode.Manual,
      status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission, latestEventSeq: 1, createdAt: 1, task: 't', eventsClearedAt: 1, completedAt: null,
      effectiveDefinition: { name: 'exec', runtimeProfile: { version: 1, runtimeId: 'codex', modelId: null } }, resultBundle: null, executionEnvironment: { kind: 'shared_workspace' } };
    const interaction = { version: 1, id: 'i1', runId: 'run-1', attemptId: null, kind: 'permission', status: 'pending', request: { title: 'Agent asks' }, response: null, createdAt, resolvedAt: null };
    const domainOf = (interactions: unknown[]) => ({
      state: { ...agentDomain.initialAgentDomainState, runs: { [key]: { backendConnectionId: 'local', value } }, interactionsByRun: { [key]: interactions } },
      reconcileRun: vi.fn(async () => undefined), dispatch: vi.fn(), cancel: vi.fn(),
    }) as unknown as agentDomain.AgentDomainContextValue;
    const spy = vi.spyOn(agentDomain, 'useOptionalAgentDomain').mockReturnValue(domainOf([interaction]));
    vi.mocked(respondAgentRunInteraction).mockImplementation(async () => { spy.mockReturnValue(domainOf([])); });
  }
  afterEach(() => { vi.restoreAllMocks(); });

  const title = () => banner()?.querySelector('.t-permission-name')?.textContent;
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

  it('asks one at a time: the chat’s own first, then the longest wait of either kind, and the composer after the last', async () => {
    askingRun(20);
    store.set({ ...baseNode, pendingPermission: permission });
    const { answer } = await openPane([workflow('w-late', [tool('a3', 'Third', 30)], { startedAt: 1 }), workflow('w-early', [tool('a1', 'First', 10)], { startedAt: 2 })]);
    expect(title()).toBe('Run npm test?');
    await press('Allow once');
    expect(title()).toBe('First');
    expect(screen.getAllByRole('group', { name: 'Permission request' })).toHaveLength(1);
    screen.getByRole('button', { name: 'Allow once' }).focus();
    await press('Allow once');
    expect(answer).toHaveBeenLastCalledWith('local', 'w-early', 'a1', 'yes');
    expect(title()).toBe('Agent asks');
    await press('Deny');
    expect(respondAgentRunInteraction).toHaveBeenCalledWith(expect.anything(), 'i1', { version: 1, response: { decision: 'deny' } });
    expect(title()).toBe('Third');
    await press('Deny');
    expect(answer).toHaveBeenLastCalledWith('local', 'w-late', 'a3', 'no');
    // The keyboard was on an approval: the composer that comes back has it.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('composer')));
  });

  it('names the workflow and the step, with the command approval’s buttons', async () => {
    store.set(baseNode);
    await openPane([workflow('w', [tool('a', 'npm test', 1)])]);
    await waitFor(() => expect(banner()).toBeTruthy());
    expect(screen.getByTestId('permission-source').textContent).toBe('for Review loop · Sonnet 5');
    expect(banner()!.querySelector('.t-permission-detail')?.textContent).toBe('$ npm test');
    expect(screen.getAllByRole('button').filter((button) => banner()!.contains(button)).map((button) => button.textContent))
      .toEqual(['Allow once', 'Deny', 'Always allow this tool in this chat']);
    expect(composerCard()).toBeNull();
  });

  it('asks a script’s own question with its answers in the script’s order', async () => {
    store.set(baseNode);
    const { answer } = await openPane([workflow('w', [{
      id: 'gate', kind: 'question', nodeId: 'g', title: 'Take draft v3?', requestedAt: 1,
      options: [{ optionId: 'o1', name: 'Take it' }, { optionId: 'o2', name: 'One more round' }, { optionId: 'o3', name: 'Stop', kind: 'reject_once' }],
    }], { runtime: 'michi', scriptPlan: { phase: 'started' } as WorkflowRunDtoV1['scriptPlan'] })]);
    const group = await screen.findByRole('group', { name: 'Answer needed' });
    expect(group.textContent).toContain('Take draft v3? for Review loop');
    expect([...group.querySelectorAll('button')].map((button) => [button.textContent, /ui-btn--(primary|ghost)/.exec(button.className)?.[1]]))
      .toEqual([['Take it', 'primary'], ['One more round', undefined], ['Stop', 'ghost']]);
    await press('One more round');
    expect(answer).toHaveBeenLastCalledWith('local', 'w', 'gate', 'o2');
  });

  it('keeps its buttons busy while the answer is on its way, and says in the bar when it failed', async () => {
    store.set(baseNode);
    let fail!: (error: Error) => void;
    const answer = vi.fn<WorkflowDomainApi['answer']>().mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    await openPane([workflow('w', [tool('a', 'npm test', 1)])], answer);
    await waitFor(() => expect(banner()).toBeTruthy());
    const allow = screen.getByRole('button', { name: 'Allow once' });
    await press('Allow once');
    expect(allow.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Deny' }).getAttribute('aria-disabled')).toBe('true');
    await press('Deny');
    expect(answer).toHaveBeenCalledTimes(1);
    await act(async () => { fail(new Error('offline')); });
    expect(banner()!.querySelector('[role="alert"]')?.textContent).toBe('Couldn’t confirm the answer: offline');
    expect(allow.getAttribute('aria-disabled')).not.toBe('true');
    await press('Allow once');
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('goes by itself when the approval was answered elsewhere', async () => {
    store.set(baseNode);
    const run = workflow('w', [tool('a', 'npm test', 1)]);
    const { answer, push } = await openPane([run]);
    await waitFor(() => expect(banner()).toBeTruthy());
    await push({ ...run, revision: 2, approvals: [] });
    await waitFor(() => expect(composerCard()).toBeTruthy());
    expect(banner()).toBeNull();
    expect(answer).not.toHaveBeenCalled();
  });

  it('asks a session’s request once, however many workflows show it', async () => {
    store.set(baseNode);
    const session = { ...tool('s', 'npm test', 1), nodeId: undefined, scope: 'session' as const };
    const { answer } = await openPane([workflow('w1', [session]), workflow('w2', [session], { startedAt: 2 })]);
    await waitFor(() => expect(banner()).toBeTruthy());
    expect(screen.getByTestId('permission-source').textContent).toBe('from this chat');
    await press('Allow once');
    // The feed has not said yet that the other run let it go.
    expect(banner()).toBeNull();
    expect(answer).toHaveBeenCalledTimes(1);
  });
});

describe('TPane focus when a turn ends', () => {
  const nextFrames = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  async function endTurnWithFocusOn(control: HTMLElement, host: HTMLElement = document.body) {
    store.set(baseNode);
    const view = render(<TPane nodeId="n1" />);
    await screen.findByTestId('composer');
    host.appendChild(control);
    control.focus();
    act(() => store.set({ ...baseNode, status: 'idle' }));
    await nextFrames();
    return view;
  }

  it('leaves the focus on a button in an open dialog', async () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    const button = document.createElement('button');
    const view = await endTurnWithFocusOn(button, dialog);
    expect(document.activeElement).toBe(button);
    view.unmount();
    dialog.remove();
  });

  it('leaves the focus on a select', async () => {
    const select = document.createElement('select');
    const view = await endTurnWithFocusOn(select);
    expect(document.activeElement).toBe(select);
    view.unmount();
    select.remove();
  });

  it('still takes the focus from a button on the page', async () => {
    store.set(baseNode);
    render(<TPane nodeId="n1" />);
    const field = await screen.findByTestId('composer');
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    act(() => store.set({ ...baseNode, status: 'idle' }));
    await waitFor(() => expect(document.activeElement).toBe(field));
    button.remove();
  });
});

describe('TPane composer toolbar width', () => {
  it('compacts a narrow pane\'s toolbar at mount, before any resize is observed', async () => {
    const width = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('terminal-composer__toolbar') ? 300 : width.get!.call(this); },
    });
    // An observer that never reports: only the mount's own measurement counts.
    const Observer = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    try {
      store.set({ ...baseNode, status: 'idle' });
      render(<TPane nodeId="n1" />);
      await screen.findByTestId('composer');
      expect(document.querySelector('.composer-model-trigger')?.getAttribute('data-compact')).toBe('true');
    } finally {
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      globalThis.ResizeObserver = Observer;
    }
  });
});

describe('TPane read-only (a Scheduled-only run)', () => {
  it('has no composer, yet a pending approval can still be answered', async () => {
    store.set(baseNode);
    const view = render(<TPane nodeId="n1" embedded readOnly />);
    expect(composerCard()).toBeNull();
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(transcript().style.paddingBottom).toMatch(/^calc\(12px \+ var\(/);
    act(() => store.set({ ...baseNode, pendingPermission: permission }));
    await waitFor(() => expect(banner()).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy();
    act(() => store.set({ ...baseNode, pendingPermission: null }));
    await waitFor(() => expect(document.querySelector('[aria-label="Permission request"]')).toBeNull());
    expect(composerCard()).toBeNull();
    view.unmount();
  });
});

describe('TPane send scroll', () => {
  const msg = (id: string, role: 'user' | 'assistant', clientKey?: string) => ({
    id, role, text: id, toolCalls: [], blocks: [], createdAt: 1, ...(clientKey ? { clientKey } : {}),
  });

  it('glides a new send into place once, not again when realign-assistant-id renames it', async () => {
    const glide = vi.mocked(glideToTail);
    glide.mockClear();
    const history = [msg('u1', 'user'), msg('a1', 'assistant')];
    store.set({ ...baseNode, messages: history });
    render(<TPane nodeId="n1" />);
    await screen.findByTestId('composer');
    expect(glide).not.toHaveBeenCalled();

    act(() => store.set({ ...baseNode, messages: [...history, msg('u2-local', 'user'), msg('a2-local', 'assistant')] }));
    await waitFor(() => expect(glide).toHaveBeenCalledTimes(1));

    act(() => store.set({
      ...baseNode,
      messages: [...history, msg('u2', 'user', 'u2-local'), msg('a2', 'assistant', 'a2-local')],
    }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(glide).toHaveBeenCalledTimes(1);
  });
});


describe('conversation composer focus', () => {
  const frames = () => act(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  it('focuses a conversation that mounts already selected', async () => {
    store.set({ ...baseNode, status: 'idle' });
    render(<TPane nodeId="n1" />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('composer')));
  });

  it.each(['embedded', 'phone', 'question', 'sidebar', 'typing'])('leaves focus alone when opening with %s', async (kind) => {
    const oldWidth = window.innerWidth;
    if (kind === 'phone') Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const holder = document.createElement(kind === 'typing' ? 'input' : 'button');
    const parent = document.createElement('div');
    if (kind === 'sidebar') parent.className = 'terminal-sidebar';
    parent.append(holder); document.body.append(parent); holder.focus();
    if (kind === 'sidebar') {
      const matches = holder.matches.bind(holder);
      vi.spyOn(holder, 'matches').mockImplementation(selector => selector === '.terminal-sidebar :focus-visible' || matches(selector));
    }
    store.set({ ...baseNode, status: 'idle', ...(kind === 'question' ? { pendingUserInput: { requestId: 1, questions: [], answers: [] } } : {}) });
    const view = render(<TPane nodeId="n1" embedded={kind === 'embedded'} />);
    try {
      await screen.findByTestId('composer');
      await frames();
      expect(document.activeElement).toBe(holder);
    } finally {
      view.unmount(); parent.remove();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: oldWidth });
    }
  });

  it('does not focus a composer or an approval when opening a waiting pane', async () => {
    const holder = document.createElement('button'); document.body.append(holder); holder.focus();
    store.set({ ...baseNode, pendingPermission: permission });
    render(<TPane nodeId="n1" />);
    await frames();
    expect(document.activeElement).toBe(holder);
    holder.remove();
  });

  it.each(['Allow once', 'Deny'])('returns focus through the slot handoff after %s', async (name) => {
    store.set({ ...baseNode, pendingPermission: permission });
    render(<TPane nodeId="n1" />);
    const button = screen.getByRole('button', { name });
    button.focus(); fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('composer')));
  });

  it('leaves another field focused during an approval handoff', async () => {
    store.set({ ...baseNode, pendingPermission: permission });
    render(<TPane nodeId="n1" />);
    const holder = document.createElement('input'); document.body.append(holder); holder.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await screen.findByTestId('composer'); await frames();
    expect(document.activeElement).toBe(holder); holder.remove();
  });
});
