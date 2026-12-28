import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunCompletionMode, AgentRunEventType, AgentRunStatus, type AgentRunDtoV1, type AgentRunEventV1 } from 'michi-shared';
import * as agentDomain from '../../state/agentDomain';
import * as chatStore from '../../state/chatStore';
import { agentResourceKey, type LocatedAgentResource } from '../../state/agentIdentity';
import type { ChatMessage, ChatNodeState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';
import { OPEN_BACKGROUND_WORK_EVENT, readOpenBackgroundWorkDetail } from './backgroundWork/backgroundWorkEvents';
import { PaneMessageList } from './PaneMessageList';

vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => <span>{text}</span>,
}));

// The Run's line says its status through FadeOnChange; a turn of plain text does not.
const { fades } = vi.hoisted(() => ({ fades: { count: 0 } }));
vi.mock('./agentBlockMotion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agentBlockMotion')>();
  return {
    ...actual,
    FadeOnChange: (props: Parameters<typeof actual.FadeOnChange>[0]) => {
      fades.count += 1;
      return actual.FadeOnChange(props);
    },
  };
});

const run: LocatedAgentResource<AgentRunDtoV1> = {
  backendConnectionId: 'local',
  value: {
    id: 'run-1', title: 'Steer button redesign', parentNodeId: 'node-1', parentRunId: null, parentMessageId: 'answer', parentToolCallId: 'call-1',
    workspaceId: 'workspace-1', createdAt: 1, startedAt: 1, completedAt: null, definitionId: null, latestEventSeq: 1, waitingReason: null,
    effectiveDefinition: { name: 'exec', runtimeProfile: { runtimeId: 'codex', modelId: 'gpt-6.2-astra' } },
    executionEnvironment: { kind: 'git_worktree' },
    status: AgentRunStatus.Running, task: 'Move Steer left of Stop', resultBundle: null,
  } as AgentRunDtoV1,
};
const runKey = agentResourceKey({ backendConnectionId: 'local', id: 'run-1' });
const events: AgentRunEventV1[] = [{
  version: 1, runId: 'run-1', seq: 1, attemptId: 'a-1', type: AgentRunEventType.ToolCall, createdAt: 2,
  payload: { version: 1, kind: 'tool_call', toolCallId: 'r-t1', title: 'Read TPane.tsx', status: 'in_progress', kindType: 'read', inputJson: '{"file_path":"frontend/src/components/terminal/TPane.tsx"}' },
}];
const answer: ChatMessage = {
  id: 'answer', role: 'assistant', text: 'Handed to a subagent.', streaming: false,
  toolCalls: [
    { id: 'read-1', title: 'Read', status: 'completed', kind: 'read', inputJson: '{"file_path":"src/a.ts"}' },
    { id: 'call-1', title: 'spawn_agent', status: 'completed', inputJson: '{"taskClass":"exec","title":"Steer button redesign","task":"Move Steer left of Stop"}' },
  ],
  blocks: [
    { id: 'b1', kind: 'tool', toolCallId: 'read-1', section: 'answer', rawOffset: 0 },
    { id: 'b2', kind: 'tool', toolCallId: 'call-1', section: 'answer', rawOffset: 0 },
    { id: 'b3', kind: 'answer', rawText: 'Handed to a subagent.', streaming: false },
  ],
};
const node: ChatNodeState = {
  nodeId: 'node-1', kind: 'chat', chatId: null, projectId: 'workspace-1',
  status: 'idle', followUps: [],
  messages: [answer],
};
const noop = () => {};

function list(value = node) {
  return <PaneMessageList
    node={value} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={value.status === 'streaming'}
    onRetryTurn={noop} onContinueFollowUp={noop} onBranchFollowUp={noop}
  />;
}

function withRun(value = run) {
  const domain: agentDomain.AgentDomainContextValue = {
    state: { ...agentDomain.initialAgentDomainState, runs: { [runKey]: value }, eventsByRun: { [runKey]: events } },
    loadRuns: vi.fn(), reconcileRun: vi.fn(),
    subscribeWorkspace: vi.fn(), cancel: vi.fn(), dispatch: vi.fn(),
  };
  vi.spyOn(agentDomain, 'useOptionalAgentDomain').mockReturnValue(domain);
}

afterEach(() => vi.restoreAllMocks());

