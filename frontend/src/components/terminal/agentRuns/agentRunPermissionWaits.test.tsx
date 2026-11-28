import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type AgentRunInteractionDtoV1 } from 'michi-shared';
import * as agentDomain from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { useAgentRunPermissionWaits } from './agentRunPermissionWaits';

const waiting = { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission, invocationMode: AgentRunInvocationMode.Manual };

function run(id: string, overrides: Partial<AgentRunDtoV1>): [string, { backendConnectionId: string; value: AgentRunDtoV1 }] {
  const value = { id, workspaceId: 'ws', parentNodeId: 'node-1', parentRunId: null, latestEventSeq: 3, createdAt: 1, ...waiting, ...overrides } as AgentRunDtoV1;
  return [agentResourceKey({ backendConnectionId: 'local', id }), { backendConnectionId: 'local', value }];
}

function permission(id: string, runId: string, createdAt: number): AgentRunInteractionDtoV1 {
  return { version: 1, id, runId, attemptId: 'a', kind: 'permission', status: 'pending', request: { title: `Run ${id}` }, response: null, createdAt, resolvedAt: null };
}

function withRuns(runs: ReturnType<typeof run>[], interactions: Record<string, AgentRunInteractionDtoV1[]>) {
  const reconcileRun = vi.fn(async () => undefined);
  vi.spyOn(agentDomain, 'useOptionalAgentDomain').mockReturnValue({
    state: { ...agentDomain.initialAgentDomainState, runs: Object.fromEntries(runs), interactionsByRun: interactions },
    reconcileRun,
  } as unknown as agentDomain.AgentDomainContextValue);
  return reconcileRun;
}

afterEach(() => vi.restoreAllMocks());

describe('the Agent Run approvals the Needs you notice queues', () => {
  it('queues every waiting Run with its request, two in one conversation as well, and reads the request of one that has none yet', () => {
    const runs = [
      run('older', { createdAt: 1 }),
      run('newer', { createdAt: 5 }),
      run('step', { createdAt: 0, workflowRunId: 'wf-1' }),
      run('other', { parentNodeId: 'node-2', createdAt: 2, latestEventSeq: 9 }),
    ];
    const key = (id: string) => agentResourceKey({ backendConnectionId: 'local', id });
    const reconcile = withRuns(runs, { [key('older')]: [permission('p1', 'older', 40)], [key('newer')]: [permission('p2', 'newer', 10)], [key('step')]: [permission('p3', 'step', 5)] });
    const { result, rerender } = renderHook(() => useAgentRunPermissionWaits());
    expect(result.current.map((wait) => [wait.nodeId, wait.text, wait.since])).toEqual([['node-1', 'Run p1', 40], ['node-1', 'Run p2', 10]]);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledWith({ backendConnectionId: 'local', id: 'other' });
    rerender();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
});
