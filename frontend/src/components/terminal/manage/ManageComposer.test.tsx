vi.mock('../../../state/prefs', async () => {
  const actual = await vi.importActual<typeof import('../../../state/prefs')>('../../../state/prefs');
  return { ...actual, usePrefs: () => ({ prefs: actual.DEFAULT_PREFS }) };
});
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import ManageComposer, { __resetManageComposerSessionStateForTests } from './ManageComposer';
import { bindPendingPrimaryAgent, copyWorkspaceFile, fetchRuntimeCatalog, importWorkspaceFileUpload, listPrimaryAgentDefinitions, saveAgentOptions, warmRuntimeCatalog } from '../../../services/api';
import { toast } from 'sonner';
import { pickEffort, pickGroup, pickModel as pickIn } from '../modelPickerTestUtils';

// The agent switcher menu is a searchable ContextMenu: it renders a `filter…`
// <input> (a second textbox) and fires its `run` after a ~160ms confirm blink.
// So the composer textarea must be queried specifically, and menu picks must
// be flushed past the blink timer.
const composerTextarea = () =>
  document.querySelector('textarea') as HTMLTextAreaElement;
afterEach(() => {
  vi.useRealTimers();
});

const createThread = vi.fn(async () => 'new-node-id');
const createChildChat = vi.fn(async (..._args: unknown[]) => 'child-node-id');
const sendMessage = vi.fn();
const setChatUltracode = vi.fn(async (_nodeId: string, _enabled: boolean) => {});
const setChatServiceTier = vi.fn(async (_nodeId: string, _tier: string | null) => {});
const selectProject = vi.fn();
const createContext = vi.fn();

// Mutable so individual tests can vary the agent list / status.
const storeState: Record<string, unknown> = {
  createThread,
  createChildChat,
  sendMessage,
  setChatUltracode,
  setChatServiceTier,
  selectProject,
  createContext,
  agentStatus: null,
  refreshAgentStatus: vi.fn(),
  availableModes: [],
  defaultModeId: null,
  projects: [],
};

vi.mock('../../../state/chatStore', async () => ({
  // The @ menu reads the node store only when it opens; these tests open none.
  ChatNodeStoreContext: (await import('react')).createContext(null),
  useChatStore: () => storeState,
  chatLabel: () => 'New thread',
}));

vi.mock('../../../services/api', () => ({
  // A queued message keeps its place on the chat (personWaitingBeacon).
  notePersonWaiting: vi.fn(async () => new Response(null, { status: 204 })),
  listPrimaryAgentDefinitions: vi.fn(async () => []),
  bindPendingPrimaryAgent: vi.fn(),
  fetchRuntimeCatalog: vi.fn(async () => ({ models: [], providers: [], capabilities: null })),
  warmRuntimeCatalog: vi.fn(async () => {}),
  saveAgentOptions: vi.fn(async () => ({})),
  getWebUploadCwd: vi.fn(async () => '/tmp'),
  importWorkspaceFileUpload: vi.fn(),
  copyWorkspaceFile: vi.fn(),
}));

// The picker reads the other runtimes' catalogs from the module itself.
vi.mock('../../../services/api/agentRuntime', async (original) => ({
  ...(await original<object>()),
  fetchRuntimeCatalog: async (...args: Parameters<typeof fetchRuntimeCatalog>) => (await import('../../../services/api')).fetchRuntimeCatalog(...args),
}));
vi.mock('../../../services/api/modelPicker', async () => (await import('../modelPickerTestUtils')).modelPickerApiMock());

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const editorFocus = vi.hoisted(() => vi.fn());
// Replace MentionEditor with a plain textarea so we can drive it via fireEvent.
vi.mock('../../MentionEditor', () => ({
  default: React.forwardRef<any, any>(function MentionStub(props, ref) {
    const { value, onChange, onSubmit } = props;
    React.useImperativeHandle(ref, () => ({ focus: editorFocus, editor: null }));
    return (
      <textarea
        value={value}
        onChange={(e) => onChange({ value: e.target.value, mentions: [] })}
        // The editor's keyboard send.
        onKeyDown={(e) => { if (e.key === 'Enter') onSubmit?.(); }}
      />
    );
  }),
}));

