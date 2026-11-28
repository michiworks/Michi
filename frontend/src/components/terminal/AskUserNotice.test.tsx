import React from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import AskUserNotice from './AskUserNotice';
import { NoticeAnnounceContext } from './shellNoticeParts';
import type { ChatNodeState } from '../../state/chatTypes';
import type { AgentRunPermissionWait } from './agentRuns/agentRunPermissionWaits';

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../state/chatStore')>('../../state/chatStore');
  return {
    isAssistantConversation: actual.isAssistantConversation,
    useChatProjects: vi.fn(),
    useChatActions: vi.fn(),
    useChatPanes: vi.fn(),
    useNodesSelector: vi.fn(),
    useStructuralSelector: vi.fn(),
  };
});

const answerRun = vi.fn(() => Promise.resolve());
vi.mock('./agentRuns/agentRunPermissionWaits', async () => {
  const actual = await vi.importActual<typeof import('./agentRuns/agentRunPermissionWaits')>('./agentRuns/agentRunPermissionWaits');
  return { ...actual, useAgentRunPermissionWaits: vi.fn(() => []), useAnswerAgentRunPermission: () => answerRun };
});

import * as chatStore from '../../state/chatStore';
import * as runWaits from './agentRuns/agentRunPermissionWaits';
import { setPanePresenceDashboardVisible } from '../../state/panePresenceVisibility';

const actions = {
  revealNode: vi.fn(),
  resolvePermission: vi.fn((_nodeId: string, _optionId: string) => Promise.resolve(true)),
  resolveUserInputRequest: vi.fn((_nodeId: string, _answers: unknown[]) => Promise.resolve(true)),
};
const MINUTE = 60_000;

function askingNode(nodeId: string, title: string, requestId: number, since?: number): ChatNodeState {
  return {
    nodeId,
    kind: 'chat',
    chatId: nodeId,
    projectId: 'p-1',
    title,
    messages: [{ id: `${nodeId}-m1`, role: 'assistant', text: '' }],
    followUps: [],
    status: 'streaming',
    pendingUserInput: {
      requestId,
      questions: [{ question: `Pick one for ${title}?`, options: [], multiSelect: false }],
      answers: [],
      ...(since !== undefined ? { since } : {}),
    },
  } as unknown as ChatNodeState;
}

function approvingNode(nodeId: string, title: string, requestId: number, since?: number): ChatNodeState {
  return {
    ...askingNode(nodeId, title, requestId),
    pendingUserInput: null,
    pendingPermission: {
      requestId,
      title: `git push origin ${title}`,
      options: [
        { optionId: 'deny', name: 'Reject', kind: 'reject_once' },
        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'always', name: 'Always', kind: 'allow_always' },
      ],
      ...(since !== undefined ? { since } : {}),
    },
  } as unknown as ChatNodeState;
}

/** Feed a nodes map through the REAL selectors the component passes in. */
function withNodes(nodes: Record<string, ChatNodeState>) {
  const select = ((selector: (n: Record<string, ChatNodeState>) => unknown) => selector(nodes)) as never;
  vi.mocked(chatStore.useStructuralSelector).mockImplementation(select);
  vi.mocked(chatStore.useNodesSelector).mockImplementation(select);
}

function focusPane(nodeId: string | null) {
  vi.mocked(chatStore.useChatPanes).mockReturnValue({ focusedPane: nodeId } as never);
}

const card = () => screen.getByRole('region', { name: 'Needs you queue' });

