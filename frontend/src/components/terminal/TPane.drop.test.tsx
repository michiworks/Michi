import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, fireEvent, act, screen } from '@testing-library/react';
import TPane from './TPane';
import { BOT_MAIN_CAPABILITIES } from './paneCapabilities';
import { paneFileDropTarget } from './paneFileDropTargets';
import type { ChatNodeState } from '../../state/chatTypes';
import type { MentionRecord } from '../../lib/mentions';

const mockNode: ChatNodeState = {
  nodeId: 'n1', chatId: null, projectId: 'p1', kind: 'chat',
  title: 't', messages: [], followUps: [], status: 'idle',
};

const mockProject = {
  id: 'p1', name: 'P', cwd: '/tmp/p1', chatIds: ['n1'], edges: [],
  trees: [{ id: 'tr1', rootNodeId: 'n1', createdAt: 0, lastActiveAt: 0 }],
  activeTreeId: 'tr1', artifacts: [], createdAt: 0,
};

// The embedded assistant's hidden workspace, beside the shell's active p1.
const assistantProject: typeof mockProject & { system?: 'assistant' } = { ...mockProject, id: 'ws-assistant', cwd: '/data/assistant/.michi', chatIds: [] };

const importUploadFn = vi.hoisted(() => vi.fn());
vi.mock('../../services/api', async () => ({
  ...await vi.importActual<any>('../../services/api'),
  importWorkspaceFileUpload: importUploadFn,
}));

const createContextFn = vi.fn();
const focusPaneFn = vi.fn();
const setComposerDraftFn = vi.fn();
const sendMessageFn = vi.fn();
const queueMessageFn = vi.fn();
const cancelStreamFn = vi.fn();
const steerMessageFn = vi.fn();
const addPendingCommentFn = vi.fn();
let mockCanSteer = false;
let mockAgentStatus: unknown = null;
let mockEditorMentions: MentionRecord[] = [];

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  const actions = () => ({
    createContext: createContextFn,
    focusPane: focusPaneFn,
    closePane: () => {},
    reorderPane: () => {},
    sendMessage: sendMessageFn,
    retryLastTurn: () => {},
    cancelStream: cancelStreamFn,
    createChildChat: () => Promise.resolve(),
    fanoutBranches: () => Promise.resolve(),
    setFocusedNodeId: () => {},
    switchAgent: () => Promise.resolve(),
    resolvePermission: () => {},
    addPendingComment: addPendingCommentFn,
    removePendingComment: () => {},
    clearPendingComments: () => {},
    queueMessage: queueMessageFn,
    steerMessage: steerMessageFn,
    dequeueMessage: () => {},
    setComposerDraft: setComposerDraftFn,
    deleteContext: () => {},
  });
  const projects = () => ({
    activeProject: mockProject,
    projects: [mockProject, assistantProject],
    availableModes: [],
    agentStatus: mockAgentStatus ?? (mockCanSteer ? { runtime: 'kiro', availableRuntimes: [], capabilities: { modes: false }, capabilityDescriptor: { steer: { availability: 'native', confidence: 'native' } } } : null),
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
    useOptionalChatActions: () => actions(),
    useChatProjects: () => projects(),
    useChatPanes: () => panes(),
    useStructuralSelector: (selector: (nodes: Record<string, ChatNodeState>) => unknown) =>
      selector({ n1: mockNode }),
    useChatNodesSnapshot: () => ({ n1: mockNode }),
    useChatNode: () => mockNode,
    chatLabel: () => '',
  };
});

vi.mock('../../state/prefs', async () => {
  const actual = await vi.importActual<any>('../../state/prefs');
  return {
    ...actual,
    usePrefs: () => ({
      prefs: {
        fontFamily: 'sans',
        showThoughts: false,
        terminalPalette: 'michi',
        terminalDensity: 'compact',
        focusDim: 0,
        quoteMaxLines: 2,
      },
    }),
  };
});