describe('ManageComposer', () => {
  beforeEach(() => {
    __resetManageComposerSessionStateForTests();
    createThread.mockClear();
    createChildChat.mockReset().mockResolvedValue('child-node-id');
    sendMessage.mockClear();
    selectProject.mockClear();
    storeState.availableModes = [];
    storeState.defaultModeId = null;
    storeState.agentStatus = null;
    storeState.projects = [{ id: 'ws1', name: 'Workspace', cwd: '/tmp', artifacts: [] }];
    vi.mocked(toast.error).mockClear();
    vi.mocked(importWorkspaceFileUpload).mockReset().mockResolvedValue({
      name: 'notes', filePath: '.attachments/notes.txt', displayName: 'notes.txt', size: 5,
    });
  });

  it('offers dictation just before Send, as a pane composer does', async () => {
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    const mic = await screen.findByRole('button', { name: 'Dictate' });
    const send = screen.getByRole('button', { name: /^Send/ });
    expect(mic.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mic.nextElementSibling ?? mic.parentElement?.nextElementSibling).toBe(send);
  });

  it('focuses itself on mount, but not away from a control in an open dialog', async () => {
    const frames = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    // Load the lazy editor first, so a mount can reach it in the next frame.
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />).unmount();
    await screen.findByRole('textbox').catch(() => {});
    await frames();
    editorFocus.mockClear();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const toggle = document.createElement('button');
    dialog.appendChild(toggle);
    document.body.appendChild(dialog);
    toggle.focus();
    const view = render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await frames();
    expect(editorFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(toggle);
    view.unmount();
    dialog.remove();

    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await frames();
    expect(editorFocus).toHaveBeenCalledOnce();
  });

  it('shows the runtime default when the remembered agent is not in the current catalog', async () => {
    storeState.agentStatus = { runtime: 'kiro', capabilities: { modes: true } };
    storeState.availableModes = [{ id: 'planner', name: 'Planner' }, { id: 'build', name: 'Build' }];
    storeState.defaultModeId = 'build';
    const first = render(<ManageComposer workspaceId="ws1" enableAgentSelect onSubmitted={vi.fn()} />);
    await screen.findByRole('textbox');
    fireEvent.click(screen.getByTitle(/Switch agent/));
    fireEvent.click(screen.getByText('Planner'));
    await screen.findByTitle('Switch agent — Planner');
    first.unmount();

    // e.g. a workspace-level agent that this workspace does not define.
    storeState.availableModes = [{ id: 'build', name: 'Build' }];
    const second = render(<ManageComposer workspaceId="ws1" enableAgentSelect onSubmitted={vi.fn()} />);
    expect(screen.getByTitle('Switch agent — Build')).toBeTruthy();
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'go' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(createThread).toHaveBeenLastCalledWith(undefined);
    second.unmount();

    // The pick is kept for catalogs that do contain it.
    storeState.availableModes = [{ id: 'planner', name: 'Planner' }, { id: 'build', name: 'Build' }];
    render(<ManageComposer workspaceId="ws1" enableAgentSelect onSubmitted={vi.fn()} />);
    expect(screen.getByTitle('Switch agent — Planner')).toBeTruthy();
  });

  it('sends the visible runtime, model and reasoning with a digest follow-up', async () => {
    storeState.agentStatus = {
      runtime: 'codex', model: 'test-model', reasoning: 'high',
      capabilities: { models: true, reasoning: true, supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'] },
    };
    render(<ManageComposer workspaceId="ws1" parentNodeId="digest-1" enableAgentSelect onSubmitted={vi.fn()} />);
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Explain this' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(createChildChat).toHaveBeenCalledWith(
      'digest-1', 'Explain this', expect.objectContaining({
        runtimeId: 'codex', modelId: 'test-model', reasoning: 'high', displayText: 'Explain this',
      }), expect.any(Object),
    ));
  });

  it('prevents duplicate sends, retains a failed draft and allows retry', async () => {
    let rejectSend!: (error: Error) => void;
    createChildChat.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSend = reject; }));
    const onSubmitted = vi.fn();
    render(<ManageComposer workspaceId="ws1" parentNodeId="digest-1" onSubmitted={onSubmitted} />);
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Keep this draft' } });
    const send = screen.getByRole('button', { name: /send/i });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(createChildChat).toHaveBeenCalledOnce();

    await act(async () => rejectSend(new Error('Allocation failed')));
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(composerTextarea().value).toBe('Keep this draft');
    expect(toast.error).toHaveBeenCalledWith('Could not start digest follow-up', { description: 'Allocation failed' });
    fireEvent.click(send);
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledOnce());
    expect(createChildChat).toHaveBeenCalledTimes(2);
  });

  it('removes a pending attachment with a named button the keyboard reaches', async () => {
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await screen.findByRole('textbox');
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] } });
    await screen.findByText('notes.txt');
    const remove = screen.getByRole('button', { name: 'Remove notes.txt' });
    expect(remove.tabIndex).toBe(0);
    expect(remove.classList.contains('t-reveal')).toBe(true);
    fireEvent.click(remove);
    expect(screen.queryByText('notes.txt')).toBeNull();
  });

  it('says why a new thread could not start and keeps the draft', async () => {
    createThread.mockImplementationOnce(async () => { throw new TypeError('crypto.randomUUID is not a function'); });
    const onSubmitted = vi.fn();
    render(<ManageComposer workspaceId="ws1" onSubmitted={onSubmitted} />);
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not start thread', {
      description: 'crypto.randomUUID is not a function',
    }));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(composerTextarea().value).toBe('Keep this draft');
  });

  it('uploads and sends attachment-only follow-ups and removes the file picker on unmount', async () => {
    const view = render(<ManageComposer workspaceId="ws1" parentNodeId="digest-1" onSubmitted={vi.fn()} />);
    await screen.findByRole('textbox');
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    const picker = document.querySelector('input[type="file"]')!;
    fireEvent.change(picker, { target: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] } });
    await screen.findByText('notes.txt');
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(createChildChat).toHaveBeenCalledWith(
      'digest-1', expect.stringContaining('[Attached files:'), expect.objectContaining({
        displayText: '', attachments: [{ name: 'notes.txt', absPath: '/tmp/.attachments/notes.txt', relPath: '.attachments/notes.txt' }],
      }), expect.any(Object),
    ));
    view.unmount();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  describe('after a workspace switch', () => {
    // Home keeps one composer across workspaces: attach in ws1, then switch.
    async function attachInWs1ThenSwitch() {
      storeState.projects = [
        { id: 'ws1', name: 'First', cwd: '/tmp', artifacts: [] },
        { id: 'ws2', name: 'Second', cwd: '/tmp/ws2', artifacts: [] },
      ];
      vi.mocked(importWorkspaceFileUpload).mockResolvedValueOnce({
        name: 'shot', filePath: '.attachments/shot.png', displayName: 'shot.png', size: 5,
      });
      const view = render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
      await screen.findByRole('textbox');
      fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
      fireEvent.change(document.querySelector('input[type="file"]')!, {
        target: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] },
      });
      await screen.findByAltText('shot.png');
      view.rerender(<ManageComposer workspaceId="ws2" onSubmitted={vi.fn()} />);
    }

    it('keeps the thumbnail and copies the file into the workspace the thread starts in', async () => {
      vi.mocked(copyWorkspaceFile).mockReset().mockResolvedValue({
        name: 'shot', filePath: '.attachments/shot.png', displayName: 'shot.png', size: 5,
      });
      await attachInWs1ThenSwitch();
      expect(screen.getByAltText('shot.png').getAttribute('src')).toContain('/files/ws1/.attachments/shot.png');

      fireEvent.click(screen.getByRole('button', { name: /send/i }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledWith(
        'new-node-id', expect.stringContaining('/tmp/ws2/.attachments/shot.png'), expect.objectContaining({
          attachments: [{ name: 'shot.png', absPath: '/tmp/ws2/.attachments/shot.png', relPath: '.attachments/shot.png' }],
        }),
      ));
      expect(copyWorkspaceFile).toHaveBeenCalledExactlyOnceWith('ws2', '/tmp/ws2', '/tmp/.attachments/shot.png', { subdir: '.attachments' });
    });

    it('keeps the draft and does not start a thread when the copy fails', async () => {
      vi.mocked(copyWorkspaceFile).mockReset().mockRejectedValue(new Error('sourcePath does not exist'));
      await attachInWs1ThenSwitch();
      fireEvent.click(screen.getByRole('button', { name: /send/i }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not copy attachments into Second', {
        description: 'sourcePath does not exist. Remove them and attach them again.',
      }));
      expect(createThread).not.toHaveBeenCalled();
      expect(screen.getByAltText('shot.png')).toBeTruthy();
    });
  });

  it('keeps a drop to itself, so the workspace page does not also import it as context', async () => {
    const pageDrop = vi.fn();
    render(<div onDrop={pageDrop} onDragEnter={pageDrop}><ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} /></div>);
    const editor = await screen.findByRole('textbox');
    const dataTransfer = { types: ['Files'], items: [{ kind: 'file' }], files: [new File(['x'], 'a.md')] };
    await act(async () => {
      fireEvent.dragEnter(editor, { dataTransfer });
      fireEvent.drop(editor, { dataTransfer });
    });
    expect(pageDrop).not.toHaveBeenCalled();
    expect(importWorkspaceFileUpload).toHaveBeenCalledOnce();
  });

  it('keeps a dropped file\'s original name, which the upload stores under a sanitized one', async () => {
    vi.mocked(importWorkspaceFileUpload).mockResolvedValue({
      name: '__', filePath: '.attachments/__.pdf', displayName: '报告.pdf', size: 5,
    });
    render(<ManageComposer workspaceId="ws1" parentNodeId="digest-1" onSubmitted={vi.fn()} />);
    const file = new File(['%PDF'], '报告.pdf', { type: 'application/pdf' });
    const editor = await screen.findByRole('textbox');
    await act(async () => {
      fireEvent.drop(editor, { dataTransfer: { types: ['Files'], files: [file] } });
    });
    await screen.findByText('报告.pdf');
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(createChildChat).toHaveBeenCalledWith(
      'digest-1', expect.stringContaining('[Attached files: 报告.pdf — /tmp/.attachments/__.pdf]'), expect.objectContaining({
        attachments: [{ name: '报告.pdf', absPath: '/tmp/.attachments/__.pdf', relPath: '.attachments/__.pdf' }],
      }), expect.any(Object),
    ));
  });
});

