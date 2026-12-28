import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { RunSummaryV1 } from 'michi-shared';
import { RunsDomainProvider, type RunsDomainApi } from '../../../state/runsDomain';
import { CompareRunCard } from '../multiModel/CompareRunCard';
import { MultiModelRunCard } from '../multiModel/MultiModelRunCard';
import { compareRunModel } from '../multiModel/compareRun';
import { compareNode, startedCompareRun } from '../multiModel/compareRunTestData';
import { WorkflowRunCard } from './WorkflowRunCard';

const workflow = startedCompareRun();
const identity = { backendConnectionId: 'local', id: workflow.id };
const revealNode = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../../state/chatStore', async (original) => ({
  ...await original<typeof import('../../../state/chatStore')>(), useOptionalChatActions: () => ({ revealNode }),
}));
vi.mock('../../../services/api/multiModelRuns', async (original) => ({
  ...await original<typeof import('../../../services/api/multiModelRuns')>(), fetchReadyModels: async () => ({ version: 1, runtimes: [] }),
}));

function summary(id: string, patch: Partial<RunSummaryV1>): RunSummaryV1 {
  return {
    version: 1, id, workspaceId: workflow.workspaceId, executor: 'headless', skin: 'task', parentRunId: workflow.id,
    rootRunId: workflow.id, nodeId: null, caller: { nodeId: null, turnId: null, messageId: null, toolCallId: null },
    title: null, runtime: 'codex', status: 'running', waitingReason: null, activeAttemptId: null, revision: 1,
    latestEventSeq: -1, createdAt: 1, startedAt: 1, updatedAt: 1, endedAt: null, ...patch,
  };
}

function withFeed(card: React.ReactNode, runs: RunSummaryV1[]) {
  const api: RunsDomainApi = { subscribe: (_, handlers) => { handlers.onSnapshot(runs); return () => {}; } };
  return render(<RunsDomainProvider api={api}>{card}</RunsDomainProvider>);
}

it("matches a v1 branch by chat node and opens a child chat from its seat in the completed run", () => {
  const { run } = compareRunModel(workflow)!;
  const onOpenDrawer = vi.fn();
  withFeed(<MultiModelRunCard run={{ ...run, multiModel: { ...run.multiModel!, phase: 'completed' } }} identity={identity} onOpenDrawer={onOpenDrawer} />, [
    summary('branch-2', { executor: 'thread', nodeId: 'n-t2' }),
    summary('chat-run', { executor: 'thread', nodeId: 'chat-child', parentRunId: 'branch-2', title: 'Check the cursor', status: 'idle' }),
  ]);
  const open = screen.getByRole('button', { name: 'Open Check the cursor, Idle' });
  // The answers sit side by side once the run has ended; the branch's Runs stay at the end of its seat.
  expect(open.closest('[data-testid="mm-seat-foot"]')?.getAttribute('data-key')).toBe('t2');
  fireEvent.click(open);
  expect(revealNode).toHaveBeenCalledWith('chat-child');
  expect(onOpenDrawer).not.toHaveBeenCalled();
});

it('matches a compare.js branch by effect key even when two steps use the same chat', () => {
  const node = compareNode('t3', { open: { thread: 'n-t1' }, status: 'running' });
  const run = startedCompareRun({ nodes: [...workflow.nodes.filter((item) => item.id !== node.id), node] });
  const parent = `say:${run.id}:${node.effectKey}`;
  withFeed(<CompareRunCard run={run} identity={identity} />, [
    summary('older-step', { executor: 'thread', nodeId: 'n-t1' }),
    summary(parent, { executor: 'thread', nodeId: 'n-t1' }),
    summary('check', { parentRunId: parent, title: 'Check memory use', status: 'waiting' }),
  ]);
  const child = screen.getByText('Check memory use');
  expect(child.closest('[data-testid="mm-seat-foot"]')?.getAttribute('data-key')).toBe('t3');
  expect(child.closest('li')?.textContent).toContain('Waiting');
});

it('groups children under their workflow agent and say steps, omitting steps without children', () => {
  const node = compareNode('review', { title: 'Review answers', status: 'running' });
  const run = startedCompareRun({ nodes: [node, compareNode('lint', { title: 'Check code', status: 'running', open: { run: 'ar_lint' } }), compareNode('empty')] });
  withFeed(<WorkflowRunCard run={run} />, [
    summary('one', { parentRunId: `say:${run.id}:${node.effectKey}`, status: 'completed' }),
    summary('two', { parentRunId: 'ar_lint', title: 'Read the logs', status: 'failed' }),
  ]);
  // They are in the opened seat: the one a request waits on stands open, and the card has one open at a time.
  const review = within(screen.getByRole('list', { name: 'Runs under Review answers' }));
  expect(review.getByRole('listitem').textContent).toBe('CodexDone');
  fireEvent.click(screen.getByRole('button', { name: 'In progress: Check code' }));
  expect(screen.queryByRole('list', { name: 'Runs under Review answers' })).toBeNull();
  const lint = within(screen.getByRole('list', { name: 'Runs under Check code' }));
  expect(lint.getByRole('listitem').textContent).toContain('Read the logsFailed');
  expect(screen.queryByRole('list', { name: 'Runs under empty' })).toBeNull();
});
