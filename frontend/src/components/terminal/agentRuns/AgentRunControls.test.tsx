import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1, type AgentRunInteractionDtoV1 } from 'michi-shared';
import * as agentDomain from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';

const api = vi.hoisted(() => ({
  getAgentRunChanges: vi.fn(),
  openAgentRunAsChat: vi.fn(),
  respondAgentRunInteraction: vi.fn(async () => undefined),
}));
vi.mock('../../../services/api/agentRunActions', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/agentRunActions')>(),
  getAgentRunChanges: api.getAgentRunChanges,
  openAgentRunAsChat: api.openAgentRunAsChat,
}));
vi.mock('../../../services/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api')>(),
  respondAgentRunInteraction: api.respondAgentRunInteraction,
}));

import PermissionBanner from '../PermissionBanner';
import type { SubagentInfo } from '../../../state/chatTypes';
import { SubagentDetail } from '../subagents/SubagentDetail';
import { SubagentSummaryLine } from '../subagents/SubagentRoster';
import { AgentRunDetailChanges, AgentRunDetailFoot, AgentRunDetailHead, useAgentRunPermission } from './AgentRunControls';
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
/** The Run as the drawer's row hands it to the detail. */
function runSubagent(sessionId: string, patch: Partial<SubagentInfo> = {}): SubagentInfo {
  return { sessionId, sessionName: '', agentName: '', initialQuery: '', status: 'working', group: '', dependsOn: [], prompt: 'Fix it', ...patch };
}

/** The pane's bottom slot as TPane fills it for a Run's request. */
function Banner() {
  const request = useAgentRunPermission('node-1', 'local');
  return request ? <PermissionBanner permission={request.permission} onRespond={request.respond} /> : null;
}