// Stub heavy child components that reach into additional contexts.
vi.mock('../SelectionActions', () => ({ default: () => null }));
vi.mock('../MentionEditor', () => ({
  default: React.forwardRef(function MentionEditorStub(props: any, ref: any) {
    React.useImperativeHandle(ref, () => ({ focus: () => {}, editor: null }));
    return (
      <>
        <textarea
          data-testid="composer-editor"
          value={props.value}
          onChange={(event) => props.onChange({
            value: event.target.value,
            mentions: mockEditorMentions,
          })}
        />
        <button
          type="button"
          data-testid="editor-submit"
          onClick={() => props.onSubmit?.({ branch: false })}
        >
          submit
        </button>
        <button type="button" onClick={() => props.onSubmit?.({ branch: false, steer: true })}>Alt+Enter</button>
      </>
    );
  }),
}));
vi.mock('./PaneFind', () => ({ default: () => null }));
let lastAgentMenus: { onSwitchRuntime: (runtimeId: string) => void } | null = null;
vi.mock('./PaneAgentMenus', () => ({ PaneAgentMenus: (props: any) => { lastAgentMenus = props; return null; } }));
vi.mock('./PermissionBanner', () => ({ default: () => null }));
vi.mock('../ContextMenu', () => ({ default: () => null }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <span>{text}</span> }));

beforeEach(() => {
  createContextFn.mockReset();
  focusPaneFn.mockReset();
  setComposerDraftFn.mockReset();
  sendMessageFn.mockReset();
  queueMessageFn.mockReset();
  cancelStreamFn.mockReset();
  steerMessageFn.mockReset().mockResolvedValue(true);
  addPendingCommentFn.mockReset();
  importUploadFn.mockReset().mockRejectedValue(new Error('offline'));
  mockCanSteer = false;
  mockAgentStatus = null;
  mockEditorMentions = [];
  mockNode.projectId = 'p1';
  mockNode.status = 'idle';
  delete mockNode.composerDraft;
  delete mockNode.pendingQueued;
  delete mockNode.pendingComments;
  delete mockNode.runtimeId;
  delete mockNode.sessionState;
});

afterEach(() => {
  // Clean up any electron shim.
  delete (window as any).electron;
});

function dragEvent(type: string, files: File[]) {
  // jsdom doesn't implement DataTransfer, so we build a minimal stub.
  const fileList = Object.assign(files, {
    item: (i: number) => files[i] ?? null,
  });
  const items = files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f }));
  const dt = {
    types: files.length > 0 ? ['Files'] : [],
    files: fileList,
    items,
    dropEffect: 'none' as string,
  };
  const ev = new Event(type, { bubbles: true, cancelable: true }) as any;
  ev.dataTransfer = dt;
  return ev;
}

