import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRunStatus, AgentRunWaitingReason } from 'michi-shared';
import type { AgentDomainState } from '../../../state/agentDomain';
import { OPEN_BACKGROUND_WORK_EVENT, readOpenBackgroundWorkDetail } from '../backgroundWork/backgroundWorkEvents';
import { backendEntityId } from '../../../config/backendIdentity';

const mocks = vi.hoisted(() => ({
  customAgentsEnabled: true as boolean | undefined,
  revealNode: vi.fn(() => true),
  loadRuns: vi.fn(async () => undefined),
  subscribeWorkspace: vi.fn(() => vi.fn()),
  state: { runs: {}, eventsByRun: {}, interactionsByRun: {} } as Pick<AgentDomainState, 'runs' | 'eventsByRun' | 'interactionsByRun'>,
}));

// The conversation that started the Run, in this window's ids for its backend.
const conversationId = backendEntityId('backend-a', 'node-1');
const run = {
  id: 'run-1', workspaceId: 'workspace-1', parentNodeId: 'node-1', parentRunId: null, activeAttemptId: null,
  effectiveDefinition: { name: 'Reviewer' }, status: AgentRunStatus.Running,
};

vi.mock('../../../state/chatStore', () => {
  const actions = { closePane: vi.fn(), setPaneWidth: vi.fn(), focusPane: vi.fn(), revealNode: mocks.revealNode };
  return {
    useChatProjects: () => ({
      activeProject: { id: 'workspace-1', activeTreeId: 'tree-1' },
      agentStatus: { customAgentsEnabled: mocks.customAgentsEnabled },
    }),
    useChatPanes: () => ({ openPanes: [conversationId], focusedPane: conversationId, paneItems: {} }),
    useChatActions: () => actions,
    useOptionalChatActions: () => actions,
    useStructuralSelector: (selector: (nodes: Record<string, never>) => unknown) => selector({}),
    shallowArrayEqual: <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((value, index) => Object.is(value, b[index])),
  };
});
vi.mock('../../../state/agentDomain', () => {
  const domain = () => ({ state: mocks.state, loadRuns: mocks.loadRuns, subscribeWorkspace: mocks.subscribeWorkspace });
  return { useAgentDomain: domain, useOptionalAgentDomain: domain };
});
vi.mock('../../../state/prefs', () => ({ usePrefs: () => ({ prefs: { singlePaneContentWidth: null, defaultPaneWidth: 480 } }) }));
vi.mock('../../../services/api', () => ({ getWebUploadCwd: vi.fn(), importWorkspaceFileUpload: vi.fn() }));
vi.mock('../../../services/attention/policy', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/attention/policy')>(),
  presentAttention: vi.fn(),
}));
vi.mock('../../../lib/electronBridge', () => ({ getElectron: () => null }));
vi.mock('../TPane', () => ({ default: ({ nodeId }: { nodeId: string }) => <div className="terminal-pane">chat {nodeId}</div> }));
vi.mock('../assistant/AssistantLinks', () => ({ AssistantPaneScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../../ResizeHandle', () => ({ default: () => null }));

import TerminalDashboard from './Dashboard';
import { presentAttention } from '../../../services/attention/policy';
import { noteServerAttentionCapabilities, resetServerAttentionStore } from '../../../services/serverAttentionStore';
import { setPanePresenceDashboardVisible } from '../../../state/panePresenceVisibility';

describe('Dashboard Agent Run notices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.customAgentsEnabled = true;
    mocks.state = { runs: { '["backend-a","run-1"]': { backendConnectionId: 'backend-a', value: run } as AgentDomainState['runs'][string] }, eventsByRun: {}, interactionsByRun: {} };
    HTMLElement.prototype.scrollTo = vi.fn();
  });

  it('hands a Run transition to the attention policy, visible while its conversation is, and opens it there', async () => {
    vi.useFakeTimers();
    const opened = vi.fn();
    const listener = (event: Event) => opened(readOpenBackgroundWorkDetail(event));
    window.addEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
    try {
      const { rerender } = render(<TerminalDashboard />);
      vi.mocked(presentAttention).mockClear();
      const runKey = '["backend-a","run-1"]';
      mocks.state = { ...mocks.state, runs: { [runKey]: { backendConnectionId: 'backend-a', value: { ...run, status: AgentRunStatus.Completed } } as AgentDomainState['runs'][string] } };
      rerender(<TerminalDashboard />);
      expect(presentAttention).toHaveBeenCalledTimes(1);
      const intent = vi.mocked(presentAttention).mock.calls[0]![0];
      expect(intent).toMatchObject({
        key: `agent_run:${runKey}`, kind: 'finished', title: 'Reviewer completed',
        target: { type: 'agent_run', runId: 'run-1', workspaceId: 'workspace-1', backendConnectionId: 'backend-a' },
      });
      try {
        setPanePresenceDashboardVisible(true);
        expect(intent.isTargetVisible!()).toBe(true);
      } finally {
        setPanePresenceDashboardVisible(false);
      }
      expect(intent.isTargetVisible!()).toBe(false);
      expect(intent.isStillCurrent!()).toBe(true);
      // No Run pane: its conversation, with the drawer on it as that conversation's subagent.
      act(() => { intent.onOpen!(); });
      expect(mocks.revealNode).toHaveBeenCalledWith(conversationId, { workspaceId: 'workspace-1' });
      act(() => { vi.runAllTimers(); });
      expect(opened).toHaveBeenCalledWith(expect.objectContaining({
        nodeId: conversationId,
        focus: { kind: 'subagent', sessionId: 'agent-run:backend-a:run-1' },
      }));
      // Replaying the same snapshot raises nothing new.
      rerender(<TerminalDashboard />);
      expect(presentAttention).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
      vi.useRealTimers();
    }
  });

  it('raises no toast for a Run approval the Needs you notice holds, and keeps a workflow step’s and one whose request it has not read', () => {
    const at = (id: string, extra: object) => ({
      [`["backend-a","${id}"]`]: { backendConnectionId: 'backend-a', value: { ...run, id, ...extra } } as unknown as AgentDomainState['runs'][string],
    });
    const asking = { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission };
    const pending = (runId: string) => ({
      [`["backend-a","${runId}"]`]: [{ id: `ask-${runId}`, runId, kind: 'permission', status: 'pending' }] as unknown as AgentDomainState['interactionsByRun'][string],
    });
    mocks.state = { ...mocks.state, runs: { ...at('run-top', {}), ...at('run-unread', {}), ...at('run-step', { workflowRunId: 'wf-1' }) } };
    const { rerender } = render(<TerminalDashboard />);
    vi.mocked(presentAttention).mockClear();
    mocks.state = {
      ...mocks.state,
      runs: { ...at('run-top', asking), ...at('run-unread', asking), ...at('run-step', { workflowRunId: 'wf-1', ...asking }) },
      interactionsByRun: { ...pending('run-top'), ...pending('run-step') },
    };
    rerender(<TerminalDashboard />);
    const toastFor = (runId: string) => {
      const intent = vi.mocked(presentAttention).mock.calls.map(([call]) => call).find((call) => call.target?.type === 'agent_run' && call.target.runId === runId)!;
      expect(intent.title).toBe('Reviewer needs permission');
      return intent.showToast?.() ?? true;
    };
    expect(toastFor('run-top')).toBe(false);
    expect(toastFor('run-unread')).toBe(true);
    expect(toastFor('run-step')).toBe(true);
  });

  it('leaves the end of a notify-mode Run to a backend that announces it to every window', () => {
    noteServerAttentionCapabilities('backend-a', { attention: 'v1' });
    try {
      const at = (id: string, completionMode: string, status: AgentRunStatus) => ({
        [`["backend-a","${id}"]`]: { backendConnectionId: 'backend-a', value: { ...run, id, completionMode, status } } as unknown as AgentDomainState['runs'][string],
      });
      mocks.state = { ...mocks.state, runs: { ...at('run-notify', 'notify', AgentRunStatus.Running), ...at('run-wait', 'wait', AgentRunStatus.Running) } };
      const { rerender } = render(<TerminalDashboard />);
      vi.mocked(presentAttention).mockClear();
      mocks.state = { ...mocks.state, runs: { ...at('run-notify', 'notify', AgentRunStatus.Completed), ...at('run-wait', 'wait', AgentRunStatus.Completed) } };
      rerender(<TerminalDashboard />);
      expect(vi.mocked(presentAttention).mock.calls.map(([intent]) => intent.target)).toEqual([
        expect.objectContaining({ type: 'agent_run', runId: 'run-wait' }),
      ]);
    } finally {
      resetServerAttentionStore();
    }
  });
});
