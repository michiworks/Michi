/**
 * A pane whose composer is drawn by its owner (TPane `composer`,
 * paneComposer.ts), and the capability that leaves out how a reply was made.
 * The other composer lays the parts out; drafts, sending, Stop and the queue
 * stay the pane's.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatNodeState } from '../../state/chatTypes';
import { ComposerShell } from './ComposerShell';
import { BOT_MAIN_CAPABILITIES, BOT_PANE_CAPABILITIES } from './paneCapabilities';
import type { PaneComposerParts } from './paneComposer';
import TPane from './TPane';

if (typeof CSS === 'undefined') (globalThis as any).CSS = {};
if (!(CSS as any).highlights) (CSS as any).highlights = new Map();

const idle: ChatNodeState = {
  nodeId: 'n1', chatId: null, projectId: 'p1', kind: 'chat', runtimeId: 'kiro',
  title: 't', messages: [], followUps: [], status: 'idle',
};
let mockNode = idle;
const mockProject = {
  id: 'p1', name: 'P', cwd: '/tmp/p1', chatIds: ['n1'], edges: [],
  trees: [{ id: 'tr1', rootNodeId: 'n1', createdAt: 0, lastActiveAt: 0 }],
  activeTreeId: 'tr1', artifacts: [], createdAt: 0,
};
const calls = vi.hoisted(() => ({ sendMessage: vi.fn(), cancelStream: vi.fn(), queueMessage: vi.fn(), setComposerDraft: vi.fn() }));

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  const no = () => {};
  const actions = () => ({
    createContext: no, focusPane: no, closePane: no, reorderPane: no, retryLastTurn: no, ...calls,
    createChildChat: () => Promise.resolve(), fanoutBranches: () => Promise.resolve(), setFocusedNodeId: no, switchAgent: () => Promise.resolve(),
    resolvePermission: no, addPendingComment: no, removePendingComment: no, clearPendingComments: no,
    steerMessage: () => Promise.resolve(true), dequeueMessage: no, deleteContext: no, setChatPermissionMode: no,
  });
  const projects = () => ({ activeProject: mockProject, projects: [mockProject], availableModes: [], agentStatus: null, refreshAgentStatus: no });
  const panes = () => ({ focusedPane: 'n1', openPanes: ['n1'], focusNonce: 0, paneItems: {}, viewMode: 'single' as const });
  return {
    ...actual,
    useChatStore: () => ({ ...projects(), ...panes(), ...actions() }),
    useChatActions: actions,
    useOptionalChatActions: actions,
    useChatProjects: projects,
    useChatPanes: panes,
    useStructuralSelector: (selector: (nodes: Record<string, ChatNodeState>) => unknown) => selector({ n1: mockNode }),
    useChatNodesSnapshot: () => ({ n1: mockNode }),
    useChatNode: () => mockNode,
    chatLabel: () => '',
  };
});
vi.mock('../../state/prefs', async () => ({
  ...await vi.importActual<any>('../../state/prefs'),
  usePrefs: () => ({ prefs: { fontFamily: 'sans', showThoughts: true, enableSteps: true, terminalPalette: 'michi', terminalDensity: 'compact',
    focusDim: 0, quoteMaxLines: 2, permissionMode: 'ask', globalPermissions: false } }),
}));
const seen = vi.hoisted(() => ({ list: null as any, toolbar: false }));
vi.mock('./PaneComposerToolbarLeft', async (original) => ({
  ...await original<object>(), PaneComposerToolbarLeft: () => { seen.toolbar = true; return null; },
}));
vi.mock('../MentionEditor', () => ({
  default: React.forwardRef(function MentionEditorStub(props: any, ref: any) {
    React.useImperativeHandle(ref, () => ({ focus: () => {}, editor: null }));
    return (
      <>
        <textarea aria-label="words" placeholder={props.placeholder} value={props.value} onChange={(event) => props.onChange({ value: event.target.value, mentions: [] })} />
        <button type="button" onClick={() => props.onSubmit?.({ branch: false })}>submit</button>
      </>
    );
  }),
}));
vi.mock('../SelectionActions', () => ({ default: () => null }));
vi.mock('./PaneMessageList', () => ({ PaneMessageList: (props: any) => { seen.list = props; return <div data-testid="messages"><p /></div>; } }));
vi.mock('./PaneFind', () => ({ default: () => null }));

const composer = ({ shell, field, actions, onAttach }: PaneComposerParts) => (
  <div data-testid="other">
    <ComposerShell {...shell} input={<>{field('Message Travel')}{onAttach && <button type="button" onClick={onAttach}>Files</button>}</>} toolbarRight={actions} />
  </div>
);
const open = () => render(<TPane nodeId="n1" embedded capabilities={BOT_PANE_CAPABILITIES} composer={composer} />);
const field = async () => await screen.findByRole('textbox', { name: 'words' }) as HTMLTextAreaElement;
const type = async (text: string) => {
  const box = await field();
  await act(async () => { fireEvent.change(box, { target: { value: text } }); });
};
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

beforeEach(() => {
  for (const call of Object.values(calls)) call.mockReset();
  mockNode = idle;
  seen.list = null;
  seen.toolbar = false;
});

describe('TPane with another composer', () => {
  it('draws it in the place of its own, which leaves with its toolbar', async () => {
    open();
    expect((await field()).placeholder).toBe('Message Travel');
    expect(screen.getAllByRole('textbox', { name: 'words' })).toHaveLength(1);
    expect(screen.getByTestId('other').contains(await field())).toBe(true);
    expect(seen.toolbar).toBe(false);
    expect(screen.getByRole('button', { name: 'Files' })).toBeTruthy();
  });

  it('keeps what is typed as the conversation’s draft, and sends it with the words a failed send brings back', async () => {
    const view = open();
    await type('no car');
    expect((await field()).placeholder).toBe('');
    view.unmount();
    expect(calls.setComposerDraft).toHaveBeenCalledWith('n1', expect.objectContaining({ value: 'no car' }));
    open();
    await type('no car');
    await press('submit');
    expect(calls.sendMessage.mock.calls.map((call) => call.slice(0, 2))).toEqual([['n1', 'no car']]);
    expect(calls.sendMessage.mock.calls[0][2].rejectedDraft).toMatchObject({ value: 'no car' });
    expect((await field()).value).toBe('');
  });

  it('has Stop in the place of Send while a reply runs, and queues what is typed meanwhile', async () => {
    mockNode = { ...idle, status: 'streaming', messages: [{ id: 'u', role: 'user', text: 'Hi', toolCalls: [] }, { id: 'a', role: 'assistant', text: '', toolCalls: [], blocks: [], streaming: true }] };
    open();
    await field();
    await press(/^Stop/);
    expect(calls.cancelStream.mock.calls[0][0]).toBe('n1');
    await type('and a cat');
    await press('submit');
    expect(calls.queueMessage).toHaveBeenCalledTimes(1);
    expect(calls.sendMessage).not.toHaveBeenCalled();
  });

  it('follows a running reply under a header, as it does without one', async () => {
    const size = (name: string, read: (el: HTMLElement) => number) => vi.spyOn(HTMLElement.prototype, name as 'offsetHeight', 'get').mockImplementation(function get(this: HTMLElement) { return read(this); });
    const spies = [
      size('offsetHeight', (el) => (el.closest('[data-testid="messages"]') ? 900 : 40)),
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1_000),
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400),
    ];
    mockNode = { ...idle, status: 'streaming', messages: [{ id: 'a', role: 'assistant', text: '', toolCalls: [], blocks: [], streaming: true }] };
    const at: number[] = [];
    for (const header of [undefined, <p key="h">Since you left</p>]) {
      const view = render(<TPane nodeId="n1" embedded capabilities={BOT_PANE_CAPABILITIES} transcriptHeader={header} />);
      await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
      at.push(view.container.querySelector('.terminal-pane__transcript')!.scrollTop);
      view.unmount();
    }
    for (const spy of spies) spy.mockRestore();
    expect(at[0]).toBeGreaterThan(0);
    expect(at[1]).toBe(at[0]);
  });

  it('leaves out how a reply was made only where the capability says so', () => {
    const blocks = [{ id: 't', kind: 'thinking' as const, rawText: 'Hm' }, { id: 'x', kind: 'answer' as const, rawText: 'Yes.' }];
    mockNode = { ...idle, messages: [{ id: 'a', role: 'assistant', text: '', toolCalls: [], blocks }] };
    for (const capabilities of [undefined, BOT_PANE_CAPABILITIES]) {
      const { unmount } = render(<TPane nodeId="n1" embedded capabilities={capabilities} />);
      expect(seen.list).toMatchObject({ node: mockNode, quiet: false, prefs: { showThoughts: true, enableSteps: true } });
      unmount();
    }
    render(<TPane nodeId="n1" embedded capabilities={BOT_MAIN_CAPABILITIES} />);
    expect(seen.list.node.messages[0].blocks).toEqual([blocks[1]]);
    expect(seen.list).toMatchObject({ quiet: true, prefs: { showThoughts: false, enableSteps: false } });
  });
});