describe('PaneMessageList Agent Runs', () => {
  it('returns null for absent optional contexts while strict hooks still reject missing providers', () => {
    const { result } = renderHook(() => ({
      domain: agentDomain.useOptionalAgentDomain(),
      actions: chatStore.useOptionalChatActions(),
    }));
    expect(result.current).toEqual({ domain: null, actions: null });
    expect(() => renderHook(() => agentDomain.useAgentDomain())).toThrow('useAgentDomain must be used within AgentDomainProvider');
    expect(() => renderHook(() => chatStore.useChatActions())).toThrow('useChatActions must be used within ChatProvider');
  });

  it('shows the Run as a native subagent line among its turn\'s steps, where spawn_agent ran', () => {
    withRun();
    render(list());
    // The spawn_agent call stays in its run with the turn's other calls, as a Claude Task does:
    // live while the Run works, its line one of the run's steps.
    expect(screen.queryByTestId('subagent-card')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Start an exec agent/ }));
    const line = screen.getByTestId('subagent-card');
    // Its agent's name, then its task while it works, as a native subagent line.
    expect(line.querySelector('[data-subagent-name]')?.textContent).toBe('Exec');
    expect(line.textContent).toContain('Steer button redesign');
    expect(screen.queryByTestId('agent-run-card')).toBeNull();
  });

  it('puts a Run whose runtime sent no call id (Codex) on the spawn_agent call whose result names it', () => {
    withRun({ ...run, value: { ...run.value, parentToolCallId: null } });
    // Codex's result envelope: the Run inside a text part, its quotes escaped.
    const output = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ version: 1, run: { id: 'run-1', agent: { name: 'exec' } } }) }] });
    const codex: ChatMessage = { ...answer, toolCalls: answer.toolCalls.map((t) => (t.id === 'call-1' ? { ...t, output } : t)) };
    render(list({ ...node, messages: [codex] }));
    // Not under the reply's body as a Run no call claims: on its call, among the turn's steps.
    expect(screen.queryByTestId('message-agent-runs')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Start an exec agent/ }));
    expect(screen.getByTestId('subagent-card').querySelector('[data-subagent-name]')?.textContent).toBe('Exec');
  });

  it('keeps a thought\'s Run among the thought\'s steps, as a native subagent', () => {
    withRun();
    const thought: ChatMessage = {
      ...answer,
      blocks: [
        { id: 'b0', kind: 'thinking', rawText: 'Hand it off.', streaming: false },
        { id: 'b1', kind: 'tool', toolCallId: 'read-1', section: 'thinking', rawOffset: 0 },
        { id: 'b2', kind: 'tool', toolCallId: 'call-1', section: 'thinking', rawOffset: 0 },
        { id: 'b3', kind: 'answer', rawText: 'Handed to a subagent.', streaming: false },
      ],
    };
    const { container } = render(list({ ...node, messages: [thought] }));
    // No line of its own beside the thought's row: the Run is one of its steps.
    expect(screen.queryByTestId('subagent-card')).toBeNull();
    expect(container.querySelector('.agent-line-group > .agent-line-run--thought')).toBeNull();
  });

  it('opens the Background work drawer on the Run, as the conversation\'s subagent', () => {
    withRun();
    const opened = vi.fn();
    const listener = (event: Event) => opened(readOpenBackgroundWorkDetail(event));
    window.addEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
    try {
      render(list());
      fireEvent.click(screen.getByRole('button', { name: /^Start an exec agent/ }));
      fireEvent.click(screen.getByTestId('subagent-card').querySelector('button[data-subagent-id]')!);
      expect(opened).toHaveBeenCalledWith({ nodeId: 'node-1', focus: { kind: 'subagent', sessionId: 'agent-run:local:run-1' } });
    } finally {
      window.removeEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
    }
  });

  // Owner 2026-12-09: a Run its turn did not wait for is not a running step of that turn; 2026-12-24: the card has it.
  it('shows a Run its turn did not wait for in the card under the reply, and on its call once it is Done', () => {
    const wake = { ...run.value, completionMode: AgentRunCompletionMode.Wake };
    withRun({ ...run, value: wake });
    const woken = render(list());
    const card = screen.getByTestId('at-work-card');
    // What it does now comes from the Run's own feed.
    expect(card.querySelector('.work-row__text')?.textContent).toBe('In progress: Steer button redesign');
    expect(card.querySelector('.work-row__second')?.textContent).toContain('Read');
    // The call that started it has no line: only the turn's other step is left of its run.
    expect(screen.queryByRole('button', { name: /exec agent/ })).toBeNull();
    woken.unmount();
    vi.restoreAllMocks();

    withRun({ ...run, value: { ...wake, status: AgentRunStatus.Completed, completedAt: 5_000 } });
    const done = render(list());
    expect(screen.queryByTestId('at-work-card')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /exec agent/ }));
    expect(screen.getByTestId('subagent-card').textContent).toContain('started');
    done.unmount();
    vi.restoreAllMocks();

    // One it waits for stays the turn's own step, with no card under the reply.
    withRun({ ...run, value: { ...run.value, completionMode: AgentRunCompletionMode.Wait } });
    render(list());
    expect(screen.queryByTestId('at-work-card')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Start an exec agent/ }));
    expect(screen.getByTestId('subagent-card').textContent).toContain('Running');
  });

  it('leaves an earlier message\'s Run line alone while a later reply streams', () => {
    withRun();
    const streaming = (text: string): ChatNodeState => ({
      ...node,
      status: 'streaming',
      messages: [...node.messages, { id: 'u2', role: 'user', text: 'And now?', toolCalls: [] }, { id: 'tail', role: 'assistant', text, toolCalls: [], streaming: true }],
    });
    const { rerender } = render(list(streaming('Look')));
    fireEvent.click(screen.getByRole('button', { name: /^Start an exec agent/ }));
    const rendered = fades.count;
    expect(rendered).toBeGreaterThan(0);
    rerender(list(streaming('Looking')));
    expect(fades.count).toBe(rendered);
  });
});