describe('TPane drag-and-drop', () => {
  it('does NOT show overlay for non-file drags', () => {
    const { container } = render(<TPane nodeId="n1" />);
    const root = container.firstChild as HTMLElement;
    const ev = new Event('dragenter', { bubbles: true, cancelable: true }) as any;
    ev.dataTransfer = { types: ['text/plain'], items: [] };
    fireEvent(root, ev);
    expect(container.querySelector('.pane-file-drop[data-visible]')).toBeNull();
  });

  it('counter handles nested dragenter/leave without flicker', () => {
    const { container } = render(<TPane nodeId="n1" />);
    const root = container.firstChild as HTMLElement;
    fireEvent(root, dragEvent('dragenter', [new File(['x'], 'a.md')]));
    fireEvent(root, dragEvent('dragenter', [new File(['x'], 'a.md')]));  // nested
    fireEvent(root, dragEvent('dragleave', [new File(['x'], 'a.md')]));
    expect(container.textContent).toMatch(/drop \d+ file/);
    fireEvent(root, dragEvent('dragleave', [new File(['x'], 'a.md')]));
    expect(container.querySelector('.pane-file-drop[data-visible]')).toBeNull();
  });

  it('takes files the Dashboard forwards, and focuses itself', async () => {
    importUploadFn.mockResolvedValue({ name: 'a', filePath: '.attachments/a.md', displayName: 'a.md', size: 1 });
    render(<TPane nodeId="n1" />);
    let accepted = false;
    await act(async () => { accepted = await paneFileDropTarget('n1')!([new File(['x'], 'a.md')]); });
    expect(accepted).toBe(true);
    expect(focusPaneFn).toHaveBeenCalledWith('n1');
    expect(importUploadFn).toHaveBeenCalledWith('p1', '/tmp/p1', expect.any(File), expect.objectContaining({ subdir: '.attachments' }));
    expect(screen.getByTitle('/tmp/p1/.attachments/a.md').textContent).toContain('a.md');
  });

  it('declines forwarded files in the assistant\'s own workspace, which takes none', async () => {
    mockNode.projectId = 'ws-assistant';
    assistantProject.system = 'assistant';
    try {
      render(<TPane nodeId="n1" />);
      let accepted = true;
      await act(async () => { accepted = await paneFileDropTarget('n1')!([new File(['x'], 'a.md')]); });
      expect(accepted).toBe(false);
      expect(importUploadFn).not.toHaveBeenCalled();
    } finally {
      delete assistantProject.system;
    }
  });

  it('removes its web file picker when it unmounts', async () => {
    const view = render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Attach file' })); });
    expect(document.querySelector('input[type="file"]')).not.toBeNull();
    view.unmount();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('shows an embedded assistant\'s pending image from the assistant\'s workspace', async () => {
    mockNode.projectId = 'ws-assistant';
    importUploadFn.mockResolvedValue({ name: 'diagram', filePath: '.attachments/diagram.png', displayName: 'diagram.png', size: 1 });
    const { container } = render(<TPane nodeId="n1" embedded spacesAssistant />);
    await act(async () => {
      fireEvent(container.firstChild as HTMLElement, dragEvent('drop', [new File(['x'], 'diagram.png', { type: 'image/png' })]));
    });
    expect(importUploadFn).toHaveBeenCalledWith('ws-assistant', '/data/assistant/.michi', expect.any(File), expect.objectContaining({ subdir: '.attachments' }));
    expect(screen.getByRole('img', { name: 'diagram.png' }).getAttribute('src')).toContain('/files/ws-assistant/.attachments/diagram.png');
  });
});

describe('TPane composer draft freshness', () => {
  it('switches Stop to Send next before the draft store RAF while streaming', () => {
    mockNode.status = 'streaming';
    render(<TPane nodeId="n1" composerPreBlocks={hasText => !hasText && <span>Starter questions</span>} />);
    expect(screen.getByText('Starter questions')).toBeTruthy();

    fireEvent.change(screen.getByTestId('composer-editor'), {
      target: { value: 'queue this next' },
    });
    expect(screen.queryByText('Starter questions')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Send next|Stop stream/ }));

    expect(cancelStreamFn).not.toHaveBeenCalled();
    expect(queueMessageFn).toHaveBeenCalledWith(
      'n1',
      expect.objectContaining({ value: 'queue this next' }),
    );
  });

  it('submits same-tick text, mentions, and quote from the latest editor state', async () => {
    mockNode.composerDraft = { value: 'seed', mentions: [], quotedText: 'fresh quote' };
    mockEditorMentions = [
      { start: 4, end: 11, kind: 'node', refId: 'n2', label: 'Thread' },
    ];
    render(<TPane nodeId="n1" />);

    await act(async () => {
      fireEvent.change(screen.getByTestId('composer-editor'), {
        target: { value: 'ask @Thread' },
      });
      fireEvent.click(screen.getByTestId('editor-submit'));
    });

    expect(sendMessageFn).toHaveBeenCalledTimes(1);
    const [nodeId, wireText, meta] = sendMessageFn.mock.calls[0];
    expect(nodeId).toBe('n1');
    expect(wireText).toContain('fresh quote');
    expect(wireText).toContain('ask @node:n2');
    expect(meta).toMatchObject({
      quotedText: 'fresh quote',
      displayText: 'ask @node:n2',
    });
    expect(setComposerDraftFn).toHaveBeenLastCalledWith('n1', null);
  });

  it.each(['idle', 'streaming'] as const)('preserves a file quote while typing and %s submission', async (status) => {
    const quoteSource = { type: 'artifact' as const, filePath: '/doc.txt', snapshot: {
      hashKind: 'sha256-text-utf8' as const, contentHash: 'f'.repeat(64), backendConnectionId: 'local', projectId:'p1', treeId:'tr1', resolvedFilePath:'/doc.txt',
    } };
    mockNode.status = status;
    mockNode.composerDraft = { value:'', mentions:[], quotedText:'file selection', quoteSource };
    render(<TPane nodeId="n1" />);
    await act(async () => {
      fireEvent.change(screen.getByTestId('composer-editor'), {target:{value:'review this'}});
      fireEvent.click(screen.getByTestId('editor-submit'));
    });
    if (status === 'streaming') {
      expect(queueMessageFn.mock.calls[0][1]).toMatchObject({quotedText:'file selection',quoteSource});
    } else {
      expect(sendMessageFn.mock.calls[0][1]).toContain('already-read version');
      expect(sendMessageFn.mock.calls[0][2]).toMatchObject({quoteSource,rejectedDraft:{quoteSource}});
    }
  });

  it.each(['', 'another message'])('Alt+Enter handles a draft of %j', async (draft) => {
    mockNode.status = 'streaming';
    mockCanSteer = true;
    mockNode.pendingQueued = [{ id: 'q1', value: 'first', mentions: [], attachments: [], queuedAt: 1 }];
    render(<TPane nodeId="n1" />);
    if (draft) fireEvent.change(screen.getByTestId('composer-editor'), { target: { value: draft } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Alt+Enter' })); });
    if (draft) {
      expect(queueMessageFn.mock.calls[0][1].value).toBe(draft);
      expect(steerMessageFn).not.toHaveBeenCalled();
    } else {
      expect(steerMessageFn.mock.calls[0][3]).toEqual(['q1']);
      expect(queueMessageFn).not.toHaveBeenCalled();
    }
  });

  it('preserves queued file sources and comments in an accepted steer request', async () => {
    const quoteSource = { type: 'artifact' as const, filePath:'/doc.txt', snapshot: {
      hashKind:'sha256-text-utf8' as const, contentHash:'e'.repeat(64), backendConnectionId:'local', projectId:'p1', treeId:'tr1', resolvedFilePath:'/doc.txt',
    } };
    const comment = {id:'c1',quotedText:'selected',body:'fix',createdAt:1,source:quoteSource};
    mockNode.status = 'streaming'; mockCanSteer = true;
    mockNode.pendingQueued = [{id:'q1',value:'review',mentions:[],attachments:[],quotedText:'selected',quoteSource,comments:[comment],commentBlock:'comment context',queuedAt:1}];
    render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Steer'})); });
    expect(steerMessageFn.mock.calls[0][2].userMetadata).toMatchObject({quotedText:'selected',quoteSource,comments:[comment]});
    expect(steerMessageFn.mock.calls[0][1]).toContain('already-read version');
    expect(steerMessageFn.mock.calls[0][3]).toEqual(['q1']);
  });

  it('steers the whole queue as the one message it would be sent as', async () => {
    const shot = { name: 'shot.png', absPath: '/tmp/p1/.attachments/shot.png', relPath: '.attachments/shot.png' };
    mockNode.status = 'streaming'; mockCanSteer = true;
    mockNode.pendingQueued = [
      {id:'q1',value:'use cobalt',mentions:[],attachments:[],quotedText:'first passage',queuedAt:1},
      {id:'q2',value:'ask @Thread',mentions:[{start:4,end:11,kind:'node',refId:'n2',label:'Thread'}],attachments:[shot],quotedText:'second passage',queuedAt:2},
    ];
    render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Steer'})); });
    expect(steerMessageFn).toHaveBeenCalledTimes(1);
    const [nodeId, text, options, queueIds] = steerMessageFn.mock.calls[0];
    expect(nodeId).toBe('n1');
    // The wire names the batch's last entry; the request owns both.
    expect(options.queueId).toBe('q2');
    expect(queueIds).toEqual(['q1','q2']);
    expect(text).toContain('use cobalt\n\nask @node:n2');
    expect(text).toContain('first passage');
    expect(text).toContain('second passage');
    expect(text).toContain('shot.png');
    // Two quotes have no single source: they stay framed in what the transcript shows.
    expect(options.userMetadata.quotedText).toBeUndefined();
    expect(options.displayText).toContain('first passage');
    expect(options.displayText).toContain('use cobalt\n\nask @node:n2');
    expect(options.userMetadata.attachments).toEqual([shot]);
  });

  describe('in a Bot\'s conversation, where a message joins the running reply by itself', () => {
    const queued = (id: string) => ({ id, value: id, mentions: [], attachments: [], queuedAt: 1 });
    const reply = (text: string) => ({ id: 'a1', role: 'assistant' as const, text: '', toolCalls: [], streaming: true,
      blocks: text ? [{ id: 'b1', kind: 'answer' as const, rawText: text }] : [] });
    const pane = () => <TPane nodeId="n1" embedded capabilities={{ ...BOT_MAIN_CAPABILITIES }} />;
    beforeEach(() => { mockNode.status = 'streaming'; mockCanSteer = true; });
    afterEach(() => { mockNode.messages = []; });

    it('steers it once the reply has begun, and not before', async () => {
      mockNode.messages = [reply('')]; mockNode.pendingQueued = [queued('q1')];
      const view = render(pane());
      await act(async () => {});
      expect(steerMessageFn).not.toHaveBeenCalled();
      mockNode.messages = [reply('Working')];
      await act(async () => { view.rerender(pane()); });
      expect(steerMessageFn).toHaveBeenCalledTimes(1);
      expect(steerMessageFn.mock.calls[0][3]).toEqual(['q1']);
    });

    it('leaves a refused one queued without an error, and tries again with the next message', async () => {
      const { toast } = await import('sonner');
      const errorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '' as any);
      steerMessageFn.mockResolvedValue(false);
      mockNode.messages = [reply('Working')]; mockNode.pendingQueued = [queued('q1')];
      const view = render(pane());
      await act(async () => {});
      await act(async () => { view.rerender(pane()); });
      expect(steerMessageFn).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
      mockNode.pendingQueued = [queued('q1'), queued('q2')];
      await act(async () => { view.rerender(pane()); });
      expect(steerMessageFn).toHaveBeenCalledTimes(2);
      expect(steerMessageFn.mock.calls[1][3]).toEqual(['q1', 'q2']);
      errorSpy.mockRestore();
    });

    it('leaves an ordinary conversation\'s message queued', async () => {
      mockNode.messages = [reply('Working')]; mockNode.pendingQueued = [queued('q1')];
      render(<TPane nodeId="n1" />);
      await act(async () => {});
      expect(steerMessageFn).not.toHaveBeenCalled();
    });
  });

  it('says the messages stay queued when the runtime does not take the steer', async () => {
    const { toast } = await import('sonner');
    const errorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '' as any);
    steerMessageFn.mockResolvedValue(false);
    mockNode.status = 'streaming'; mockCanSteer = true;
    mockNode.pendingQueued = [
      {id:'q1',value:'one',mentions:[],attachments:[],queuedAt:1},
      {id:'q2',value:'two',mentions:[],attachments:[],queuedAt:2},
    ];
    render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Steer'})); });
    expect(errorSpy).toHaveBeenCalledWith('Steer was not accepted. The messages remain queued.');
    expect(screen.getByRole('button',{name:'Steer'}).getAttribute('aria-busy')).not.toBe('true');
    errorSpy.mockRestore();
  });

  it('does not say a message stays queued when the reply ended before the steer reached it', async () => {
    const { toast } = await import('sonner');
    const errorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '' as any);
    let settle!: (accepted: boolean) => void;
    steerMessageFn.mockImplementation(() => new Promise<boolean>((resolve) => { settle = resolve; }));
    mockNode.status = 'streaming'; mockCanSteer = true;
    mockNode.pendingQueued = [{id:'q1',value:'one',mentions:[],attachments:[],queuedAt:1}];
    const view = render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Steer'})); });
    // The reply ends while the request is out; refused, the store sends the message as the next one.
    mockNode.status = 'idle';
    view.rerender(<TPane nodeId="n1" />);
    await act(async () => { settle(false); });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it.each([false,true])('restores dequeued comment context with structured metadata=%s', async (structured) => {
    const source = {type:'artifact' as const,filePath:'/doc.txt'};
    const comment = {id:'c1',quotedText:'selected',body:'fix',createdAt:1,source};
    mockNode.pendingQueued = [{id:'q1',value:'@Thread',mentions:[{start:0,end:7,kind:'node',refId:'n2',label:'Thread'}],attachments:[],commentBlock:'legacy file context',...(structured ? {comments:[comment]} : {}),queuedAt:1}];
    render(<TPane nodeId="n1" />);
    await act(async () => {fireEvent.click(screen.getByRole('button',{name:'Edit queued message: @Thread'}));});
    const draft = setComposerDraftFn.mock.calls.at(-1)![1];
    if (structured) {
      expect(addPendingCommentFn).toHaveBeenCalledWith('n1','selected','fix',source);
      expect(draft.value).toBe('@Thread');
      expect(draft.mentions[0].start).toBe(0);
    } else {
      expect(draft.value).toBe('legacy file context\n\n@Thread');
      expect(draft.mentions[0].start).toBe('legacy file context\n\n'.length);
    }
  });

  it('keeps a dequeued attachment\'s workspace path when it is sent again', async () => {
    const shot = { name: 'shot.png', absPath: '/tmp/p1/.attachments/shot.png', relPath: '.attachments/shot.png' };
    mockNode.pendingQueued = [{ id: 'q1', value: 'look', mentions: [], attachments: [shot], queuedAt: 1 }];
    render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit queued message: look' })); });
    delete mockNode.pendingQueued;
    await act(async () => { fireEvent.click(screen.getByTestId('editor-submit')); });
    expect(sendMessageFn.mock.calls[0][2].attachments).toEqual([shot]);
  });

  it('holds an image the chat’s model can’t read: Enter and Send do not send, the row says why, Remove lets it go', async () => {
    const shot = { name: 'shot.png', absPath: '/tmp/p1/.attachments/shot.png', relPath: '.attachments/shot.png' };
    mockAgentStatus = { runtime: 'codex', availableRuntimes: [], capabilities: { modes: false } };
    mockNode.runtimeId = 'codex';
    mockNode.sessionState = { runtimeId: 'codex', modelId: 'gpt-5-codex',
      availableModels: [{ id: 'gpt-5-codex', label: 'GPT-5 Codex', imageInput: false }] } as ChatNodeState['sessionState'];
    mockNode.pendingQueued = [{ id: 'q1', value: 'look', mentions: [], attachments: [shot], queuedAt: 1 }];
    render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit queued message: look' })); });
    delete mockNode.pendingQueued;
    expect(screen.getByRole('status').textContent).toContain('GPT-5 Codex can’t read images');
    await act(async () => { fireEvent.click(screen.getByTestId('editor-submit')); });
    const send = screen.getByRole('button', { name: /^Send\. Remove the image or switch model/ });
    expect(send.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { fireEvent.click(send); });
    expect(sendMessageFn).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove image' })); });
    await act(async () => { fireEvent.click(screen.getByTestId('editor-submit')); });
    expect(sendMessageFn).toHaveBeenCalledOnce();
  });

  it('puts a dequeued message in front of what was typed since, keeping its quote and attachments', async () => {
    mockNode.status = 'streaming';
    mockNode.composerDraft = {
      value: 'B @Doc', mentions: [{ start: 2, end: 6, kind: 'context', refId: 'c1', label: 'Doc' }], quotedText: 'B quote',
    };
    mockNode.pendingQueued = [{
      id: 'q1', value: 'A @Thread', mentions: [{ start: 2, end: 9, kind: 'node', refId: 'n2', label: 'Thread' }],
      attachments: [{ name: 'a.txt', absPath: '/tmp/p1/.attachments/a.txt' }], queuedAt: 1,
    }];
    importUploadFn.mockResolvedValue({ filePath: '.attachments/b.txt', displayName: 'b.txt' });
    const { container } = render(<TPane nodeId="n1" />);
    await act(async () => {
      fireEvent(container.firstChild as HTMLElement, dragEvent('drop', [new File(['x'], 'b.txt')]));
    });
    expect([...container.querySelectorAll('.t-att-pending-file')].map((el) => el.getAttribute('title')))
      .toEqual(['/tmp/p1/.attachments/b.txt']);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit queued message: A @Thread' })); });

    const draft = setComposerDraftFn.mock.calls.at(-1)![1];
    expect(draft.value).toBe('A @Thread\n\nB @Doc');
    expect(draft.mentions.map((m: MentionRecord) => draft.value.slice(m.start, m.end))).toEqual(['@Thread', '@Doc']);
    expect(draft.quotedText).toBe('B quote');
    expect([...container.querySelectorAll('.t-att-pending-file')].map((el) => el.getAttribute('title')))
      .toEqual(['/tmp/p1/.attachments/a.txt', '/tmp/p1/.attachments/b.txt']);
  });

  it('does not let an unrelated rerender roll back an uncommitted editor change', async () => {
    mockNode.composerDraft = { value: 'seed', mentions: [] };
    const view = render(<TPane nodeId="n1" />);

    await act(async () => {
      fireEvent.change(screen.getByTestId('composer-editor'), {
        target: { value: 'latest before rerender' },
      });
    });
    await act(async () => {
      view.rerender(<TPane nodeId="n1" contentMaxWidth={800} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('editor-submit'));
    });

    expect(sendMessageFn).toHaveBeenCalledWith(
      'n1',
      'latest before rerender',
      expect.objectContaining({ displayText: 'latest before rerender' }),
    );
  });
});

describe('TPane steer follows the pane\'s own runtime', () => {
  const harness = (steer: 'native' | 'invisible') => ({ steer: { availability: steer, confidence: steer === 'native' ? 'native' : 'unverifiable' } });
  const status = (runtime: string, global: 'native' | 'invisible', options: Array<{ id: string; steer?: 'native' | 'invisible' }>) => ({
    runtime, label: runtime, capabilities: { modes: false }, capabilityDescriptor: harness(global),
    availableRuntimes: options.map(({ id, steer }) => ({ id, label: id, available: true, ...(steer ? { harness: harness(steer) } : {}) })),
  });
  const altEnterOnQueue = async () => {
    mockNode.status = 'streaming';
    mockNode.pendingQueued = [{ id: 'q1', value: 'first', mentions: [], attachments: [], queuedAt: 1 }];
    render(<TPane nodeId="n1" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Alt+Enter' })); });
  };

  it('steers a Claude chat under a default runtime that cannot steer', async () => {
    mockAgentStatus = status('antigravity', 'invisible', [{ id: 'antigravity', steer: 'invisible' }, { id: 'claude', steer: 'native' }]);
    mockNode.runtimeId = 'claude';
    await altEnterOnQueue();
    expect(steerMessageFn.mock.calls[0][3]).toEqual(['q1']);
  });

  it('queues a custom runtime chat under a default runtime that steers', async () => {
    mockAgentStatus = status('kiro', 'native', [{ id: 'kiro', steer: 'native' }, { id: 'custom', steer: 'invisible' }]);
    mockNode.runtimeId = 'custom';
    await altEnterOnQueue();
    expect(steerMessageFn).not.toHaveBeenCalled();
  });

  it('queues when the gateway lists no harness for the chat\'s runtime', async () => {
    mockAgentStatus = status('kiro', 'native', [{ id: 'kiro', steer: 'native' }, { id: 'claude' }]);
    mockNode.runtimeId = 'claude';
    await altEnterOnQueue();
    expect(steerMessageFn).not.toHaveBeenCalled();
  });

  it('reads the live session\'s runtime before the node\'s', async () => {
    mockAgentStatus = status('kiro', 'invisible', [{ id: 'kiro', steer: 'invisible' }, { id: 'claude', steer: 'native' }, { id: 'custom', steer: 'invisible' }]);
    mockNode.runtimeId = 'custom';
    mockNode.sessionState = { runtimeId: 'claude' };
    await altEnterOnQueue();
    expect(steerMessageFn.mock.calls[0][3]).toEqual(['q1']);
  });

  it('keeps queueing a turn on an invisible-steer runtime while a steer-capable one is picked for the next send', async () => {
    mockAgentStatus = status('kiro', 'native', [{ id: 'kiro', steer: 'native' }, { id: 'custom', steer: 'invisible' }, { id: 'claude', steer: 'native' }]);
    mockNode.runtimeId = 'custom';
    mockNode.status = 'streaming';
    mockNode.pendingQueued = [{ id: 'q1', value: 'first', mentions: [], attachments: [], queuedAt: 1 }];
    render(<TPane nodeId="n1" />);
    // The menu's runtime pick is the next send's runtime, not the running turn's.
    act(() => { lastAgentMenus!.onSwitchRuntime('claude'); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Alt+Enter' })); });
    expect(steerMessageFn).not.toHaveBeenCalled();
  });
});