describe('AskUserNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    vi.mocked(chatStore.useChatActions).mockReturnValue(actions as never);
    vi.mocked(chatStore.useChatProjects).mockReturnValue({ projects: [] } as never);
    vi.mocked(runWaits.useAgentRunPermissionWaits).mockReturnValue([]);
    focusPane(null);
    setPanePresenceDashboardVisible(false);
  });

  it('leaves out the conversation the user is in, and brings it back once they leave unanswered', async () => {
    withNodes({
      child: askingNode('child', 'A', 1),
      root: askingNode('root', 'B', 2),
    });
    focusPane('child');
    act(() => setPanePresenceDashboardVisible(true));
    const { container, rerender } = render(<AskUserNotice />);
    expect(card().textContent).toContain('Pick one for B?');
    expect(card().textContent).not.toContain('+1 more');

    // Answer took the user to the last one: the notice has nothing left to say.
    focusPane('root');
    withNodes({ root: askingNode('root', 'B', 2) });
    rerender(<AskUserNotice />);
    expect(screen.queryByRole('region', { name: 'Needs you queue' })).toBeNull();
    await waitFor(() => expect(container.querySelector('.ask-notice')).toBeNull());

    // Off the Dashboard page the pane is not in front of the user.
    act(() => setPanePresenceDashboardVisible(false));
    expect((await screen.findByRole('region', { name: 'Needs you queue' })).textContent).toContain('Pick one for B?');
  });

  it('puts questions and approvals in one queue, the longest wait on top, the rest listed with their ages', () => {
    const now = Date.now();
    withNodes({
      push: approvingNode('push', 'Push dev', 3, now - 8 * MINUTE - 5_000),
      bug: askingNode('bug', 'Bug triage', 2, now - 40 * MINUTE - 5_000),
      report: askingNode('report', 'Weekly report', 1, now - 130 * MINUTE - 5_000),
    });
    render(<AskUserNotice />);
    const head = within(card()).getByRole('heading');
    expect(head.textContent).toBe('Weekly report');
    expect(card().textContent).toContain('2h 10m');
    expect(card().textContent).toContain('Pick one for Weekly report?');
    expect(card().textContent).toContain('+2 more');
    const rows = within(card()).getAllByRole('button', { name: /waiting/ });
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Bug triage, question, waiting 40 minutes',
      'Push dev, approval, waiting 8 minutes',
    ]);
    expect(rows.map((row) => row.textContent)).toEqual(['Bug triage · question40m', 'Push dev · approval8m']);
    expect(within(card()).queryByRole('button', { name: /^All/ })).toBeNull();
  });

  it('lists three under the head, and all of them on request', () => {
    const now = Date.now();
    withNodes(Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id, index) => [id, askingNode(id, id.toUpperCase(), index, now - (10 - index) * MINUTE)])));
    render(<AskUserNotice />);
    expect(within(card()).getAllByRole('button', { name: /waiting/ })).toHaveLength(3);
    const all = within(card()).getByRole('button', { name: 'All 4' });
    expect(all.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(all);
    expect(within(card()).getAllByRole('button', { name: /waiting/ })).toHaveLength(4);
    expect(within(card()).getByRole('button', { name: 'Fewer' }).getAttribute('aria-expanded')).toBe('true');
    expect(actions.revealNode).not.toHaveBeenCalled();
  });

  it('answers an approval at its head with Deny or Allow once, as the slot would, and its title opens the conversation', () => {
    withNodes({ push: approvingNode('push', 'Push dev', 3, Date.now() - 8 * MINUTE) });
    render(<AskUserNotice />);
    expect(card().textContent).toContain('git push origin Push dev');
    const button = (name: string) => within(card()).getByRole('button', { name });
    expect(within(card()).getAllByRole('button')).toEqual([button('Open Push dev'), button('Shrink Needs you'), button('Deny'), button('Allow once')]);
    expect(document.activeElement).toBe(document.body);

    // The second click of a double click never answers.
    fireEvent.click(within(card()).getByRole('button', { name: 'Allow once' }), { detail: 2 });
    expect(actions.resolvePermission).not.toHaveBeenCalled();
    fireEvent.click(within(card()).getByRole('button', { name: 'Allow once' }), { detail: 1 });
    expect(actions.resolvePermission).toHaveBeenCalledWith('push', 'once');
    expect(actions.revealNode).not.toHaveBeenCalled();

    fireEvent.click(within(card()).getByRole('button', { name: 'Open Push dev' }));
    expect(actions.revealNode).toHaveBeenCalledTimes(1);
    expect(actions.revealNode).toHaveBeenCalledWith('push', { messageId: 'push-m1' });
  });

  it("answers Michi's own approval at its head with its choices, and shows what it risks", () => {
    const question = 'Create scheduled job “Digest”?\nPermissions: Trust: tools run without asking for approval\nPrompt: “Summarize.”';
    withNodes({
      job: {
        ...askingNode('job', 'Digest chat', 7),
        pendingUserInput: { requestId: 7, answers: [], questions: [{
          id: 'q1', question, header: 'Schedule', multiSelect: false, options: [{ label: 'Create' }, { label: 'Cancel' }],
          approval: {
            approve: 'Create', decline: 'Cancel', verb: 'Create', subject: 'Digest',
            facts: [{ icon: 'permissions', strong: 'Trust', text: 'runs tools without asking', tone: 'warn' }, { icon: 'workspace', text: 'Research' }],
          },
        }] },
      } as unknown as ChatNodeState,
    });
    render(<AskUserNotice />);
    expect(card().textContent).toContain('Create Digest');
    expect(card().textContent).not.toContain('Prompt:');
    expect(card().textContent).toContain('Trust runs tools without asking');
    expect(card().textContent).not.toContain('Research');
    expect(within(card()).queryByRole('button', { name: /answer the agent's question/ })).toBeNull();
    const choices = within(card()).getAllByRole('button', { name: /^(Cancel|Create)$/ });
    expect(choices).toEqual([within(card()).getByRole('button', { name: 'Cancel' }), within(card()).getByRole('button', { name: 'Create' })]);
    fireEvent.click(choices[1], { detail: 1 });
    expect(actions.resolveUserInputRequest).toHaveBeenCalledWith('job', [{ id: 'q1', question, answer: 'Create' }]);
    expect(actions.resolvePermission).not.toHaveBeenCalled();
  });

  it('shows what a runtime’s approval runs, its command and folder as the slot does, with Deny first', () => {
    const since = Date.now() - 8 * MINUTE;
    // Claude's shape: a generic title, the command in the detail, Allow sent before Deny.
    const claude = (toolCalls: unknown[]) => ({
      ...approvingNode('push', 'Push dev', 3, since),
      messages: [{ id: 'push-m1', role: 'assistant', text: '', toolCalls }],
      pendingPermission: {
        requestId: 3, toolCallId: 'tc-1', title: 'Approve Bash?', detail: 'git push origin dev', since,
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
      },
    }) as unknown as ChatNodeState;
    vi.mocked(chatStore.useChatProjects).mockReturnValue({ projects: [{ id: 'p-1', cwd: '/home/me/app' }] } as never);
    withNodes({ push: claude([]) });
    const { rerender } = render(<AskUserNotice />);
    expect(card().querySelector('.ask-notice-question')?.textContent).toBe('Approve Bash?');
    expect(card().querySelector('.ask-notice-detail')?.textContent).toBe('git push origin dev');
    const choices = within(card()).getAllByRole('button', { name: /^(Deny|Allow once)$/ });
    expect(choices).toEqual([within(card()).getByRole('button', { name: 'Deny' }), within(card()).getByRole('button', { name: 'Allow once' })]);

    // Its tool call read: what it is for, then the command and where it runs.
    withNodes({ push: claude([{ id: 'tc-1', title: 'Bash', status: 'pending', kind: 'execute', inputJson: JSON.stringify({ command: 'git push origin dev', description: 'Push the fix' }) }]) });
    rerender(<AskUserNotice />);
    expect(card().querySelector('.ask-notice-question')?.textContent).toBe('Push the fix');
    expect(card().querySelector('.ask-notice-detail')?.textContent).toBe('$ git push origin dev\n  in ~/app');
  });

  it('keeps an answer on its way busy, and takes a click again once it fails', async () => {
    let settle!: (landed: boolean) => void;
    actions.resolvePermission.mockReturnValueOnce(new Promise<boolean>((resolve) => { settle = resolve; }));
    withNodes({ push: approvingNode('push', 'Push dev', 3) });
    render(<AskUserNotice />);
    fireEvent.click(within(card()).getByRole('button', { name: 'Allow once' }));
    const sent = within(card()).getByRole('button', { name: 'Allow once…' });
    const deny = within(card()).getByRole('button', { name: 'Deny' });
    expect(sent.getAttribute('aria-busy')).toBe('true');
    expect(deny.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(deny);
    fireEvent.click(sent);
    expect(actions.resolvePermission).toHaveBeenCalledTimes(1);
    expect(actions.revealNode).not.toHaveBeenCalled();

    await act(async () => settle(false));
    expect(deny.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(deny);
    expect(actions.resolvePermission).toHaveBeenLastCalledWith('push', 'deny');
  });

  it('gives the keyboard back to where it was when the last approval is answered from the card', () => {
    withNodes({ push: approvingNode('push', 'Push dev', 3) });
    const view = () => <><input aria-label="Message" /><AskUserNotice /></>;
    const { rerender } = render(view());
    const input = screen.getByRole('textbox', { name: 'Message' });
    act(() => input.focus());
    act(() => within(card()).getByRole('button', { name: 'Allow once' }).focus());
    fireEvent.click(within(card()).getByRole('button', { name: 'Allow once' }));
    expect(actions.resolvePermission).toHaveBeenCalledWith('push', 'once');

    withNodes({ push: { ...approvingNode('push', 'Push dev', 3), pendingPermission: null } as ChatNodeState });
    rerender(view());
    expect(document.activeElement).toBe(input);
  });

  it('puts the keyboard on the title when the row it is on moves up to the head', () => {
    const now = Date.now();
    withNodes({ a: askingNode('a', 'A', 1, now - 30 * MINUTE), b: askingNode('b', 'B', 2, now - 20 * MINUTE) });
    const { rerender } = render(<AskUserNotice />);
    act(() => within(card()).getByRole('button', { name: /^B, question/ }).focus());

    // A was answered in its pane.
    withNodes({ b: askingNode('b', 'B', 2, now - 20 * MINUTE) });
    rerender(<AskUserNotice />);
    expect(document.activeElement).toBe(within(card()).getByRole('heading', { name: 'B' }));
  });

  it('answers an Agent Run’s request through the slot’s own path, in its place in the queue', () => {
    const wait = { key: 'run:r1:i1', nodeId: 'root', text: 'Read a file', detail: 'secrets.txt', since: Date.now() - 50 * MINUTE } as AgentRunPermissionWait;
    vi.mocked(runWaits.useAgentRunPermissionWaits).mockReturnValue([wait]);
    withNodes({ root: { ...askingNode('root', 'Release', 2, Date.now() - 5 * MINUTE) } });
    render(<AskUserNotice />);
    expect(card().querySelector('.ask-notice-question')?.textContent).toBe('Read a file');
    expect(card().querySelector('.ask-notice-detail')?.textContent).toBe('secrets.txt');
    expect(within(card()).getByRole('heading').textContent).toBe('Release');
    fireEvent.click(within(card()).getByRole('button', { name: 'Allow once' }));
    expect(answerRun).toHaveBeenCalledWith(wait, 'allow');
  });

  it('walks the queue: each Answer opens the next one after the last opened, and comes round again', () => {
    const now = Date.now();
    const nodes = { a: askingNode('a', 'A', 1, now - 30 * MINUTE), b: askingNode('b', 'B', 2, now - 20 * MINUTE), c: askingNode('c', 'C', 3, now - 10 * MINUTE) };
    withNodes(nodes);
    act(() => setPanePresenceDashboardVisible(true));
    const { rerender } = render(<AskUserNotice />);
    for (const [expected, landed] of [['a', 'a'], ['b', 'b'], ['c', 'c'], ['a', 'a']] as const) {
      fireEvent.click(within(card()).getByRole('button', { name: /answer the agent's question/ }));
      expect(actions.revealNode).toHaveBeenLastCalledWith(expected, { messageId: `${expected}-m1` });
      focusPane(landed);
      rerender(<AskUserNotice />);
    }
    expect(actions.revealNode).toHaveBeenCalledTimes(4);
  });

  it('a row opens only its own conversation', () => {
    const now = Date.now();
    withNodes({ a: askingNode('a', 'A', 1, now - 30 * MINUTE), push: approvingNode('push', 'Push dev', 3, now - 8 * MINUTE) });
    render(<AskUserNotice />);
    fireEvent.click(within(card()).getByRole('button', { name: /^Push dev, approval/ }));
    expect(actions.revealNode).toHaveBeenCalledTimes(1);
    expect(actions.revealNode).toHaveBeenCalledWith('push', { messageId: 'push-m1' });
  });

  it('says nothing and stays shrunk for what arrives in the conversation the user is in', async () => {
    const announce = vi.fn();
    const view = (ui: React.ReactElement) => <NoticeAnnounceContext.Provider value={announce}>{ui}</NoticeAnnounceContext.Provider>;
    withNodes({ root: askingNode('root', 'Release', 2) });
    focusPane('child');
    act(() => setPanePresenceDashboardVisible(true));
    const { rerender } = render(view(<AskUserNotice />));
    fireEvent.click(screen.getByRole('button', { name: 'Shrink Needs you' }));
    await screen.findByRole('button', { name: 'Needs you, 1' });

    withNodes({ root: askingNode('root', 'Release', 2), child: approvingNode('child', 'Here', 4) });
    rerender(view(<AskUserNotice />));
    focusPane(null);
    rerender(view(<AskUserNotice />));
    expect(await screen.findByRole('button', { name: 'Needs you, 2' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Needs you queue' })).toBeNull();
    expect(announce).not.toHaveBeenCalled();

    withNodes({ root: askingNode('root', 'Release', 2), child: approvingNode('child', 'Here', 4), other: approvingNode('other', 'Other', 5) });
    rerender(view(<AskUserNotice />));
    expect(await screen.findByRole('region', { name: 'Needs you queue' })).toBeTruthy();
    expect(announce).toHaveBeenCalledWith('Approval: Other');
  });

  it('clicking reveals the asking node at its ask', () => {
    withNodes({ child: askingNode('child', 'Deploy plan', 4) });
    render(<AskUserNotice />);
    fireEvent.click(within(card()).getByRole('heading'));
    expect(actions.revealNode).toHaveBeenCalledWith('child', { messageId: 'child-m1' });
  });

  it('names an ask in the agent’s conversation after the agent, and reveals it through revealNode', () => {
    const system = { id: 'sys', name: 'Assistant', system: 'assistant', chatIds: ['n-sys'], edges: [], trees: [{ id: 't-sys', rootNodeId: 'n-sys' }], activeTreeId: 't-sys', createdAt: 0 };
    vi.mocked(chatStore.useChatProjects).mockReturnValue({ projects: [system] } as never);
    withNodes({ 'n-sys': { ...askingNode('n-sys', 'Assistant conversation', 7), projectId: 'sys' } as ChatNodeState });
    render(<AskUserNotice />);
    fireEvent.click(screen.getByRole('button', { name: "Open Michi and answer the agent's question" }));
    expect(actions.revealNode).toHaveBeenCalledWith('n-sys', { messageId: 'n-sys-m1' });
  });

  it('slides in when an ask arrives; one pending at mount shows at once', () => {
    withNodes({});
    const { container, rerender, unmount } = render(<AskUserNotice />);
    expect(container.firstChild).toBeNull();
    withNodes({ child: askingNode('child', 'Deploy plan', 4) });
    rerender(<AskUserNotice />);
    const arriving = card().parentElement as HTMLElement;
    expect(arriving.style.transform).toContain('translateX(100%)');
    unmount();

    render(<AskUserNotice />);
    const shell = card().parentElement as HTMLElement;
    expect(shell.style.transform).not.toContain('100%');
    expect(shell.style.opacity).toBe('1');
  });

  it('shrinks to a tab without navigating, and a new question opens it again', async () => {
    withNodes({ child: askingNode('child', 'Deploy plan', 4) });
    const { rerender } = render(<AskUserNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Shrink Needs you' }));
    expect(actions.revealNode).not.toHaveBeenCalled();
    const tab = await screen.findByRole('button', { name: 'Needs you, 1' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Needs you queue' })).toBeNull());
    expect(tab.textContent).toContain('1');

    withNodes({ child: askingNode('child', 'Deploy plan', 4), root: askingNode('root', 'Release', 5) });
    rerender(<AskUserNotice />);
    expect(await screen.findByRole('region', { name: 'Needs you queue' })).toBeTruthy();
  });

  it('closes when the last wait is answered, no longer a target while it leaves', async () => {
    withNodes({ child: approvingNode('child', 'Deploy plan', 4) });
    const { container, rerender } = render(<AskUserNotice />);
    withNodes({ child: { ...approvingNode('child', 'Deploy plan', 4), pendingPermission: null } as ChatNodeState });
    rerender(<AskUserNotice />);

    const leaving = container.querySelector('.ask-notice') as HTMLElement;
    expect(leaving).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Needs you queue' })).toBeNull();
    expect(leaving.getAttribute('aria-hidden')).toBe('true');
    expect(leaving.hasAttribute('inert')).toBe(true);
    fireEvent.click(leaving.querySelector('.ask-notice-head') as HTMLElement);
    fireEvent.click(leaving.querySelector('.ask-notice-cta') as HTMLElement);
    expect(actions.revealNode).not.toHaveBeenCalled();
    expect(actions.resolvePermission).not.toHaveBeenCalled();
    await waitFor(() => expect(container.querySelector('.ask-notice')).toBeNull());
  });

  it('exposes a keyboard/AT-reachable Answer button that navigates exactly once', () => {
    withNodes({ child: askingNode('child', 'Deploy plan', 4) });
    render(<AskUserNotice />);

    fireEvent.click(screen.getByRole('button', { name: /answer the agent's question/i }));

    // stopPropagation keeps the head's onClick from firing a second navigation.
    expect(actions.revealNode).toHaveBeenCalledTimes(1);
  });

  it('keeps the keyboard: shrinking lands on the tab, opening on the title, and Esc shrinks', async () => {
    withNodes({ child: askingNode('child', 'Deploy plan', 4) });
    render(<AskUserNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Shrink Needs you' }));
    const tab = await screen.findByRole('button', { name: 'Needs you, 1' });
    await waitFor(() => expect(document.activeElement).toBe(tab));
    expect(tab.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(tab);
    const title = await screen.findByRole('heading', { name: 'Deploy plan' });
    await waitFor(() => expect(document.activeElement).toBe(title));
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(await screen.findByRole('button', { name: 'Needs you, 1' })).toBeTruthy();
  });

  it('opens again for a new approval under an old request number', async () => {
    const push = (toolCallId: string) => {
      const node = approvingNode('push', 'Push dev', 4);
      return { ...node, pendingPermission: { ...node.pendingPermission!, toolCallId } } as ChatNodeState;
    };
    withNodes({ push: push('tc-1') });
    const { rerender } = render(<AskUserNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Shrink Needs you' }));
    await screen.findByRole('button', { name: 'Needs you, 1' });
    withNodes({ push: push('tc-2') });
    rerender(<AskUserNotice />);
    expect(await screen.findByRole('region', { name: 'Needs you queue' })).toBeTruthy();
  });

  it('stays shrunk for the same questions after a reload of the window', async () => {
    withNodes({ child: askingNode('child', 'Deploy plan', 4) });
    const { unmount } = render(<AskUserNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Shrink Needs you' }));
    await screen.findByRole('button', { name: 'Needs you, 1' });
    unmount();
    render(<AskUserNotice />);
    expect(screen.getByRole('button', { name: 'Needs you, 1' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Needs you queue' })).toBeNull();
  });
});
