import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  nodes: {} as Record<string, unknown>,
  activeProjectId: 'w2' as string | null,
  revealBackendNode: vi.fn(),
}));

vi.mock('../../../MentionEditor', () => import('../../../../test/mentionEditorStub'));
vi.mock('../../../../state/chatStore', () => ({
  useChatProjects: () => ({
    activeProjectId: mocks.activeProjectId,
    agentStatus: { label: 'Kiro', availableRuntimes: [{ id: 'kiro', label: 'Kiro' }] },
    projects: [
      { id: 'w1', name: 'rabbitholes' },
      { id: 'w2', name: 'agent-desk' },
      { id: 'w3', name: 'old', archivedAt: 1 },
      { id: 'sys', name: 'Assistant', system: true, settings: { system: 'assistant' } },
    ],
  }),
  useChatActions: () => ({ revealBackendNode: mocks.revealBackendNode }),
  useNodesSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector(mocks.nodes),
}));
vi.mock('../../../../state/assistant/systemWorkspace', () => ({ isSystemWorkspace: (project?: { system?: boolean }) => Boolean(project?.system) }));
import { NewChatSheetSlot } from './SpaceConversationSlot';
import {
  openNewChatSheet, readSpaceConversations, resetSpaceConversationsForTests,
} from '../../../../state/spaceConversations/store';

const pageScope = { backendConnectionId: 'local', pageId: 'p1', workspaceId: 'w1', workspaceName: 'rabbitholes', pageTitle: 'Michi 0.9 发布' };
const homeScope = { backendConnectionId: 'local', pageId: 'home', workspaceId: null, workspaceName: null, pageTitle: 'Home' };

beforeEach(() => {
  resetSpaceConversationsForTests();
  mocks.nodes = {};
  mocks.activeProjectId = 'w2';
  mocks.revealBackendNode.mockReset().mockResolvedValue(true);
});

describe('Start a task sheet', () => {
  it('opens on the page in its workspace, with the runtime of the global settings, and starts on Start', async () => {
    render(<NewChatSheetSlot scope={pageScope} />);
    expect(screen.queryByRole('region', { name: 'Start a task' })).toBeNull();
    act(() => { openNewChatSheet(); });
    const sheet = await screen.findByRole('region', { name: 'Start a task' });
    expect(within(sheet).getByRole('button', { name: 'Workspace: rabbitholes' })).toBeTruthy();
    expect(sheet.textContent).toContain('Kiro · your global settings');
    expect(sheet.textContent).toContain('Follow the chat and replies on the chat page');
    const start = within(sheet).getByRole('button', { name: 'Start' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);

    const input = await within(sheet).findByRole('textbox');
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: '  把 Intel 机器手测的步骤写出来 ' } });
    fireEvent.click(start);
    expect(readSpaceConversations().pending).toEqual([expect.objectContaining({
      text: '把 Intel 机器手测的步骤写出来', workspaceId: 'w1',
    })]);
    expect(screen.queryByRole('region', { name: 'Start a task' })).toBeNull();
  });

  it('starts in the last workspace on Home, lets you pick another, and sends on Enter', async () => {
    localStorage.setItem('michi:v1:space-new-chat-workspace', 'w2');
    mocks.activeProjectId = 'w1';
    render(<NewChatSheetSlot scope={homeScope} />);
    act(() => { openNewChatSheet(); });
    const sheet = await screen.findByRole('region', { name: 'Start a task' });
    const chip = within(sheet).getByRole('button', { name: 'Workspace: agent-desk' });
    fireEvent.click(chip);
    const menu = screen.getByRole('menu', { name: 'Start the chat in' });
    expect(within(menu).queryByText('old')).toBeNull();
    expect(within(menu).queryByText('Assistant')).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'rabbitholes' }));
    expect(within(sheet).getByRole('button', { name: 'Workspace: rabbitholes' })).toBeTruthy();

    const input = await within(sheet).findByRole('textbox');
    fireEvent.change(input, { target: { value: 'Run the rollback cases' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(readSpaceConversations().pending[0]).toMatchObject({ workspaceId: 'w1' });
  });

  it('takes a next step’s text and closes on Escape or ×, giving focus back to what opened it', async () => {
    render(<><button type="button">Start a task from this page</button><NewChatSheetSlot scope={pageScope} /></>);
    const opener = screen.getByRole('button', { name: 'Start a task from this page' });
    opener.focus();
    act(() => { openNewChatSheet({ text: '跑完增量读取的事务回滚、跨工作区移动两个用例' }); });
    const sheet = await screen.findByRole('region', { name: 'Start a task' });
    const input = await within(sheet).findByRole('textbox') as HTMLTextAreaElement;
    expect(input.value).toBe('跑完增量读取的事务回滚、跨工作区移动两个用例');
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Start a task' })).toBeNull();
    expect(document.activeElement).toBe(opener);
    act(() => { openNewChatSheet(); });
    const close = within(await screen.findByRole('region', { name: 'Start a task' })).getByRole('button', { name: 'Close' });
    close.focus();
    fireEvent.click(close);
    expect(screen.queryByRole('region', { name: 'Start a task' })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
