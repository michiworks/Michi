import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type AgentRunInteractionDtoV1 } from 'michi-shared';
import * as agentDomain from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';

const api = vi.hoisted(() => ({
  getAgentRunChanges: vi.fn(),
  respondAgentRunInteraction: vi.fn(async () => undefined),
}));
vi.mock('../../../services/api/agentRunActions', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/agentRunActions')>(),
  getAgentRunChanges: api.getAgentRunChanges,
}));
vi.mock('../../../services/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api')>(),
  respondAgentRunInteraction: api.respondAgentRunInteraction,
}));

import PermissionBanner from '../PermissionBanner';
import { AgentRunDetailFoot, AgentRunDetailHead, useAgentRunPermission } from './AgentRunControls';
import { agentRunSessionId } from './agentRunSubagent';

function withRun(id: string, run: Partial<AgentRunDtoV1>, interactions: AgentRunInteractionDtoV1[] = []) {
  const key = agentResourceKey({ backendConnectionId: 'local', id });
  const value = {
    id, workspaceId: 'ws', parentNodeId: 'node-1', parentRunId: null, invocationMode: AgentRunInvocationMode.Delegated, latestEventSeq: 3, activeAttemptId: 'a', task: 'Fix it', createdAt: 1,
    effectiveDefinition: { name: 'exec', runtimeProfile: { version: 1, runtimeId: 'codex', modelId: 'gpt-6.2-astra' } },
    executionEnvironment: { kind: 'git_worktree' }, resultBundle: null, completedAt: null, waitingReason: null,
    ...run,
  } as AgentRunDtoV1;
  vi.spyOn(agentDomain, 'useOptionalAgentDomain').mockReturnValue({
    state: { ...agentDomain.initialAgentDomainState, runs: { [key]: { backendConnectionId: 'local', value } }, interactionsByRun: { [key]: interactions } },
    reconcileRun: vi.fn(), dispatch: vi.fn(), cancel: vi.fn(async () => undefined),
  } as unknown as agentDomain.AgentDomainContextValue);
  return agentRunSessionId({ backendConnectionId: 'local', id });
}

afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); api.getAgentRunChanges.mockReset(); });

const permission: AgentRunInteractionDtoV1 = {
  version: 1, id: 'i-1', runId: 'run-ask', attemptId: 'a', kind: 'permission', status: 'pending',
  request: { title: 'Run npm test', detail: 'npm test -w frontend', approval: { version: 1, approver: 'parent', parentDeadline: '2030-01-01T00:00:00Z' } }, response: null, createdAt: 1, resolvedAt: null,
};
/** The pane's bottom slot as TPane fills it for a Run's request. */
function Banner() {
  const request = useAgentRunPermission('node-1', 'local');
  return request ? <PermissionBanner permission={request.permission} onRespond={request.respond} /> : null;
}

