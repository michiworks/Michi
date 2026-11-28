/**
 * A card's answer goes through the pane's own send (sendBlockAnswer): the
 * store's sendMessage gets it marked as the block's answer, with nothing for
 * the composer and a callback that turns the card to Send again when the
 * thread refuses it; and it still goes when the pane closed while it was
 * stored.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, fireEvent, act, screen, within } from '@testing-library/react';
import type { BlockSubmission } from 'michi-shared';
import TPane from './TPane';
import { resetResourcesForTests } from '../../state/pages/resourceCache';
import type { ChatNodeState, UserSendMeta } from '../../state/chatTypes';

if (typeof CSS === 'undefined') (globalThis as any).CSS = {};
if (!(CSS as any).highlights) (CSS as any).highlights = new Map();

const POLL = { type: 'poll', id: 'cb-poll', question: 'Which day?', options: ['Monday', 'Tuesday'] };
const mockNode: ChatNodeState = {
  nodeId: 'n1', chatId: 'n1', projectId: 'p1', kind: 'chat', runtimeId: 'kiro', title: 't', followUps: [], status: 'idle',
  messages: [
    { id: 'u1', role: 'user', text: 'Plan the trip', toolCalls: [] },
    { id: 'a1', role: 'assistant', text: 'One thing first.', toolCalls: [], streaming: false, blocks: [
      { id: 'a1-b-0', kind: 'answer', rawText: 'One thing first.' },
      { id: 'a1-b-1', kind: 'blocks', title: 'Trip', fallbackText: 'Trip', blocks: [POLL] },
    ] },
  ],
};
const mockProject = {
  id: 'p1', name: 'P', cwd: '/tmp/p1', chatIds: ['n1'], edges: [],
  trees: [{ id: 'tr1', rootNodeId: 'n1', createdAt: 0, lastActiveAt: 0 }],
  activeTreeId: 'tr1', artifacts: [], createdAt: 0,
};

const sendMessageFn = vi.fn<(nodeId: string, text: string, meta?: UserSendMeta) => void>();
const queueMessageFn = vi.fn();
const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
vi.mock('../../services/api/blockSubmissions', () => ({ listBlockSubmissions: api.list, createBlockSubmission: api.create }));

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  const actions = () => ({
    createContext: () => {}, focusPane: () => {}, closePane: () => {}, reorderPane: () => {},
    sendMessage: sendMessageFn, retryLastTurn: () => {}, cancelStream: () => {},
    createChildChat: () => Promise.resolve(), fanoutBranches: () => Promise.resolve(),
    setFocusedNodeId: () => {}, switchAgent: () => Promise.resolve(),
    resolvePermission: () => {}, denyPermission: () => {},
    addPendingComment: () => {}, removePendingComment: () => {}, clearPendingComments: () => {},
    queueMessage: queueMessageFn, steerMessage: () => Promise.resolve(true), dequeueMessage: () => {},
    setComposerDraft: () => {}, deleteContext: () => {},
  });
  const projects = () => ({ activeProject: mockProject, projects: [mockProject], availableModes: [], agentStatus: null, refreshAgentStatus: () => {} });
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
    paneRules: true, focusDim: 0, quoteMaxLines: 2 } }),
}));
vi.mock('../MentionEditor', () => ({
  default: React.forwardRef(function MentionEditorStub(_props: any, ref: any) {
    React.useImperativeHandle(ref, () => ({ focus: () => {}, editor: null }));
    return <textarea data-testid="composer-editor" />;
  }),
}));
vi.mock('../SelectionActions', () => ({ default: () => null }));
vi.mock('./PaneFind', () => ({ default: () => null }));
vi.mock('./PermissionBanner', () => ({ default: () => null }));
vi.mock('../ContextMenu', () => ({ default: () => null }));
vi.mock('../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <span>{text}</span> }));

const ANSWER = 'For “Which day?” I pick: Tuesday';
const stored = (input: { blockId: string; signature: string; value: unknown; text: string }): { status: 'created'; submission: BlockSubmission } =>
  ({ status: 'created', submission: { ...input, submittedAt: Date.now() } });

beforeEach(() => {
  // Both tests answer the same card: the first one's stored answer must not be cached for the second.
  resetResourcesForTests();
  sendMessageFn.mockReset();
  queueMessageFn.mockReset();
  api.list.mockReset().mockResolvedValue([]);
  api.create.mockReset().mockImplementation(async (_c: string, _w: string, input: Parameters<typeof stored>[0]) => stored(input));
});

async function vote() {
  const card = await screen.findByRole('group', { name: 'Which day?' });
  await act(async () => {
    fireEvent.click(within(card).getByRole('radio', { name: 'Tuesday' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Vote' }));
  });
}

describe('TPane / a card’s answer', () => {
  it('sends it marked as the block’s answer, leaves the composer alone when refused, and the card offers Send again', async () => {
    render(<TPane nodeId="n1" />);
    await vote();
    expect(sendMessageFn).toHaveBeenCalledTimes(1);
    const [nodeId, text, meta] = sendMessageFn.mock.calls[0];
    expect([nodeId, text]).toEqual(['n1', ANSWER]);
    expect(meta).toMatchObject({
      blockAnswer: { messageId: 'a1', blockId: 'cb-poll', title: 'Which day?' },
      rejectedDraft: { value: '', mentions: [] },
      keepDraft: true,
    });
    // It goes once the answer is stored.
    await expect(meta!.sendAfter).resolves.toBe(true);
    expect(within(screen.getByRole('group', { name: 'Which day?' })).getByText(/^Submitted ·/)).toBeTruthy();
    // The store refuses it (another send to the thread still preparing): it comes back to its card, not the composer.
    await act(async () => meta!.onRejected!());
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t send. Your answer is saved.');
    expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy();
    expect(queueMessageFn).not.toHaveBeenCalled();
  });

  it('sends an answer as it is stored, as that thread’s, and lets it go once stored though its pane closed', async () => {
    let store!: () => void;
    api.create.mockImplementation((_c: string, _w: string, input: Parameters<typeof stored>[0]) =>
      new Promise((resolve) => { store = () => resolve(stored(input)); }));
    const view = render(<TPane nodeId="n1" />);
    await vote();
    expect(sendMessageFn).toHaveBeenCalledExactlyOnceWith('n1', ANSWER, expect.objectContaining({
      blockAnswer: expect.objectContaining({ blockId: 'cb-poll' }), sendAfter: expect.any(Promise) }));
    let stored_: boolean | undefined;
    void sendMessageFn.mock.calls[0][2]!.sendAfter!.then((go) => { stored_ = go; });
    view.unmount();
    expect(stored_).toBeUndefined();
    await act(async () => { store(); });
    expect(stored_).toBe(true);
  });

  it('queues an answer to a thread that is answering only once it is stored', async () => {
    let store!: () => void;
    api.create.mockImplementation((_c: string, _w: string, input: Parameters<typeof stored>[0]) =>
      new Promise((resolve) => { store = () => resolve(stored(input)); }));
    mockNode.status = 'streaming';
    try {
      render(<TPane nodeId="n1" />);
      await vote();
      expect(queueMessageFn).not.toHaveBeenCalled();
      await act(async () => { store(); });
      expect(queueMessageFn).toHaveBeenCalledExactlyOnceWith('n1', expect.objectContaining({
        value: ANSWER, blockAnswer: expect.objectContaining({ blockId: 'cb-poll' }) }));
      expect(sendMessageFn).not.toHaveBeenCalled();
    } finally {
      mockNode.status = 'idle';
    }
  });
});
