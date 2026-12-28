import { LABEL_DWELL_MS } from './useDwell';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { StreamActivityIndicator, deriveStreamActivity } from './StreamActivityIndicator';
import type { AssistantBlock, ChatMessage, ChatNodeState, SubagentInfo, ToolCallState } from '../../state/chatTypes';
import type { PlanEntry } from '../../services/api';

function tool(id: string, title: string, status: string): ToolCallState {
  return { id, title, status };
}

function planEntry(content: string, status: PlanEntry['status']): PlanEntry {
  return { content, priority: 'medium', status };
}

function assistant(opts: {
  blocks?: AssistantBlock[];
  toolCalls?: ToolCallState[];
  text?: string;
  thought?: string;
  plan?: PlanEntry[];
  streaming?: boolean;
}): ChatMessage {
  return {
    id: 'a1',
    role: 'assistant',
    text: opts.text ?? '',
    thought: opts.thought,
    toolCalls: opts.toolCalls ?? [],
    blocks: opts.blocks,
    plan: opts.plan,
    streaming: opts.streaming ?? true,
    createdAt: 0,
  };
}

function node(opts: {
  status?: ChatNodeState['status'];
  messages?: ChatMessage[];
  subagents?: SubagentInfo[];
  visibleResponseComplete?: boolean;
}): ChatNodeState {
  return {
    nodeId: 'n1',
    kind: 'chat',
    chatId: 'c1',
    projectId: 'p1',
    messages: opts.messages ?? [],
    followUps: [],
    status: opts.status ?? 'streaming',
    subagents: opts.subagents,
    visibleResponseComplete: opts.visibleResponseComplete,
  };
}

describe('deriveStreamActivity', () => {
  it('leaves a reply with a steps card to the card, until a message steered in starts a stretch without one', () => {
    const list = { ...tool('s', 'mcp____michi_internal____steps', 'completed'), inputJson: '{"steps":[{"text":"Fix it","status":"in_progress"}]}' };
    const blocks: AssistantBlock[] = [{ id: 'b0', kind: 'tool', toolCallId: 's', section: 'answer', rawOffset: 0 }, { id: 'b1', kind: 'answer', rawText: 'Looking.' }];
    const n = node({ messages: [assistant({ blocks, toolCalls: [list] })] });
    expect(deriveStreamActivity(n, { showThoughts: true, stepsFrom: 0 })).toBeNull();
    expect(deriveStreamActivity(n, { showThoughts: true, stepsFrom: 1 })).toMatchObject({ label: 'Working' });
    expect(deriveStreamActivity(n, { showThoughts: true }), 'the setting is off').toMatchObject({ label: 'Working' });
  });

  it('waits for a pending question, then resumes when it is answered or skipped', () => {
    const n = {
      ...node({ messages: [assistant({ text: 'Choose a direction' })] }),
      pendingUserInput: { requestId: 1, questions: [], answers: [] },
    };
    expect(deriveStreamActivity(n)).toEqual({ mode: 'waiting', label: 'Waiting for you', waiting: true });
    expect(deriveStreamActivity({ ...n, pendingUserInput: { ...n.pendingUserInput, resolved: true } })).toEqual({ mode: 'working', label: 'Working' });
    expect(deriveStreamActivity({ ...n, pendingUserInput: null })).toEqual({ mode: 'working', label: 'Working' });
  });

  it('waits for a pending permission too, unless its tool row is on screen to say so', () => {
    const permission = { requestId: 2, title: 'git push origin dev', options: [], toolCallId: 't1' };
    const waiting = { mode: 'waiting', label: 'Waiting for you', waiting: true };
    // Nothing of the reply shows yet: the wait, not the in-bubble dots.
    expect(deriveStreamActivity({ ...node({ messages: [assistant({})] }), pendingPermission: permission })).toEqual(waiting);
    expect(deriveStreamActivity(node({ messages: [assistant({})] }))).toBeNull();
    expect(deriveStreamActivity({ ...node({ messages: [assistant({ text: 'Pushing now' })] }), pendingPermission: permission })).toEqual(waiting);
    // Its tool row is live and reads "Waiting for you" itself.
    const held = node({ messages: [assistant({ toolCalls: [tool('t1', 'Bash', 'running')] })] });
    expect(deriveStreamActivity({ ...held, pendingPermission: permission })).toBeNull();
    expect(deriveStreamActivity({ ...held, pendingPermission: { ...permission, toolCallId: 't9' } })).toEqual(waiting);
  });

  it('shows native recovery before the first token, even when the assistant is empty', () => {
    const n = { ...node({ messages: [assistant({})] }), runtimeActivity: 'Restoring original Kiro session' };
    expect(deriveStreamActivity(n)?.label).toBe('Restoring original Kiro session');
    expect(deriveStreamActivity({ ...n, status: 'error' })).toBeNull();
  });

  it('returns null while a hidden internal tool is running (ThoughtCard shows Working)', () => {
    const n = node({
      messages: [assistant({
        blocks: [{ id: 'b0', kind: 'thinking', rawText: 'done', streaming: false }],
        toolCalls: [
          tool('t1', 'bash', 'completed'),
          tool('t2', 'michi_internal____set_branch_overview', 'running'),
        ],
      })],
    });
    expect(deriveStreamActivity(n)).toBeNull();
  });

  it('defers to SubagentStatus while a Kiro subagent is working', () => {
    const sub: SubagentInfo = {
      sessionId: 's1', sessionName: 'sub', agentName: 'explorer', initialQuery: 'q',
      status: 'working', group: '', dependsOn: [],
    };
    const n = node({
      messages: [assistant({ toolCalls: [tool('t1', 'bash', 'running')] })],
      subagents: [sub],
    });
    expect(deriveStreamActivity(n)).toBeNull();
  });

  it('says Working while the only agent at work, and the call that started it, are in the conversation\'s card', () => {
    const sub: SubagentInfo = {
      sessionId: 's1', sessionName: 'sub', agentName: 'explorer', initialQuery: 'q',
      status: 'working', background: true, group: '', dependsOn: [], parentToolCallId: 't1',
    };
    const n = node({
      messages: [assistant({ toolCalls: [tool('t1', 'Agent', 'completed')], blocks: [{ id: 'b1', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 0 }] })],
      subagents: [sub],
    });
    expect(deriveStreamActivity(n)).toBeNull();
    expect(deriveStreamActivity(n, { showThoughts: true, cardAgents: [sub] })).toMatchObject({ label: 'Working' });
  });
});

