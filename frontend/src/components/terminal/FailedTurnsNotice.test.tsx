import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FailedTurnsNotice from './FailedTurnsNotice';
import type { ChatNodeState } from '../../state/chatTypes';

vi.mock('../../state/chatStore', () => ({
  useChatProjects: vi.fn(),
  useChatActions: vi.fn(),
  useStructuralSelector: vi.fn(),
}));

import * as chatStore from '../../state/chatStore';

const actions = { revealNode: vi.fn(), retryLastTurn: vi.fn(), markFailuresSeen: vi.fn() };
const failed = (nodeId: string, title: string, turn = 't1') => ({
  nodeId, projectId: 'p-1', kind: 'chat', title, messages: [], status: 'error', errorKind: 'provider_overloaded',
  errorTurnId: turn, errorCompletedAt: Date.now() - 60_000,
}) as unknown as ChatNodeState;

let nodes: Record<string, ChatNodeState> = {};
const notice = () => <React.StrictMode><FailedTurnsNotice /></React.StrictMode>;

describe('FailedTurnsNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    const ids = ['a', 'b', 'c', 'd'];
    const project = {
      id: 'p-1', name: 'WS', chatIds: ids, edges: [], createdAt: 0, activeTreeId: null,
      trees: ids.map((id) => ({ id: `t-${id}`, rootNodeId: id, lastActiveAt: 0, createdAt: 0 })),
    };
    nodes = { a: failed('a', 'Alpha'), b: failed('b', 'Beta'), c: failed('c', 'Gamma'), d: failed('d', 'Delta') };
    vi.mocked(chatStore.useChatProjects).mockReturnValue({ projects: [project], focusedNodeId: null } as never);
    vi.mocked(chatStore.useChatActions).mockReturnValue(actions as never);
    vi.mocked(chatStore.useStructuralSelector).mockImplementation(((selector: (n: unknown) => unknown) => selector(nodes)) as never);
    actions.retryLastTurn.mockResolvedValue(undefined);
  });

  it('says nothing for a single failed chat', () => {
    nodes = { a: failed('a', 'Alpha') };
    render(notice());
    expect(screen.queryByRole('region', { name: 'Failed chats' })).toBeNull();
  });

  it('Retry all retries every listed chat once, those behind "All 4" too, without opening them', async () => {
    const started: Array<() => void> = [];
    actions.retryLastTurn.mockImplementation(() => new Promise<void>((resolve) => { started.push(resolve); }));
    render(notice());
    expect(screen.queryByText('Delta')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry all' }));
    expect(actions.retryLastTurn.mock.calls.map(([id]) => id).sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(actions.revealNode).not.toHaveBeenCalled();
    // Gone while they start, so a second press cannot send them twice.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Failed chats' })).toBeNull());
    await act(async () => { for (const resolve of started) resolve(); });
  });

  it('lists a chat again when its retry could not start', async () => {
    render(notice());
    fireEvent.click(screen.getByRole('button', { name: 'Retry Alpha' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry Alpha' })).toBeTruthy());
    expect(actions.retryLastTurn).toHaveBeenCalledTimes(1);
  });

  it('hands the keyboard to the next row once a retried one leaves', async () => {
    actions.retryLastTurn.mockImplementation(() => new Promise<void>(() => {}));
    render(notice());
    const retry = screen.getByRole('button', { name: 'Retry Alpha' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry Beta' })));
  });

  it('Dismiss counts as looking at the failures', () => {
    render(notice());
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Beta' }));
    expect(actions.markFailuresSeen).toHaveBeenLastCalledWith(['b']);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss all' }));
    expect(actions.markFailuresSeen.mock.lastCall![0]).toHaveLength(4);
  });
});