describe('Agent Run controls', () => {
  it('folds a changes-read failure under a plain headline, in the Changes row’s place', async () => {
    api.getAgentRunChanges.mockRejectedValueOnce(new Error('private changes diagnostic'));
    const sessionId = withRun('read-failure', { status: AgentRunStatus.Completed, completedAt: 20 });
    const { container } = render(<AgentRunDetailChanges sessionId={sessionId} />);
    const alert = await screen.findByRole('alert');
    expect(alert.firstChild?.textContent).toBe('Couldn’t read the changes');
    // Said outright, not behind a fold.
    expect(screen.queryByRole('button', { name: /Changes/ })).toBeNull();
    expect(container.querySelector('details')?.open).toBe(false);
    expect(container.querySelector('details pre')?.textContent).toBe('private changes diagnostic');
  });

  it('folds a branch failure under a plain headline', async () => {
    api.openAgentRunAsChat.mockRejectedValueOnce(new Error('private branch diagnostic'));
    const sessionId = withRun('branch-failure', { status: AgentRunStatus.Completed, executionEnvironment: {
      version: 1, kind: 'shared_workspace', cwd: '/work', sourceWorkspaceId: 'ws', snapshotHash: 'h', createdAt: 1,
    } });
    const { container } = render(<AgentRunDetailFoot sessionId={sessionId} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open as chat' }));
    const alert = await screen.findByRole('alert');
    expect(alert.firstChild?.textContent).toBe('Couldn’t open it as a chat');
    expect(container.querySelector('details')?.open).toBe(false);
    expect(container.querySelector('details pre')?.textContent).toBe('private branch diagnostic');
  });

  it('keeps a finished Run’s changes behind a Changes row with the file count, without a manual merge step', async () => {
    const files = [{ path: 'TPane.tsx', added: 4, removed: 1 }, { path: 'mobile.css', added: 1, removed: 0 }];
    api.getAgentRunChanges.mockResolvedValue({ version: 1, runId: 'run-apply', status: 'pending', files, conflicts: [] });
    const sessionId = withRun('run-apply', { status: AgentRunStatus.Completed, completedAt: 20 });
    const { container } = render(<AgentRunDetailChanges sessionId={sessionId} />);
    const fold = await screen.findByRole('button', { name: 'Changes 2 files' });
    // Closed until asked for.
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Changed files' })).toBeNull();
    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('list', { name: 'Changed files' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['TPane.tsx+4 −1', 'mobile.css+1 −0']);
    expect(container.textContent).toContain('2 files · +5 −1');
    expect(screen.queryByRole('button', { name: /^(Apply|Discard)$/ })).toBeNull();
    expect(api.getAgentRunChanges).toHaveBeenCalledTimes(1);
  });

  it('opens the Changes row by itself when the changes were not applied', async () => {
    api.getAgentRunChanges.mockResolvedValue({ version: 1, runId: 'run-conflict', status: 'conflict', files: [{ path: 'TPane.tsx', added: 4, removed: 1 }], conflicts: ['TPane.tsx'] });
    const sessionId = withRun('run-conflict', { status: AgentRunStatus.Completed, completedAt: 20 });
    render(<AgentRunDetailChanges sessionId={sessionId} />);
    const fold = await screen.findByRole('button', { name: 'Changes 1 file' });
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Not applied: TPane.tsx');
    // It closes like any other row.
    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps worktree actions out of a completed in-place Run', () => {
    const sessionId = withRun('in-place', { status: AgentRunStatus.Completed, executionEnvironment: {
      version: 1, kind: 'shared_workspace', access: 'read_write', writable: ['docs'], cwd: '/ws',
      sourceWorkspaceId: 'ws', snapshotHash: '0'.repeat(64), createdAt: 1,
    } });
    render(<><AgentRunDetailChanges sessionId={sessionId} /><AgentRunDetailFoot sessionId={sessionId} /></>);
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Changes/ })).toBeNull();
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
    // The reply and its button on one row.
    const reply = screen.getByRole('textbox', { name: 'Your reply' });
    expect(reply.parentElement).toBe(screen.getByRole('button', { name: 'Send reply' }).parentElement);
    expect(reply.parentElement?.classList.contains('agent-run-ask__reply')).toBe(true);
    fireEvent.change(reply, { target: { value: 'release' } });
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
    expect(screen.getByRole('button', { name: status === AgentRunStatus.Running ? 'Stop' : 'Open as chat' })).toBeTruthy();
  });

  it('says the tier it ran on first, then the runtime and model and the speed, on the footer line, not at the head', () => {
    const sessionId = withRun('run-head', { status: AgentRunStatus.Running, serviceTier: { requested: 'ultrafast', actual: 'ultrafast' } });
    render(<><AgentRunDetailHead sessionId={sessionId} /><AgentRunDetailFoot sessionId={sessionId} counted={['12k tokens']} /></>);
    // No approval and no restriction: the head renders nothing.
    expect(screen.queryByTestId('agent-run-detail-head')).toBeNull();
    const meta = within(screen.getByTestId('agent-run-detail-foot')).getByTestId('subagent-meta');
    // A Run recorded before the four tiers (its environment says only git_worktree) ran in a worktree of its own.
    expect(meta.textContent).toBe('Git worktree · Codex gpt-6.2-astra · Ultrafast · 12k tokens');
    // The line drops what does not fit from its end: the tier leads, in ink.
    expect(meta.firstElementChild?.textContent).toBe('Git worktree');
    expect(meta.querySelectorAll('[data-lead]')).toHaveLength(1);
    expect(meta.firstElementChild?.hasAttribute('data-lead')).toBe(true);
  });

  const SHARED = { version: 1 as const, kind: 'shared_workspace' as const, cwd: '/work', sourceWorkspaceId: 'ws', snapshotHash: 'h', createdAt: 1 };
  it.each([
    { name: 'the workspace read-only', environment: { ...SHARED, access: 'read_only' as const }, foot: 'Read-only', mark: null },
    { name: 'a worktree of its own', environment: { ...SHARED, kind: 'git_worktree' as const, access: 'read_write' as const, baseCommit: 'abc' }, foot: 'Git worktree', mark: null },
    { name: 'a worktree, recorded before the four tiers', environment: { kind: 'git_worktree' } as AgentRunDtoV1['executionEnvironment'], foot: 'Git worktree', mark: null },
    { name: 'the workspace folder, two folders', environment: { ...SHARED, access: 'read_write' as const, writable: ['docs', 'mocks'] }, foot: 'Workspace folder · 2 folders', mark: ['folder', 'Workspace folder'] },
    { name: 'the whole machine', environment: { ...SHARED, access: 'read_write' as const, reach: 'machine' as const }, foot: 'Full access', mark: ['full', 'Full access'] },
  ])('a Run in $name: its footer leads with $foot, and its line carries the tier only where changes land at once', ({ environment, foot, mark }) => {
    const sessionId = withRun('run-tier', { status: AgentRunStatus.Running, executionEnvironment: environment });
    render(<>
      <SubagentSummaryLine subagent={runSubagent(sessionId)} name="Mock builds" status="in_progress" glyph={null} className="" />
      <AgentRunDetailFoot sessionId={sessionId} />
    </>);
    expect(screen.getByTestId('subagent-meta').textContent).toBe(`${foot} · Codex gpt-6.2-astra`);
    expect(screen.getByTestId('subagent-meta').textContent).not.toContain('In place');
    const marks = within(screen.getByTestId('subagent-summary')).queryAllByTestId('agent-run-tier');
    if (!mark) { expect(marks).toHaveLength(0); return; }
    expect(marks).toHaveLength(1);
    expect([marks[0].dataset.tier, marks[0].querySelector('.sr-only')?.textContent]).toEqual(mark);
    expect(marks[0].getAttribute('title')).toBe(`${mark[1]} · changes land at once`);
    expect(marks[0].querySelector('svg')).toBeTruthy();
    // Between what it does and how it is doing.
    expect(marks[0].previousElementSibling?.getAttribute('data-testid')).toBe('subagent-summary-text');
  });

  it('puts no tier on the line of a subagent that is not a Run, or of a Run this window has not read', () => {
    vi.spyOn(agentDomain, 'useOptionalAgentDomain').mockReturnValue({
      state: agentDomain.initialAgentDomainState, reconcileRun: vi.fn(), dispatch: vi.fn(), cancel: vi.fn(async () => undefined),
    } as unknown as agentDomain.AgentDomainContextValue);
    render(<>
      <SubagentSummaryLine subagent={runSubagent('claude-task-1')} name="Explore" status="in_progress" glyph={null} className="" />
      <SubagentSummaryLine subagent={runSubagent(agentRunSessionId({ backendConnectionId: 'local', id: 'unread' }))} name="Exec" status="in_progress" glyph={null} className="" />
    </>);
    expect(screen.getAllByTestId('subagent-summary')).toHaveLength(2);
    expect(screen.queryByTestId('agent-run-tier')).toBeNull();
  });

  it('leads a waiting Run’s detail with its request, not with the steps before it', () => {
    const activity: SubagentInfo['activity'] = [
      { id: 's1', kind: 'tool', title: 'Read a.ts', status: 'completed', toolKind: 'Read', detail: 'a.ts' },
      { id: 's2', kind: 'tool', title: 'Bash npm test', status: 'in_progress', toolKind: 'Bash', detail: 'npm test' },
    ];
    const running = withRun('run-steps', { status: AgentRunStatus.Running });
    const view = render(<SubagentDetail subagent={runSubagent(running, { activity })} />);
    expect(within(screen.getByTestId('subagent-live')).getAllByTestId('subagent-live-step')).toHaveLength(2);
    view.unmount();

    const waiting = withRun('run-ask', { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.Permission,
      invocationMode: AgentRunInvocationMode.Manual, parentNodeId: null }, [permission]);
    render(<SubagentDetail subagent={runSubagent(waiting, { activity })} />);
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy();
    expect(screen.queryByTestId('subagent-live')).toBeNull();
    // Every step is behind the Steps row.
    fireEvent.click(screen.getByRole('button', { name: 'Steps 2' }));
    expect(screen.getAllByTestId('subagent-activity-row')).toHaveLength(2);
  });

  it('shows the subagent’s own line for a Run this window has not read', () => {
    vi.spyOn(agentDomain, 'useOptionalAgentDomain').mockReturnValue({
      state: agentDomain.initialAgentDomainState, reconcileRun: vi.fn(), dispatch: vi.fn(), cancel: vi.fn(async () => undefined),
    } as unknown as agentDomain.AgentDomainContextValue);
    const sessionId = agentRunSessionId({ backendConnectionId: 'local', id: 'unread' });
    render(<SubagentDetail subagent={runSubagent(sessionId, { model: 'gpt-6.2-astra', source: 'codex', usage: { totalTokens: 12_400 } })} />);
    expect(screen.getByTestId('subagent-meta').textContent).toBe('gpt-6.2-astra · 12k tokens · codex');
    expect(screen.queryByRole('button', { name: /Stop|Open as chat/ })).toBeNull();
  });

  it('ends a running Run’s detail with its runtime, Stop and Open as chat', () => {
    const sessionId = withRun('run-live', { status: AgentRunStatus.Running });
    render(<SubagentDetail subagent={runSubagent(sessionId, { usage: { totalTokens: 12_400 } })} />);
    const detail = screen.getByTestId('subagent-detail');
    expect(within(detail).getByTestId('subagent-meta').textContent).toBe('Git worktree · Codex gpt-6.2-astra · 12k tokens');
    expect(within(detail).getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(within(detail).getByRole('button', { name: 'Open as chat' })).toBeTruthy();
    // It still runs: no changes to list yet.
    expect(within(detail).queryByRole('button', { name: /Changes/ })).toBeNull();
    expect(api.getAgentRunChanges).not.toHaveBeenCalled();
    // The footer is the detail's last row.
    expect(detail.lastElementChild).toBe(screen.getByTestId('agent-run-detail-foot'));
  });

  it('ends a completed Run’s detail with Open as chat, its changes behind their row above the task', async () => {
    api.getAgentRunChanges.mockResolvedValue({ version: 1, runId: 'run-done', status: 'pending', files: [
      { path: 'a.ts', added: 1, removed: 0 }, { path: 'b.ts', added: 2, removed: 1 }, { path: 'c.ts', added: 0, removed: 3 },
    ], conflicts: [] });
    const sessionId = withRun('run-done', { status: AgentRunStatus.Completed, completedAt: 20 });
    render(<SubagentDetail subagent={runSubagent(sessionId, { status: 'terminated', outcome: 'completed', result: 'Fixed.' })} />);
    const detail = screen.getByTestId('subagent-detail');
    const changes = await within(detail).findByRole('button', { name: 'Changes 3 files' });
    expect(changes.getAttribute('aria-expanded')).toBe('false');
    expect(within(detail).queryByRole('list', { name: 'Changed files' })).toBeNull();
    // Result, then Changes, then the task.
    const after = (node: Element) => changes.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(after(within(detail).getByTestId('subagent-result'))).toBe(0);
    expect(after(within(detail).getByTestId('subagent-task'))).toBeTruthy();
    expect(within(detail).getByTestId('subagent-meta').textContent).toBe('Git worktree · Codex gpt-6.2-astra');
    const branch = within(detail).getByRole('button', { name: 'Open as chat' });
    // The bordered button, as Stop is.
    expect(branch.className).not.toContain('ui-btn--ghost');
    expect(within(detail).queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});