describe('deriveStreamActivity — Kiro plan steps', () => {
  it('suppresses the plan row while a visible tool chip is running', () => {
    const n = node({
      messages: [assistant({
        blocks: [{ id: 'b0', kind: 'answer', rawText: 'ok', streaming: false }],
        toolCalls: [tool('t1', 'bash', 'running')],
        plan: [planEntry('step one', 'in_progress')],
      })],
    });
    expect(deriveStreamActivity(n)).toBeNull();
  });

  // One live row at a time: the plan block above already marks the step in progress.
  it('leaves the gap to the live tool row or thought line, plan or not', () => {
    const betweenCalls = node({
      messages: [assistant({
        blocks: [{ id: 'b0', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 0 }],
        toolCalls: [tool('t1', 'bash', 'completed')],
        plan: [planEntry('resolve conflicts', 'in_progress')],
      })],
    });
    expect(deriveStreamActivity(betweenCalls)).toBeNull();
    const afterThought = node({
      messages: [assistant({
        blocks: [{ id: 'b0', kind: 'thinking', rawText: 'done reasoning', streaming: false }],
        plan: [planEntry('resolve conflicts', 'in_progress')],
      })],
    });
    expect(deriveStreamActivity(afterThought, { showThoughts: true })).toBeNull();
    expect(deriveStreamActivity(afterThought, { showThoughts: false })?.detail).toBe('Step 1/1');
  });

  it('ignores a plan with no in-progress entry (falls through to fallback)', () => {
    const n = node({
      messages: [assistant({
        blocks: [{ id: 'b0', kind: 'thinking', rawText: 'x', streaming: true }],
        plan: [planEntry('done', 'completed'), planEntry('later', 'pending')],
      })],
    });
    const a = deriveStreamActivity(n);
    expect(a?.detail).toBeUndefined();
    expect(a?.label).toBe('Thinking');
  });
});

describe('deriveStreamActivity — live thought header', () => {
  const shown = { showThoughts: true };
  const betweenSteps = () => node({
    messages: [assistant({
      blocks: [
        { id: 'b0', kind: 'thinking', rawText: 'done reasoning', streaming: false },
        { id: 'b1', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 0 },
      ],
      toolCalls: [tool('t1', 'bash', 'completed')],
    })],
  });

  it('defers to the thought line in a between-steps gap', () => {
    expect(deriveStreamActivity(betweenSteps(), shown)).toBeNull();
  });

  it('keeps Working once answer prose ends the agent cluster', () => {
    const n = node({
      messages: [assistant({
        blocks: [
          { id: 'b0', kind: 'thinking', rawText: 'x', streaming: false },
          { id: 'b1', kind: 'answer', rawText: 'Here is the answer', streaming: false },
        ],
      })],
    });
    expect(deriveStreamActivity(n, shown)?.label).toBe('Working');
  });
});

/** The row as PaneMessageList renders it: the derived label and the turn's clock. */
function indicator(n: ChatNodeState) {
  const activity = deriveStreamActivity(n);
  return (
    <StreamActivityIndicator
      mode={activity?.mode}
      label={activity?.label}
      detail={activity?.detail}
      waiting={activity?.waiting}
      streamingStartedAt={n.streamingStartedAt}
      live={n.status === 'streaming' && !n.visibleResponseComplete}
    />
  );
}

