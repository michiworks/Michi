import { fireEvent, render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatNodeState, SubagentInfo } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';
import { PaneMessageList } from './PaneMessageList';

vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => <span>{text}</span>,
}));

/** Kiro V2 crew stages, launched by a chip of a turn this window has not loaded. */
const stage = (sessionId: string, patch: Partial<SubagentInfo> = {}): SubagentInfo => ({
  sessionId, sessionName: sessionId, agentName: 'kiro_default', initialQuery: `Research ${sessionId}`,
  status: 'terminated', group: 'crew', dependsOn: [], parentToolCallId: 'toolu_crew', ...patch,
});

const node = (latest: ChatNodeState['messages'][number]): ChatNodeState => ({
  nodeId: 'carry-node', kind: 'chat', chatId: null, projectId: 'carry-ws', status: 'streaming', messagesLoaded: true, followUps: [],
  messages: [
    { id: 'u1', role: 'user', text: 'Research the runtimes.', toolCalls: [] },
    { id: 'a1', role: 'assistant', text: 'Here is what the crew found.', toolCalls: [], subagents: [stage('kiro', { outcome: 'cancelled' }), stage('codex', { outcome: 'cancelled' })] },
    { id: 'u2', role: 'user', text: 'Rebase it onto dev.', toolCalls: [] },
    latest,
  ],
});

/** The list's frame for one message: its MessageBlock and inline roster. */
const frame = (messageId: string) => document.querySelector(`.terminal-message-frame[data-msg-id="${messageId}"]`) as HTMLElement;

/** How many of a card's seats carry each mark. */
function marks(card: HTMLElement | null) {
  const counts: Record<string, number> = {};
  for (const row of card?.querySelectorAll<HTMLElement>('.seat[data-mark]') ?? []) counts[row.dataset.mark!] = (counts[row.dataset.mark!] ?? 0) + 1;
  return counts;
}

function inlineRoster(state: ChatNodeState, messageId: string) {
  render(
    <PaneMessageList
      node={state}
      prefs={DEFAULT_PREFS}
      contentStyle={{}}
      streaming
      onRetryTurn={() => {}}
      onContinueFollowUp={() => {}}
      onBranchFollowUp={() => {}}
    />,
  );
  return within(frame(messageId)).queryByTestId('at-work-card');
}

describe('PaneMessageList inline subagents', () => {
  it('the latest turn does not list agents that ended in an earlier turn', () => {
    const state = node({ id: 'a2', role: 'assistant', text: 'Rebasing.', toolCalls: [], streaming: true, subagents: [stage('codex'), stage('kiro')] });
    expect(inlineRoster(state, 'a2')).toBeNull();
    expect(marks(within(frame('a1')).getByTestId('at-work-card'))).toEqual({ stopped: 2 });
  });

  it('moves the one roster down to the turn that set an agent working again', () => {
    const state = node({ id: 'a2', role: 'assistant', text: 'Asking again.', toolCalls: [], streaming: true, subagents: [stage('codex'), stage('kiro', { status: 'working' })] });
    const roster = inlineRoster(state, 'a2');
    // codex keeps the outcome its earlier turn recorded.
    expect(marks(roster)).toEqual({ running: 1, stopped: 1 });
    expect(within(frame('a1')).queryByTestId('at-work-card')).toBeNull();
  });

  /** Claude Agent calls, each launched by its own chip in the launch turn. */
  const agent = (sessionId: string, patch: Partial<SubagentInfo> = {}): SubagentInfo => ({
    sessionId, sessionName: sessionId, agentName: 'Explore', initialQuery: `Check ${sessionId}`, description: `Check ${sessionId}`,
    status: 'terminated', background: true, group: '', dependsOn: [], parentToolCallId: `t-${sessionId}`, ...patch,
  });
  const done = (sessionId: string) => agent(sessionId, { outcome: 'completed', result: `${sessionId} is in dev` });
  const launch = (ids: string[], patch: Partial<SubagentInfo> = {}): ChatNodeState['messages'][number] => ({
    id: 'a1', role: 'assistant', text: 'The agents are reading them.', subagents: ids.map((id) => agent(id, patch)),
    toolCalls: ids.map((id) => ({ id: `t-${id}`, title: 'Agent', kind: 'tool', status: 'completed' })),
  });
  const conversation = (messages: ChatNodeState['messages']): ChatNodeState => ({
    nodeId: 'bg-node', kind: 'chat', chatId: null, projectId: 'bg-ws', status: 'idle', messagesLoaded: true, followUps: [],
    messages: [{ id: 'u1', role: 'user', text: 'Check the worktrees.', toolCalls: [] }, ...messages],
  });

  it('shows background agents reporting one turn at a time as one roster under the newest report', () => {
    const state = conversation([
      launch(['w', 'x', 'y', 'z']),
      { id: 'a2', role: 'assistant', text: 'w is summarized.', toolCalls: [], subagents: [done('w'), agent('x'), agent('y'), agent('z')] },
      { id: 'a3', role: 'assistant', text: 'x reported.', toolCalls: [], subagents: [done('x'), agent('y'), agent('z')] },
      { id: 'a4', role: 'assistant', text: 'y reported.', toolCalls: [], subagents: [done('y'), agent('z')] },
    ]);
    const roster = inlineRoster(state, 'a4');
    expect(document.querySelectorAll('[data-testid="at-work-card"]')).toHaveLength(1);
    // Each agent counted once, from its newest copy: three reported, one still runs.
    expect(marks(roster)).toEqual({ running: 1, done: 3 });
  });

  it("counts every background agent when a later turn's roster carries only the ones that reported in it", () => {
    // Claude's tracker sends one agent per update: bucket 3's completion turn holds 4 of the 8.
    const ids = ['1', '2', '3', '4', '5', '6', '7', '8'];
    const state = conversation([
      launch(ids),
      { id: 'a2', role: 'assistant', text: 'Bucket 3 is done.', toolCalls: [], subagents: [done('3'), agent('8'), agent('5'), agent('2')] },
    ]);
    const roster = inlineRoster(state, 'a2');
    // Six seats, those running, then what is left by state.
    expect(marks(roster)).toEqual({ running: 6 });
    fireEvent.click(within(roster!).getByRole('button', { name: '1 running' }));
    expect(marks(roster)).toEqual({ running: 7, done: 1 });
    expect(within(frame('a1')).queryByTestId('at-work-card')).toBeNull();
  });

  // Owner 2026-12-15: once all are Done the meta line counts them, under the reply that ends the run.
  it('counts a roster whose agents are all Done on the meta line of the reply that ends its run', () => {
    const state = conversation([
      launch(['w', 'x']),
      { id: 'a2', role: 'assistant', text: 'Both reported.', toolCalls: [], subagents: [done('w'), done('x')] },
      { id: 'a3', role: 'assistant', text: 'All set.', toolCalls: [] },
    ]);
    expect(inlineRoster(state, 'a2')).toBeNull();
    expect(document.querySelectorAll('[data-testid="at-work-card"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid="message-subagents-meta"]')).toHaveLength(1);
    expect(within(frame('a3')).getByTestId('message-subagents-meta').textContent).toBe('2 agents');
  });

  it('counts the agents a turn waited for on its meta line once all are Done', () => {
    const state = conversation([launch(['w', 'x'], { background: undefined, outcome: 'completed' })]);
    expect(inlineRoster(state, 'a1')).toBeNull();
    expect(within(frame('a1')).getByTestId('message-subagents-meta').textContent).toBe('2 agents');
  });
});