describe('Agent Run controls', () => {
  it('shows a finished Run’s file counts and drawer details without a manual merge step', async () => {
    const files = [{ path: 'TPane.tsx', added: 4, removed: 1 }, { path: 'mobile.css', added: 1, removed: 0 }];
    api.getAgentRunChanges.mockResolvedValue({ version: 1, runId: 'run-apply', status: 'pending', files, conflicts: [] });
    const sessionId = withRun('run-apply', { status: AgentRunStatus.Completed, completedAt: 20 });
    render(<AgentRunDetailFoot sessionId={sessionId} />);
    const list = await screen.findByRole('list', { name: 'Changed files' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['TPane.tsx+4 −1', 'mobile.css+1 −0']);
    expect(screen.getByTestId('agent-run-detail-foot').textContent).toContain('2 files · +5 −1');
    expect(screen.queryByRole('button', { name: /^(Apply|Discard)$/ })).toBeNull();
    expect(api.getAgentRunChanges).toHaveBeenCalledTimes(1);
  });

  it('keeps worktree actions out of a completed in-place Run', () => {
    const sessionId = withRun('in-place', { status: AgentRunStatus.Completed, executionEnvironment: {
      version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'], cwd: '/ws',
      sourceWorkspaceId: 'ws', snapshotHash: '0'.repeat(64), createdAt: 1,
    } });
    render(<AgentRunDetailFoot sessionId={sessionId} />);
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(api.getAgentRunChanges).not.toHaveBeenCalled();
  });

  it('keeps manual Run approval available in its detail', () => {
    const sessionId = withRun('run-ask', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission,
      invocationMode: AgentRunInvocationMode.Manual, parentNodeId: null }, [permission]);
    render(<AgentRunDetailHead sessionId={sessionId} />);
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(api.respondAgentRunInteraction).toHaveBeenCalledWith(expect.anything(), 'i-1', { version: 1, response: { decision: 'allow' } });
  });

  it('keeps a delegated permission out of the transcript and drawer controls', () => {
    const sessionId = withRun('run-ask', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission }, [permission]);
    render(<><Banner /><AgentRunDetailHead sessionId={sessionId} /><AgentRunDetailFoot sessionId={sessionId} /></>);
    expect(screen.queryByText('Needs you')).toBeNull();
    expect(screen.queryByText(/Parent agent ·/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Allow|Deny)$/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it.each([AgentRunWaitingReason.UserInput, AgentRunWaitingReason.Context])('accepts text for %s while an older permission remains cached', (kind) => {
    const question = { ...permission, id: 'q', kind, request: 'Which branch?' };
    const sessionId = withRun('run-ask', { status: AgentRunStatus.Waiting, waitingReason: kind }, [permission, question]);
    render(<><Banner /><AgentRunDetailHead sessionId={sessionId} /></>);
    expect(screen.queryByRole('button', { name: /^(Allow|Deny)$/ })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Your reply' }), { target: { value: 'release' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(api.respondAgentRunInteraction).toHaveBeenCalledWith(expect.anything(), 'q', { version: 1, response: { text: 'release' } });
  });

  it('shows a command denied by the parent in the Run drawer', async () => {
    const sessionId = withRun('run-ask', { status: AgentRunStatus.Running }, [{ ...permission, status: 'resolved',
      resolvedAt: 4, response: { decision: 'deny', answeredBy: { kind: 'parent_agent' } } }]);
    render(<AgentRunDetailHead sessionId={sessionId} />);
    expect(await screen.findByText('Denied by the parent agent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });

  it.each([AgentRunStatus.Running, AgentRunStatus.Completed, AgentRunStatus.Failed, AgentRunStatus.Cancelled])('keeps the latest historical denial in the drawer while the Run is %s', async (status) => {
    const denied = (reason: string, resolvedAt: number): AgentRunInteractionDtoV1 => ({ ...permission, id: `denied-${resolvedAt}`, status: 'resolved',
      response: { version: 1, text: 'deny', decision: 'deny', reason, answeredBy: { kind: 'backend' } }, resolvedAt });
    const interactions = [denied('The spawning chat was archived.', 4), denied('Earlier reason', 2)];
    const sessionId = withRun('run-ask', { status, executionEnvironment: { kind: 'shared_workspace' } as AgentRunDtoV1['executionEnvironment'] }, interactions);
    render(<><AgentRunDetailHead sessionId={sessionId} /><AgentRunDetailFoot sessionId={sessionId} /></>);
    const card = await screen.findByRole('group', { name: 'Restricted' });
    expect(within(card).getByText('Run npm test')).toBeTruthy();
    expect(within(card).getByText('The spawning chat was archived.')).toBeTruthy();
    expect(screen.queryByText('Earlier reason')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Allow|Deny)$/ })).toBeNull();
    expect(screen.getByRole('button', { name: status === AgentRunStatus.Running ? 'Stop' : 'Continue as branch' })).toBeTruthy();
  });

  it('heads the drawer detail with the runtime and model, the speed and where it works', () => {
    const sessionId = withRun('run-head', { status: AgentRunStatus.Running, serviceTier: { requested: 'ultrafast', actual: 'ultrafast' } });
    render(<AgentRunDetailHead sessionId={sessionId} />);
    expect(screen.getByTestId('agent-run-detail-head').textContent).toBe('Codex gpt-6.2-astraUltrafastGit worktree');
  });
});