describe('StreamActivityIndicator (render)', () => {
  it('stops dots and the clock while a question waits, then resumes the per-second clock', () => {
    vi.useFakeTimers();
    const n = {
      ...node({ messages: [assistant({ text: 'Choose a direction' })] }),
      streamingStartedAt: Date.now() - 30_000,
    };
    const { container, getByRole, queryByText, rerender } = render(indicator(n));
    expect(queryByText('30s')).not.toBeNull();
    expect(container.querySelector('.typing-dot')).not.toBeNull();
    const pendingUserInput = { requestId: 1, questions: [], answers: [] };
    rerender(indicator({ ...n, pendingUserInput }));
    expect(getByRole('status').getAttribute('aria-label')).toBe('Working');
    act(() => { vi.advanceTimersByTime(400); });
    expect(getByRole('status').getAttribute('aria-label')).toBe('Waiting for you');
    expect(queryByText(/^\d+s$/)).toBeNull();
    for (const dot of container.querySelectorAll('.typing-dot')) expect(dot.closest('[aria-hidden="true"][data-leaving]')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(5000); });
    rerender(indicator({ ...n, pendingUserInput: { ...pendingUserInput, resolved: true } }));
    expect(getByRole('status').getAttribute('aria-label')).toBe('Working');
    expect(queryByText('35s')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(queryByText('36s')).not.toBeNull();
    rerender(indicator({ ...n, status: 'idle' }));
    // The last label may still be held for its dwell; after that no clock or timer is left.
    act(() => { vi.advanceTimersByTime(LABEL_DWELL_MS); });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hides immediately during label dwell and cancels the pending swap', () => {
    vi.useFakeTimers();
    const { rerender } = render(<StreamActivityIndicator label="Working" mode="working" live />);
    rerender(<StreamActivityIndicator label="Thinking" mode="thinking" live />);
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Working');
    rerender(<StreamActivityIndicator live />);
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<StreamActivityIndicator label="Reading" mode="runtime" live />);
    rerender(<StreamActivityIndicator label="Restoring" mode="runtime" live />);
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Restoring');
    act(() => { vi.advanceTimersByTime(400); });
    expect(screen.queryByText('Thinking')).toBeNull();
  });

  it('shows post-cancel cleanup on an idle node without a streaming elapsed timer', () => {
    const n = { ...node({ status: 'idle' }), runtimeActivity: 'Waiting for cancellation to finish', streamingStartedAt: Date.now() - 30_000 };
    const { getByRole, queryByText } = render(indicator(n));
    expect(getByRole('status').getAttribute('aria-label')).toBe('Waiting for cancellation to finish');
    expect(queryByText('30s')).toBeNull();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders the derived label and reveals an elapsed counter after the grace window', () => {
    vi.useFakeTimers();
    const n = node({
      messages: [assistant({
        blocks: [{ id: 'b0', kind: 'thinking', rawText: 'reasoning', streaming: true }],
      })],
    });
    const { getByRole, queryByText } = render(indicator(n));

    // Label shows immediately; elapsed counter is suppressed under the grace window.
    expect(getByRole('status').textContent).toContain('Thinking');
    expect(queryByText(/^\d+s$/)).toBeNull();

    // Past the 3s grace window the seconds counter appears, outside what the
    // live region announces: it never reads out a ticking count.
    act(() => { vi.advanceTimersByTime(4000); });
    const counter = queryByText(/^\d+s$/);
    expect(counter).not.toBeNull();
    expect(counter!.getAttribute('aria-hidden')).toBe('true');
    expect(getByRole('status').getAttribute('aria-label')).toBe('Thinking');
  });

  it('fades in when its turn has just started, and comes settled when it shows again later in the turn', () => {
    const thinking = (startedAt: number) => ({
      ...node({ messages: [assistant({ blocks: [{ id: 'b0', kind: 'thinking', rawText: 'reasoning', streaming: true }] })] }),
      streamingStartedAt: startedAt,
    });
    const { getByRole, rerender } = render(indicator(thinking(Date.now())));
    expect(getByRole('status').hasAttribute('data-fresh')).toBe(true);
    // Hidden, then shown again seconds into the turn: a new row, settled.
    const later = thinking(Date.now() - 5_000);
    rerender(indicator({ ...later, status: 'idle' }));
    rerender(indicator(later));
    expect(getByRole('status').hasAttribute('data-fresh')).toBe(false);
  });

  it('writes its elapsed time as the agent lines do, past a minute in minutes and seconds', () => {
    vi.useFakeTimers();
    const n = {
      ...node({ messages: [assistant({ blocks: [{ id: 'b0', kind: 'thinking', rawText: 'reasoning', streaming: true }] })] }),
      streamingStartedAt: Date.now() - 65_000,
    };
    const { queryByText } = render(indicator(n));
    expect(queryByText('1m 5s')).not.toBeNull();
    expect(queryByText('65s')).toBeNull();
  });

  it('renders the "Step N/M" detail chip alongside the plan step label', () => {
    const n = node({
      messages: [assistant({
        blocks: [{ id: 'b0', kind: 'thinking', rawText: 'x', streaming: false }],
        plan: [
          planEntry('read the files', 'completed'),
          planEntry('parse tokens', 'in_progress'),
        ],
      })],
    });
    const { getByText, getByRole } = render(indicator(n));
    expect(getByText('Step 2/2')).toBeTruthy();
    expect(getByText('parse tokens')).toBeTruthy();
    expect(getByRole('status').getAttribute('aria-label')).toContain('Step 2/2');
  });
});
