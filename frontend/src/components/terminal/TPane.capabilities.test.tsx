/**
 * A pane given capabilities (paneCapabilities.ts): a Bot's conversation in
 * Bot mode. Its model, agent and permission switchers are left out and
 * Branch is offered only from selected text (owner decisions D1, D7), while
 * the conversation itself, sending included, stays an ordinary chat's even
 * outside the pane grid (`embedded`).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, fireEvent, act, screen } from '@testing-library/react';
import TPane from './TPane';
import { BOT_MAIN_CAPABILITIES, BOT_PANE_CAPABILITIES } from './paneCapabilities';
import type { ChatNodeState } from '../../state/chatTypes';

if (typeof CSS === 'undefined') (globalThis as any).CSS = {};
if (!(CSS as any).highlights) (CSS as any).highlights = new Map();

const mockNode: ChatNodeState = {
  nodeId: 'n1', chatId: null, projectId: 'p1', kind: 'chat', runtimeId: 'kiro',
  title: 't', messages: [], followUps: [], status: 'idle',
};

const mockProject = {
  id: 'p1', name: 'P', cwd: '/tmp/p1', chatIds: ['n1'], edges: [],
  trees: [{ id: 'tr1', rootNodeId: 'n1', createdAt: 0, lastActiveAt: 0 }],
  activeTreeId: 'tr1', artifacts: [], createdAt: 0,
};

const sendMessageFn = vi.fn();
const createChildChatFn = vi.fn((..._args: unknown[]) => Promise.resolve());
const fanoutBranchesFn = vi.fn((..._args: unknown[]) => Promise.resolve());
const focusPaneFn = vi.fn();

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  const actions = () => ({
    createContext: () => {}, focusPane: focusPaneFn, closePane: () => {}, reorderPane: () => {},
    sendMessage: sendMessageFn, retryLastTurn: () => {}, cancelStream: () => {},
    createChildChat: createChildChatFn, fanoutBranches: fanoutBranchesFn,
    setFocusedNodeId: () => {}, switchAgent: () => Promise.resolve(),
    resolvePermission: () => {},
    addPendingComment: () => {}, removePendingComment: () => {}, clearPendingComments: () => {},
    queueMessage: () => {}, steerMessage: () => Promise.resolve(true), dequeueMessage: () => {},
    setComposerDraft: () => {}, deleteContext: () => {}, setChatPermissionMode: () => {},
  });
  const projects = () => ({
    activeProject: mockProject, projects: [mockProject], availableModes: [{ id: 'dev', name: 'dev' }],
    agentStatus: null, refreshAgentStatus: () => {},
  });
  const panes = () => ({ focusedPane: 'n1', openPanes: ['n1'], focusNonce: 0, paneItems: {}, viewMode: 'single' as const });
  return {
    ...actual,
    useChatStore: () => ({ ...projects(), ...panes(), ...actions() }),
    useChatActions: () => actions(),
    useOptionalChatActions: () => actions(),
    useChatProjects: () => projects(),
    useChatPanes: () => panes(),
    useStructuralSelector: (selector: (nodes: Record<string, ChatNodeState>) => unknown) => selector({ n1: mockNode }),
    useChatNodesSnapshot: () => ({ n1: mockNode }),
    useChatNode: () => mockNode,
    chatLabel: () => '',
  };
});

vi.mock('../../state/prefs', async () => ({
  ...await vi.importActual<any>('../../state/prefs'),
  usePrefs: () => ({ prefs: { fontFamily: 'sans', showThoughts: false, terminalPalette: 'michi', terminalDensity: 'compact',
    focusDim: 0, quoteMaxLines: 2, permissionMode: 'ask', globalPermissions: false } }),
}));

// What the pane hands its parts, read by the tests.
const seen = vi.hoisted(() => ({ selection: null as any, list: null as any, editor: null as any, toolbar: null as any }));
// The real toolbar, noting whether the pane asked it for the agent chip (which needs a runtime with agents to show).
vi.mock('./PaneComposerToolbarLeft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./PaneComposerToolbarLeft')>();
  return {
    ...actual,
    PaneComposerToolbarLeft: (props: React.ComponentProps<typeof actual.PaneComposerToolbarLeft>) => {
      seen.toolbar = props;
      return <actual.PaneComposerToolbarLeft {...props} />;
    },
  };
});
vi.mock('../MentionEditor', () => ({
  default: React.forwardRef(function MentionEditorStub(props: any, ref: any) {
    React.useImperativeHandle(ref, () => ({ focus: () => {}, editor: null }));
    seen.editor = props;
    return (
      <>
        <textarea data-testid="composer-editor" value={props.value}
          onChange={(event) => props.onChange({ value: event.target.value, mentions: [] })} />
        <button type="button" data-testid="editor-submit" onClick={() => props.onSubmit?.({ branch: false })}>submit</button>
        <button type="button" data-testid="editor-branch" onClick={() => props.onSubmit?.({ branch: true })}>branch</button>
      </>
    );
  }),
}));
vi.mock('../SelectionActions', () => ({ default: (props: any) => { seen.selection = props; return null; } }));
vi.mock('./PaneMessageList', () => ({ PaneMessageList: (props: any) => { seen.list = props; return <div data-testid="messages" />; } }));
vi.mock('./PaneFind', () => ({ default: () => null }));
vi.mock('./PermissionBanner', () => ({ default: () => null }));
vi.mock('../ContextMenu', () => ({ default: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  seen.selection = seen.list = seen.editor = seen.toolbar = null;
});

async function type(text: string) {
  const editor = await screen.findByTestId('composer-editor');
  await act(async () => { fireEvent.change(editor, { target: { value: text } }); });
}
const press = async (testId: string) => { await act(async () => { fireEvent.click(screen.getByTestId(testId)); }); };

const switchers = () => ({
  permission: !!screen.queryByRole('button', { name: /^Permissions:/ }),
  model: !!screen.queryByRole('button', { name: /^Model( settings)?:/ }),
  agent: seen.toolbar.enableAgentChip as boolean,
});

describe('TPane capabilities', () => {
  it('shows every switcher and every Branch in an ordinary pane, as before', async () => {
    render(<TPane nodeId="n1" />);
    await type('look at this');
    expect(switchers()).toEqual({ permission: true, model: true, agent: true });
    expect(screen.getByRole('button', { name: /^Branch \(/ })).toBeTruthy();
    expect(seen.list.onBranchFromMessage).toBeTypeOf('function');
    expect(seen.list.onBranchFollowUp).toBeTypeOf('function');
    expect(seen.list.messageTimes).toBeUndefined();
    expect(seen.list.usage).toBeUndefined();
    expect(seen.selection.branchAs).toBe('branch');
    // The editor gets the pane's agents for its /agent menu (none on this runtime here).
    expect(seen.editor.availableModes).toEqual([]);
    expect(document.querySelector('[data-pane-transcript-header]')).toBeNull();
  });

  it('leaves out the model, agent and permission switchers of a Bot conversation and keeps the composer', async () => {
    render(<TPane nodeId="n1" embedded capabilities={BOT_PANE_CAPABILITIES} />);
    await type('look at this');
    expect(switchers()).toEqual({ permission: false, model: false, agent: false });
    expect(seen.list.messageTimes).toBe('between');
    expect(seen.list.usage).toBe('hidden');
    expect(seen.editor.availableModes).toBeUndefined();
    // Still an ordinary chat's composer: attachments and mentions, and Send.
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mention a chat or artifact' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send (Enter)' })).toBeTruthy();
  });

  it('sends in the conversation, asking for no runtime or model of its own', async () => {
    render(<TPane nodeId="n1" embedded capabilities={BOT_PANE_CAPABILITIES} />);
    await type('fix the phone keyboard');
    await press('editor-submit');
    expect(sendMessageFn).toHaveBeenCalledTimes(1);
    const [nodeId, text, meta] = sendMessageFn.mock.calls[0];
    expect([nodeId, text]).toEqual(['n1', 'fix the phone keyboard']);
    expect(meta).not.toHaveProperty('runtimeId');
    expect(meta).not.toHaveProperty('modelId');
    expect(meta).not.toHaveProperty('manualModelSelection');
    // Embedded: sending never opens or focuses the node as a Dashboard pane.
    expect(focusPaneFn).not.toHaveBeenCalled();
  });

  it('names the runtime in an ordinary pane’s send, as before', async () => {
    render(<TPane nodeId="n1" />);
    await type('fix the phone keyboard');
    await press('editor-submit');
    expect(sendMessageFn.mock.calls[0][2]).toHaveProperty('runtimeId');
  });

  it('offers Branch only from selected text (D7): no composer Branch, shortcut, /branch, /fan, message or follow-up Branch', async () => {
    render(<TPane nodeId="n1" embedded capabilities={BOT_PANE_CAPABILITIES} />);
    await type('look at this');
    expect(screen.queryByRole('button', { name: /^Branch \(/ })).toBeNull();
    expect(seen.list.onBranchFromMessage).toBeUndefined();
    expect(seen.list.onBranchFollowUp).toBeUndefined();
    // The selection toolbar still branches, in this conversation's own thread.
    expect(seen.selection.branchAs).toBe('branch');
    act(() => { seen.selection.onBranch('quoted words', 'quoted words', 'm1'); });
    expect(createChildChatFn).toHaveBeenCalledTimes(1);
    expect(createChildChatFn.mock.calls[0][0]).toBe('n1');
    expect(createChildChatFn.mock.calls[0][3]).toEqual({ anchorMessageId: 'm1', focus: false });
    createChildChatFn.mockClear();

    // The composer's Branch shortcut, and the commands that branch, send in place.
    await press('editor-branch');
    await type('/branch try another way');
    await press('editor-submit');
    await type('/fan auth; billing');
    await press('editor-submit');
    expect(createChildChatFn).not.toHaveBeenCalled();
    expect(fanoutBranchesFn).not.toHaveBeenCalled();
    // (`/branch` is taken off the words, as in any conversation that does not branch.)
    expect(sendMessageFn.mock.calls.map((call) => call[1])).toEqual(['look at this', 'try another way', '/fan auth; billing']);
  });

  it('branches from the composer in an ordinary pane, as before', async () => {
    render(<TPane nodeId="n1" />);
    await type('look at this');
    await press('editor-branch');
    expect(createChildChatFn).toHaveBeenCalledTimes(1);
    expect(sendMessageFn).not.toHaveBeenCalled();
  });

  it('treats an embedded pane without capabilities as the assistant’s, as before: no branches, a locked model', async () => {
    render(<TPane nodeId="n1" embedded />);
    await type('look at this');
    expect(seen.selection.branchAs).toBe('new-chat');
    expect(screen.queryByRole('button', { name: /^Branch \(/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Model:/ })).toBeTruthy();
  });

  it('shows the transcript header above the messages, inside the scrolling transcript', async () => {
    render(<TPane nodeId="n1" embedded capabilities={BOT_PANE_CAPABILITIES} transcriptHeader={<div>Steps go here</div>} contentMaxWidth={640} />);
    const messages = await screen.findByTestId('messages');
    const header = screen.getByText('Steps go here').closest<HTMLElement>('[data-pane-transcript-header]')!;
    expect(header.parentElement).toBe(messages.parentElement);
    expect(header.parentElement!.classList.contains('terminal-pane__transcript')).toBe(true);
    expect(header.compareDocumentPosition(messages) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // It takes the content column's width, as the messages do.
    expect(header.style.maxWidth).toBe('640px');
  });

  it('keeps a Bot’s talk at its end while a card there grows after the reply, until the reader scrolls up', async () => {
    const watchers = new Set<(entries: unknown[]) => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly changed: (entries: unknown[]) => void) { watchers.add(changed); }
      observe() {}
      unobserve() {}
      disconnect() { watchers.delete(this.changed); }
    });
    mockNode.messages = [
      { id: 'u', role: 'user', text: 'Add divide', toolCalls: [], createdAt: 1 }, { id: 'a', role: 'assistant', text: 'Started.', toolCalls: [], createdAt: 2 },
    ] as unknown as ChatNodeState['messages'];
    const grow = async (view: HTMLElement, height: number) => {
      Object.defineProperty(view, 'scrollHeight', { configurable: true, value: height });
      await act(async () => { for (const changed of [...watchers]) changed([]); });
      return view.scrollTop;
    };
    try {
      render(<TPane nodeId="n1" embedded capabilities={BOT_MAIN_CAPABILITIES} />);
      const view = (await screen.findByTestId('messages')).closest<HTMLElement>('.terminal-pane__transcript')!;
      Object.defineProperty(view, 'clientHeight', { configurable: true, value: 500 });
      await grow(view, 1000);
      // The pane has placed itself by now; only the talk's own following is left.
      await act(() => new Promise((resolve) => { setTimeout(resolve, 1500); }));
      expect(await grow(view, 1200)).toBe(700);
      fireEvent.wheel(view, { deltaY: -300 });
      view.scrollTop = 400;
      fireEvent.scroll(view);
      expect(await grow(view, 1400)).toBe(400);
    } finally {
      vi.unstubAllGlobals();
      mockNode.messages = [];
    }
  });
});