// Home has no chat yet: the switch holds the choice, and the send saves it to
// the new chat before the first message, whose spawn reads it.
describe('ManageComposer Home Ultracode', () => {
  beforeEach(() => {
    __resetManageComposerSessionStateForTests();
    createThread.mockClear();
    sendMessage.mockReset();
    setChatUltracode.mockReset().mockResolvedValue(undefined);
    vi.mocked(toast.error).mockClear();
    storeState.availableModes = [];
    storeState.projects = [{ id: 'ws1', name: 'Workspace', cwd: '/tmp', artifacts: [] }];
    storeState.agentStatus = { runtime: 'claude', model: 'opus', capabilities: { models: true, ultracode: true } };
  });

  async function sendWithUltracode(text: string) {
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    const toggle = screen.getByRole('switch', { name: /Ultracode/ });
    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: /^Model settings:/ }).getAttribute('aria-label')).toMatch(/Ultracode on/);
    fireEvent.change(composerTextarea(), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  }

  it('saves the choice to the new chat before its first message, then starts the next one off', async () => {
    const order: string[] = [];
    setChatUltracode.mockImplementation(async () => { order.push('ultracode'); });
    sendMessage.mockImplementation(() => { order.push('send'); });
    await sendWithUltracode('Build it');
    expect(setChatUltracode).toHaveBeenCalledExactlyOnceWith('new-node-id', true);
    expect(order).toEqual(['ultracode', 'send']);
    expect(screen.getByRole('button', { name: /^Model settings:/ }).getAttribute('aria-label')).not.toMatch(/Ultracode/);
  });

  it('still sends, without Ultracode, when saving it fails', async () => {
    setChatUltracode.mockRejectedValue(new Error('Failed to save Ultracode'));
    await sendWithUltracode('Build it');
    expect(sendMessage).toHaveBeenCalledWith('new-node-id', 'Build it', undefined);
    expect(toast.error).toHaveBeenCalledWith('Could not turn on Ultracode', {
      description: expect.stringContaining('Failed to save Ultracode'),
    });
  });
});

