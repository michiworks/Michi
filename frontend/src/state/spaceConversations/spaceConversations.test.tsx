import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  activeProjectId: 'w1' as string | null,
  selectProject: vi.fn(),
  createThread: vi.fn(),
  sendMessage: vi.fn(),
  recordStartedConversation: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../chatStore', () => ({
  useChatProjects: () => ({ activeProjectId: mocks.activeProjectId, activeProject: mocks.activeProjectId ? { id: mocks.activeProjectId } : null }),
  useChatActions: () => ({ selectProject: mocks.selectProject, createThread: mocks.createThread, sendMessage: mocks.sendMessage }),
}));
vi.mock('../../services/api/spacesHome', () => ({ recordStartedConversation: mocks.recordStartedConversation }));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));
import { useSpaceConversationRunner } from './runner';
import {
  closeNewChatSheet, currentScope, openNewChatSheet, readSpaceConversations, registerSpaceScope,
  requestSpaceConversation, resetSpaceConversationsForTests, lastUsedWorkspaceId,
} from './store';

const scope = { backendConnectionId: 'local', pageId: 'p1', workspaceId: 'w1', workspaceName: 'rabbitholes', pageTitle: 'Michi 0.9 发布' };
const start = { text: '把 Intel 机器手测的步骤写出来', workspaceId: 'w2', backendConnectionId: 'local', startedFromPageId: 'p1' };

beforeEach(() => {
  resetSpaceConversationsForTests();
  mocks.activeProjectId = 'w1';
  for (const fn of [mocks.selectProject, mocks.createThread, mocks.sendMessage, mocks.recordStartedConversation, mocks.toastError]) fn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the new-chat sheet store', () => {
  it('opens on the page on screen, in its workspace, or on Home in the last workspace used', () => {
    expect(openNewChatSheet()).toBe(false);
    const page = registerSpaceScope(scope);
    expect(openNewChatSheet({ text: 'Prefilled' })).toBe(true);
    expect(readSpaceConversations().sheet).toMatchObject({ scopeId: page.id, workspaceId: 'w1', text: 'Prefilled' });
    page.release();
    expect(readSpaceConversations().sheet).toBeNull();

    requestSpaceConversation(start);
    expect(lastUsedWorkspaceId()).toBe('w2');
    const home = registerSpaceScope({ ...scope, pageId: 'home', workspaceId: null, workspaceName: null, pageTitle: 'Home' });
    expect(currentScope()?.id).toBe(home.id);
    openNewChatSheet();
    expect(readSpaceConversations().sheet?.workspaceId).toBe('w2');
    openNewChatSheet({ text: 'From a next step', workspaceId: 'w3' });
    expect(readSpaceConversations().sheet).toMatchObject({ workspaceId: 'w3', text: 'From a next step' });
    closeNewChatSheet();
    expect(readSpaceConversations().sheet).toBeNull();
  });
});

describe('starting a conversation from a Space', () => {
  it('switches to its workspace, creates an ordinary thread, sends the message, then records the page it started from', async () => {
    mocks.createThread.mockReturnValue('n-new');
    mocks.recordStartedConversation.mockRejectedValueOnce(Object.assign(new Error('not yet'), { status: 404 })).mockResolvedValue(undefined);
    const { rerender } = renderHook(() => useSpaceConversationRunner());
    act(() => { requestSpaceConversation(start); });
    expect(mocks.selectProject).toHaveBeenCalledWith('w2');
    expect(mocks.createThread).not.toHaveBeenCalled();

    mocks.activeProjectId = 'w2';
    rerender();
    expect(mocks.createThread).toHaveBeenCalledTimes(1);
    expect(mocks.createThread).toHaveBeenCalledWith();
    expect(mocks.sendMessage).toHaveBeenCalledWith('n-new', start.text);
    expect(readSpaceConversations().pending).toEqual([]);
    // Space activity lists it once the backend has the conversation.
    await waitFor(() => expect(mocks.recordStartedConversation).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(mocks.recordStartedConversation).toHaveBeenLastCalledWith('n-new', 'p1', 'local');
    rerender();
    expect(mocks.createThread).toHaveBeenCalledTimes(1);
  });

  it('keeps the chat when its start cannot be recorded, without a toast', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.createThread.mockReturnValue('n-new');
    mocks.recordStartedConversation.mockRejectedValue(Object.assign(new Error('page gone'), { status: 400 }));
    renderHook(() => useSpaceConversationRunner());
    act(() => { requestSpaceConversation({ ...start, workspaceId: 'w1' }); });
    expect(mocks.sendMessage).toHaveBeenCalledWith('n-new', start.text);
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(mocks.recordStartedConversation).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('gives up when the workspace never becomes active', () => {
    vi.useFakeTimers();
    renderHook(() => useSpaceConversationRunner());
    act(() => { requestSpaceConversation(start); });
    act(() => { vi.advanceTimersByTime(5_001); });
    expect(readSpaceConversations().pending).toHaveLength(0);
    expect(mocks.toastError).toHaveBeenCalled();
    expect(mocks.createThread).not.toHaveBeenCalled();
  });
});