describe('ManageComposer Home speed', () => {
  const capabilities = { models: true };
  const models = [
    { id: 'fast', label: 'Fast', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] },
    { id: 'standard', label: 'Standard' },
  ];
  beforeEach(() => {
    __resetManageComposerSessionStateForTests();
    createThread.mockReset().mockResolvedValue('new-node-id');
    sendMessage.mockReset();
    setChatServiceTier.mockReset().mockResolvedValue(undefined);
    vi.mocked(toast.error).mockClear();
    storeState.availableModes = [];
    storeState.projects = [{ id: 'ws1', name: 'Workspace', cwd: '/tmp', artifacts: [] }];
    storeState.agentStatus = { runtime: 'codex', model: 'fast', capabilities };
    vi.mocked(fetchRuntimeCatalog).mockResolvedValue({ models, providers: [], capabilities } as never);
  });
  afterEach(() => {
    vi.mocked(fetchRuntimeCatalog).mockResolvedValue({ models: [], providers: [], capabilities: null } as never);
  });

  async function chooseUltrafast() {
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    const toggle = await screen.findByRole('switch', { name: 'Ultrafast' });
    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: /^Model settings:/ }).getAttribute('aria-label')).toMatch(/Ultrafast on/);
  }

  async function sendDraft() {
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Reply quickly' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
  }

  it('waits for the new chat speed to save before sending its first message, then follows the saved Home preference', async () => {
    let finishSave!: () => void;
    setChatServiceTier.mockImplementation(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await chooseUltrafast();
    await sendDraft();
    await waitFor(() => expect(setChatServiceTier).toHaveBeenCalledExactlyOnceWith('new-node-id', 'ultrafast'));
    expect(sendMessage).not.toHaveBeenCalled();
    storeState.agentStatus = { runtime: 'codex', model: 'fast', capabilities, defaultServiceTier: 'ultrafast' };
    await act(async () => { finishSave(); });
    expect(sendMessage).toHaveBeenCalledWith('new-node-id', 'Reply quickly', undefined);
    expect(screen.getByRole('button', { name: /^Model settings:/ }).getAttribute('aria-label')).toMatch(/Ultrafast on/);
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    expect((await screen.findByRole('switch', { name: 'Ultrafast' })).getAttribute('aria-checked')).toBe('true');
  });

  it('turns off the inherited tier before the first message', async () => {
    storeState.agentStatus = { runtime: 'codex', model: 'fast', capabilities, defaultServiceTier: 'ultrafast' };
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Ultrafast on/ }));
    const toggle = await screen.findByRole('switch', { name: 'Ultrafast' });
    await act(async () => { fireEvent.click(toggle); });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await sendDraft();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(setChatServiceTier).toHaveBeenCalledExactlyOnceWith('new-node-id', null);
    expect(setChatServiceTier.mock.invocationCallOrder[0]).toBeLessThan(sendMessage.mock.invocationCallOrder[0]);
  });

  it('keeps the choice across a Home remount and allows turning it off before sending', async () => {
    const first = render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await chooseUltrafast();
    first.unmount();
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await screen.findByRole('button', { name: /Ultrafast on/ });
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    const toggle = await screen.findByRole('switch', { name: 'Ultrafast' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(toggle); });
    await sendDraft();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(setChatServiceTier).not.toHaveBeenCalled();
  });

  it('still sends at standard speed and explains a failed tier save', async () => {
    setChatServiceTier.mockRejectedValue(new Error('Failed to save the speed'));
    render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await chooseUltrafast();
    await sendDraft();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('new-node-id', 'Reply quickly', undefined));
    expect(toast.error).toHaveBeenCalledWith('Could not turn on Ultrafast', {
      description: expect.stringContaining('Failed to save the speed'),
    });
  });

  it.each([
    { runtime: 'codex', model: 'standard' },
    { runtime: 'kiro', model: 'other-runtime' },
  ])('does not save a tier after switching to $runtime / $model without it', async (binding) => {
    const view = render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await chooseUltrafast();
    storeState.agentStatus = { ...binding, capabilities };
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    expect(screen.queryByRole('switch', { name: 'Ultrafast' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Model settings:/ }).getAttribute('aria-label')).not.toMatch(/Ultrafast/);
    await sendDraft();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(setChatServiceTier).not.toHaveBeenCalled();
  });

  it('keeps Home speed out of a digest follow-up picker', async () => {
    const home = render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await chooseUltrafast();
    home.unmount();
    render(<ManageComposer workspaceId="ws1" parentNodeId="digest-1" onSubmitted={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    await screen.findByRole('menuitemradio', { name: 'Fast' });
    expect(screen.queryByRole('switch', { name: 'Ultrafast' })).toBeNull();
  });
});

// The Home picker edits the backend's global defaults. Each save names the
// runtime the picker shows, so a save made against stale status is rejected
// instead of storing one runtime's model under another.
describe('ManageComposer Home model defaults', () => {
  const capabilities = {
    modes: false, permissions: false, models: true, providerModels: false, reasoning: true,
    supportedReasoningLevels: ['low', 'medium', 'high'], apiKeys: false, warmSessions: true, saveContext: false, spawnBranches: false,
  };
  const levels = ['low', 'medium', 'high'] as const;
  const models = [
    { id: 'opus-5.5', label: 'Opus 5.5', supportedReasoningLevels: [...levels] },
    { id: 'sonnet-5.5', label: 'Sonnet 5.5', supportedReasoningLevels: [...levels] },
  ];

  beforeEach(() => {
    __resetManageComposerSessionStateForTests();
    // Reduced motion confirms menu picks without the blink delay.
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    storeState.availableModes = [];
    storeState.projects = [{ id: 'ws1', name: 'Workspace', cwd: '/tmp', artifacts: [] }];
    storeState.agentStatus = {
      runtime: 'kiro', label: 'Kiro', model: 'opus-5.5', reasoning: 'medium', hasRequiredKey: true, capabilities,
      availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }, { id: 'claude', label: 'Claude', available: true }],
    };
    vi.mocked(fetchRuntimeCatalog).mockResolvedValue({ models, providers: [], capabilities } as never);
    vi.mocked(saveAgentOptions).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(storeState.refreshAgentStatus as () => void).mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(fetchRuntimeCatalog).mockResolvedValue({ models: [], providers: [], capabilities: null } as never);
  });

  async function pickModel(name: string) {
    render(<ManageComposer workspaceId="ws1" workspaceName="ws-one" onSubmitted={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name }));
  }

  it('saves model and effort for the runtime the picker shows', async () => {
    await pickModel('Sonnet 5.5');
    await waitFor(() => expect(vi.mocked(saveAgentOptions).mock.calls).toEqual([[{ model: 'sonnet-5.5', expectedRuntime: 'kiro' }], [{ reasoning: 'medium', expectedRuntime: 'kiro' }]]));
    pickEffort('High');
    await waitFor(() => expect(saveAgentOptions).toHaveBeenLastCalledWith({ reasoning: 'high', expectedRuntime: 'kiro' }));
    expect(storeState.refreshAgentStatus).toHaveBeenCalledTimes(3);
  });

  it('reloads status and shows why when the backend has switched runtime', async () => {
    vi.mocked(saveAgentOptions).mockResolvedValue({ ok: false, error: 'The active runtime is now Claude. Check the selection and try again.' });
    await pickModel('Sonnet 5.5');
    expect((await screen.findByRole('alert')).textContent).toContain('The active runtime is now Claude');
    expect(storeState.refreshAgentStatus).toHaveBeenCalledOnce();
  });

  // A runtime pick shows at once and saves behind it.
  function openRuntimes(parentNodeId?: string) {
    const view = render(<ManageComposer workspaceId="ws1" parentNodeId={parentNodeId} onSubmitted={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    return view;
  }
  // Status names what it reports once Claude is the default, which is not the catalog's default model or effort.
  const withClaudeDefaults = () => {
    const status = storeState.agentStatus as { availableRuntimes: Array<{ id: string }> };
    storeState.agentStatus = { ...status, availableRuntimes: status.availableRuntimes.map((runtime) => runtime.id === 'claude'
      ? { ...runtime, defaultProvider: 'anthropic', defaultModel: 'sonnet-5.5', defaultReasoning: 'high' } : runtime) };
  };
  const pendingSaves = () => {
    const saves: Array<(result: { ok: true } | { ok: false; error: string }) => void> = [];
    vi.mocked(saveAgentOptions).mockImplementation(() => new Promise((resolve) => { saves.push(resolve); }));
    return saves;
  };
  const trigger = () => screen.getByRole('button', { name: /^Model settings:/ }).getAttribute('aria-label');

  it('shows a runtime pick before its save lands and keeps it once status reports it', async () => {
    let finish!: (result: { ok: true }) => void;
    vi.mocked(saveAgentOptions).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const view = openRuntimes();
    expect(warmRuntimeCatalog).toHaveBeenCalledWith('claude', undefined, { connectionId: 'local' });
    pickGroup('Claude');
    await waitFor(() => expect(trigger()).toMatch(/^Model settings: Claude/));
    expect(screen.queryByText('Saving…')).toBeNull();
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ runtime: 'claude' }));
    expect(storeState.refreshAgentStatus).not.toHaveBeenCalled();
    await act(async () => finish({ ok: true }));
    // The model picked with it goes to the runtime just saved.
    await waitFor(() => expect(saveAgentOptions).toHaveBeenLastCalledWith({ model: 'opus-5.5', expectedRuntime: 'claude' }));
    expect(storeState.refreshAgentStatus).toHaveBeenCalledOnce();
    storeState.agentStatus = { ...storeState.agentStatus as object, runtime: 'claude', label: 'Claude' };
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    expect(trigger()).toMatch(/^Model settings: Claude/);
  });

  it('takes a failed runtime pick back and says why', async () => {
    vi.mocked(toast.error).mockClear();
    vi.mocked(saveAgentOptions).mockResolvedValue({ ok: false, error: 'Unknown runtime: claude' });
    openRuntimes();
    pickGroup('Claude');
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledWith({ runtime: 'claude' }));
    await waitFor(() => expect(trigger()).toMatch(/^Model settings: Kiro/));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Couldn’t switch runtime', { description: 'Unknown runtime: claude' });
    expect(storeState.refreshAgentStatus).toHaveBeenCalled();
  });

  it('shows the model and effort status will report for the picked runtime, so they stay put when it does', async () => {
    withClaudeDefaults();
    const view = openRuntimes();
    expect(warmRuntimeCatalog).toHaveBeenCalledWith('claude', 'anthropic', { connectionId: 'local' });
    await pickIn('Claude', 'Sonnet 5.5');
    await waitFor(() => expect(trigger()).toBe('Model settings: Claude, Sonnet 5.5, High effort'));
    await waitFor(() => expect(storeState.refreshAgentStatus).toHaveBeenCalled());
    storeState.agentStatus = { ...storeState.agentStatus as object, runtime: 'claude', label: 'Claude', provider: 'anthropic', model: 'sonnet-5.5', reasoning: 'high' };
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));
    expect(trigger()).toBe('Model settings: Claude, Sonnet 5.5, High effort');
  });

  it('follows status once the saved pick has reloaded it, whichever runtime it names', async () => {
    const saves = pendingSaves();
    const view = openRuntimes();
    pickGroup('Claude');
    await waitFor(() => expect(saves).toHaveLength(1));
    // Status reloaded before this save landed still shows the pick.
    storeState.agentStatus = { ...storeState.agentStatus as object };
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    expect(trigger()).toMatch(/^Model settings: Claude/);
    await act(async () => saves[0]({ ok: true }));
    // Another window set the default back to Kiro before this status reload.
    storeState.agentStatus = { ...storeState.agentStatus as object };
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    expect(trigger()).toMatch(/^Model settings: Kiro/);
    await waitFor(() => expect(saves).toHaveLength(2));
    await act(async () => saves[1]({ ok: false, error: 'The active runtime is now Kiro.' }));
    await pickIn('Kiro', 'Sonnet 5.5');
    await waitFor(() => expect(saveAgentOptions).toHaveBeenLastCalledWith({ model: 'sonnet-5.5', expectedRuntime: 'kiro' }));
  });

  it('drops a runtime pick when status goes, as when Home moves to another backend', async () => {
    pendingSaves();
    const view = openRuntimes();
    await pickIn('Claude', 'Sonnet 5.5');
    const status = storeState.agentStatus;
    storeState.agentStatus = null;
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    storeState.agentStatus = { ...status as object, runtime: 'kiro' };
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    expect(trigger()).toMatch(/^Model settings: Kiro/);
  });

  it('sends a digest follow-up on the picked runtime once its save lands', async () => {
    createChildChat.mockClear();
    withClaudeDefaults();
    const saves = pendingSaves();
    openRuntimes('digest-1');
    await pickIn('Claude', 'Sonnet 5.5');
    await waitFor(() => expect(trigger()).toBe('Model settings: Claude, Sonnet 5.5, High effort'));
    fireEvent.change(composerTextarea(), { target: { value: 'Explain this' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(createChildChat).not.toHaveBeenCalled();
    await act(async () => saves[0]({ ok: true }));
    await waitFor(() => expect(createChildChat).toHaveBeenCalledWith('digest-1', 'Explain this', expect.objectContaining({
      runtimeId: 'claude', providerId: 'anthropic', modelId: 'sonnet-5.5', reasoning: 'high',
    }), expect.any(Object)));
  });

  it('keeps the draft when the runtime pick it waited for does not save', async () => {
    createChildChat.mockClear();
    vi.mocked(toast.error).mockClear();
    const saves = pendingSaves();
    openRuntimes('digest-1');
    await pickIn('Claude', 'Sonnet 5.5');
    fireEvent.change(composerTextarea(), { target: { value: 'Explain this' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(saves).toHaveLength(1));
    await act(async () => saves[0]({ ok: false, error: 'Unknown runtime: claude' }));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Couldn’t switch runtime', { description: 'Unknown runtime: claude' });
    expect(createChildChat).not.toHaveBeenCalled();
    expect(composerTextarea().value).toBe('Explain this');
    expect(trigger()).toMatch(/^Model settings: Kiro/);
  });
});

// As in a chat (TPane.drop.test): an image the new thread's model can't read
// is held before the send, with the reason on the attachment row.
describe('ManageComposer images the model can’t read', () => {
  const capabilities = {
    modes: false, permissions: false, models: true, providerModels: false, reasoning: false,
    apiKeys: false, warmSessions: true, saveContext: false, spawnBranches: false,
  };
  // Opus lists no image input, Sonnet lists it, Haiku's entry says nothing.
  const kiroModels = [
    { id: 'opus-5.5', label: 'Opus 5.5', imageInput: false },
    { id: 'sonnet-5.5', label: 'Sonnet 5.5', imageInput: true },
    { id: 'haiku-5', label: 'Haiku 5' },
  ];
  const codexModels = [{ id: 'gpt-5-codex', label: 'GPT-5 Codex', isDefault: true, imageInput: false }];
  const status = (model: string) => ({
    runtime: 'kiro', label: 'Kiro', model, hasRequiredKey: true, capabilities,
    availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }, { id: 'codex', label: 'Codex', available: true }],
  });
  const shot = { name: 'shot.png', absPath: '/tmp/.attachments/shot.png', relPath: '.attachments/shot.png' };

  beforeEach(() => {
    __resetManageComposerSessionStateForTests();
    // Reduced motion confirms menu picks without the blink delay.
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    createThread.mockClear();
    sendMessage.mockClear();
    storeState.availableModes = [];
    storeState.projects = [{ id: 'ws1', name: 'Workspace', cwd: '/tmp', artifacts: [] }];
    storeState.agentStatus = status('opus-5.5');
    vi.mocked(fetchRuntimeCatalog).mockImplementation(async (runtime) => (
      { models: runtime === 'codex' ? codexModels : kiroModels, providers: [], capabilities }) as never);
    vi.mocked(saveAgentOptions).mockReset().mockResolvedValue({ ok: true });
    vi.mocked(importWorkspaceFileUpload).mockReset().mockResolvedValue({
      name: 'shot', filePath: '.attachments/shot.png', displayName: 'shot.png', size: 5,
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(fetchRuntimeCatalog).mockReset().mockResolvedValue({ models: [], providers: [], capabilities: null } as never);
    vi.mocked(listPrimaryAgentDefinitions).mockReset().mockResolvedValue([]);
  });

  async function renderWithImage(props: { enableAgentSelect?: boolean } = {}) {
    const view = render(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} {...props} />);
    await screen.findByRole('textbox');
    fireEvent.click(screen.getByRole('button', { name: 'Attach file' }));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] },
    });
    await screen.findByAltText('shot.png');
    return view;
  }
  const heldSend = () => screen.getByRole('button', { name: 'Send. Remove the image or switch model' });
  const trigger = () => screen.getByRole('button', { name: /^Model settings:/ }).getAttribute('aria-label');

  it('holds the button and the keyboard send, says why on the row, and lets go once a model that reads images is picked', async () => {
    const view = await renderWithImage();
    const reason = await screen.findByText('Opus 5.5 can’t read images');
    expect(reason.closest('[role="status"]')).toBeTruthy();
    expect(document.querySelector('.t-att-pending-item[data-blocked] img')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove image' })).toBeTruthy();
    expect(heldSend().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(heldSend());
    fireEvent.keyDown(composerTextarea(), { key: 'Enter' });
    await act(async () => {});
    expect(createThread).not.toHaveBeenCalled();
    expect(screen.getByAltText('shot.png')).toBeTruthy();

    // Switch model opens the picker these new chats take their model from.
    fireEvent.click(screen.getByRole('button', { name: 'Switch model' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Sonnet 5.5' }));
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledWith({ model: 'sonnet-5.5', expectedRuntime: 'kiro' }));
    storeState.agentStatus = status('sonnet-5.5');
    view.rerender(<ManageComposer workspaceId="ws1" onSubmitted={vi.fn()} />);
    expect(screen.queryByText(/can’t read images/)).toBeNull();
    expect(document.querySelector('.t-att-pending-item[data-blocked]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send (Enter)' }).getAttribute('aria-disabled')).toBeNull();
    fireEvent.keyDown(composerTextarea(), { key: 'Enter' });
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('new-node-id', expect.stringContaining('shot.png'),
      expect.objectContaining({ attachments: [shot] })));
  });

  it('holds at once for a runtime picked here, before its save lands', async () => {
    storeState.agentStatus = status('sonnet-5.5');
    vi.mocked(saveAgentOptions).mockImplementation(() => new Promise(() => {}));
    await renderWithImage();
    expect(screen.queryByText(/can’t read images/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Model settings:/ }));
    await pickIn('Codex', 'GPT-5 Codex');
    expect(await screen.findByText('GPT-5 Codex can’t read images')).toBeTruthy();
    expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ runtime: 'codex' });
    expect(heldSend().getAttribute('aria-disabled')).toBe('true');
  });

  it('sends an image to a model whose catalog says nothing about images', async () => {
    storeState.agentStatus = status('haiku-5');
    await renderWithImage();
    // The catalog is in: the trigger names the model from it.
    await waitFor(() => expect(trigger()).toBe('Model settings: Kiro, Haiku 5'));
    expect(screen.queryByText(/can’t read images/)).toBeNull();
    expect(document.querySelector('.t-att-pending-item[data-blocked]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send (Enter)' }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('new-node-id', expect.stringContaining('shot.png'),
      expect.objectContaining({ attachments: [shot] })));
  });

  it('checks a picked custom agent’s own model, which the model picker does not change', async () => {
    // New chats default to a model that reads images; the agent runs one that can't.
    storeState.agentStatus = { ...status('sonnet-5.5'), capabilities: { ...capabilities, modes: true }, customAgentsEnabled: true };
    vi.mocked(listPrimaryAgentDefinitions).mockResolvedValue([{
      backendConnectionId: 'local',
      definition: {
        version: 1, id: 'agent-reviewer', ownerUserId: 'owner', scope: 'workspace', workspaceId: 'ws1',
        name: 'Reviewer', description: 'Reviews.', instructions: 'Review.',
        runtimeProfile: { version: 1, runtimeId: 'codex', modelId: 'gpt-5-codex' },
        fallbackChain: [], toolRefs: [], skillRefs: [], mcpServerRefs: [], permissionPolicy: null,
        contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
          allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 },
        defaultRunTtlMs: null, status: 'enabled', revision: 1, createdAt: 1, updatedAt: 2,
      },
    }] as never);
    await renderWithImage({ enableAgentSelect: true });
    expect(screen.queryByText(/can’t read images/)).toBeNull();
    fireEvent.click(screen.getByTitle(/Switch agent/));
    fireEvent.click(await screen.findByText('Reviewer'));
    expect(await screen.findByText('GPT-5 Codex can’t read images')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Switch model' })).toBeNull();
    fireEvent.click(heldSend());
    await act(async () => {});
    expect(createThread).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove image' }));
    expect(screen.queryByAltText('shot.png')).toBeNull();
    fireEvent.change(composerTextarea(), { target: { value: 'Review this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send (Enter)' }));
    await waitFor(() => expect(bindPendingPrimaryAgent).toHaveBeenCalledWith('new-node-id',
      { workspaceId: 'ws1', backendConnectionId: 'local', definitionId: 'agent-reviewer' }));
  });
});
