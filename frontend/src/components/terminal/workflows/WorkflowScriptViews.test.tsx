import React, { useEffect } from 'react';
import { OPEN_BACKGROUND_WORK_EVENT, readOpenBackgroundWorkDetail } from '../backgroundWork/backgroundWorkEvents';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkflowChangesDto, WorkflowNodeDto, WorkflowRunDtoV1, WorkflowScriptPlanViewV1 } from 'michi-shared';
import { WorkflowRunCard } from './WorkflowRunCard';
import { WorkflowRunPane } from './WorkflowRunPane';
import { WorktreeChanges } from './WorktreeChanges';
import { WorkflowSaveRow } from './WorkflowSaveRow';
import { WorkflowScriptReceipt } from './WorkflowScriptReceipt';
import { useWorkflowPlanCommands } from './useWorkflowPlanCommands';
import { WorkflowScriptCommandsContext, type WorkflowScriptRunCommands } from './workflowScriptCommands';
import { coarseSpan, watchSummary, workflowChipOf, workflowNow, workflowTokensLabel } from './workflowPresentation';
import { WorkflowWorkCard } from '../backgroundWork/WorkflowWorkCard';
import { COMPARE_RUN_ID, compareRun, startedCompareRun } from '../multiModel/compareRunTestData';
import { WorkflowDomainProvider, useOptionalWorkflowDomain, workflowRunKey, type WorkflowDomainApi, type WorkflowScriptApi } from '../../../state/workflowDomain';
import { resetWorkflowScriptsAvailability } from '../../../state/workflowScriptsAvailability';
import { WorkflowScriptsMissingError } from '../../../services/api/workflowScripts';
import type { ToolCallState } from '../../../state/chatTypes';

const chat = vi.hoisted(() => ({ actions: null as null | Record<string, ReturnType<typeof vi.fn>> }));
vi.mock('../../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../../state/chatStore')>('../../../state/chatStore');
  return { ...actual, useOptionalChatActions: () => chat.actions };
});
vi.mock('../../../services/api/multiModelRuns', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/multiModelRuns')>('../../../services/api/multiModelRuns');
  return { ...actual, fetchReadyModels: vi.fn(async () => ({ version: 1, runtimes: [] })) };
});
// GET /workflows: this backend has script workflows unless a test says it predates them.
const library = vi.hoisted(() => ({ list: vi.fn(async (): Promise<unknown[] | null> => []) }));
vi.mock('../../../services/api/workflowScripts', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/workflowScripts')>('../../../services/api/workflowScripts');
  return { ...actual, listWorkflowTemplates: library.list };
});

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const plan = (patch: Partial<WorkflowScriptPlanViewV1> = {}): WorkflowScriptPlanViewV1 => ({
  phase: 'started', planRevision: 1, roles: [],
  phases: [{ title: 'Draft' }, { title: 'Review' }, { title: 'Revise' }, { title: 'Decide' }],
  ...patch,
});

const node = (id: string, patch: Partial<WorkflowNodeDto>): WorkflowNodeDto => ({ id, kind: 'agent', title: id, status: 'queued', ...patch });

/** The review loop of design §4 mid-run: Draft done, round 2 of Review running on Codex, Kiro done. */
function reviewRun(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_review', runtime: 'michi', nativeId: 'mm_review', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: 'toolu_run',
    name: 'review-loop', description: 'Opus 5.5 drafts, GPT-6.1 sol and Sonnet 5 review until both approve', status: 'running',
    nodes: [
      node('p1', { kind: 'phase', title: 'Draft', status: 'completed', phaseIndex: 1 }),
      node('d1', { parentId: 'p1', title: 'Opus 5.5', status: 'completed', runtime: 'claude', model: 'claude-opus-5-5', open: { thread: 'n-branch' }, result: 'Draft v1 · 4.1k chars', phaseIndex: 1 }),
      node('p2', { kind: 'phase', title: 'Review', status: 'running', phaseIndex: 2 }),
      node('r2c', { parentId: 'p2', title: 'GPT-6.1 sol', status: 'running', runtime: 'codex', model: 'gpt-6.1-sol', open: { run: 'ar_codex' }, statusMessage: 'Reading src/payments/retry.ts', phaseIndex: 2, startedAt: NOW - MIN }),
      node('r2k', { parentId: 'p2', title: 'Sonnet 5', status: 'completed', runtime: 'kiro', open: { run: 'ar_kiro' }, result: 'APPROVED', phaseIndex: 2 }),
      node('p3', { kind: 'phase', title: 'Revise', status: 'queued', phaseIndex: 3 }),
      node('p4', { kind: 'phase', title: 'Decide', status: 'queued', phaseIndex: 4 }),
    ],
    log: [{ at: NOW - 5 * MIN, text: 'Resumed after the backend restarted · 7 steps kept, none rerun' }],
    actions: ['pause', 'stop'], startedAt: NOW - 10 * MIN, updatedAt: NOW, revision: 4,
    usage: { totalTokens: 1_120_000, toolUses: 31 },
    runtimes: ['claude', 'codex', 'kiro'], limits: { tokens: 3_000_000 }, startedBy: { by: 'user', recipe: 'review-loop' },
    scriptPlan: plan(),
    ...patch,
  };
}

/** respond-to-review waiting on a CR: no step at work, one wait open (U5). */
function watchRun(paused = false): WorkflowRunDtoV1 {
  return reviewRun({
    name: 'respond-to-review', description: undefined, runtimes: ['claude'], startedBy: { by: 'user', recipe: 'respond-to-review' },
    status: paused ? 'paused' : 'running', statusDetail: paused ? 'Authentication expired · the 22h 48m left resumes after you sign in' : undefined,
    nodes: [
      node('p1', { kind: 'phase', title: 'Publish', status: 'completed', phaseIndex: 1 }),
      node('pub', { parentId: 'p1', title: 'Opus 5.5', status: 'completed', runtime: 'claude', result: 'Revision 4 posted', phaseIndex: 1 }),
      node('p2', { kind: 'phase', title: 'Wait for review', status: paused ? 'paused' : 'running', phaseIndex: 2 }),
      node('w2', {
        parentId: 'p2', kind: 'watch', title: 'CR-100000001', status: paused ? 'paused' : 'running', phaseIndex: 2, startedAt: NOW - 72 * MIN,
        statusMessage: paused ? 'Authentication expired · checks paused, 22h 48m left kept' : undefined,
        watch: { polls: 14, lastPollAt: NOW - 2 * MIN, lastOutcome: 'idle', label: 'a new reviewer comment on CR-100000001', link: 'https://reviews.example.org/reviews/CR-100000001', nextCheckAt: NOW + 3 * MIN, giveUpAt: NOW + (22 * 60 + 48) * MIN },
      }),
      node('p3', { kind: 'phase', title: 'Answer', status: 'queued', phaseIndex: 3 }),
    ],
  });
}

const CHANGES: WorkflowChangesDto = {
  status: 'pending', worktrees: 14,
  files: [{ path: 'src/payments/capture.ts', added: 14, removed: 11 }, { path: 'src/payments/refund.ts', added: 9, removed: 9 }],
  moreFiles: { count: 12, added: 203, removed: 178 },
};

describe('script runs on the chat card', () => {
  it('names its runtimes, tokens against the limit and the recipe it started from (U1, U9, U10)', () => {
    vi.useFakeTimers({ now: NOW });
    try {
      render(<WorkflowRunCard run={reviewRun()} />);
      const card = screen.getByTestId('workflow-run-card');
      expect(within(card).getByTestId('workflow-runtimes').textContent).toBe('ClaudeCodexKiro');
      expect(card.textContent).toContain('1.12M / 3M tokens');
      expect(within(card).getByTestId('workflow-started-by').textContent).toBe('Started from /review-loop');
      expect(card.textContent).toContain('2/3 agents');
      // The one running step, with its runtime's dot.
      expect(within(card).getByTestId('workflow-now-step').querySelector('.wf-rt-dot')).toBeTruthy();
      expect(within(card).getByTestId('workflow-now').textContent).toBe('❯GPT-6.1 solReading src/payments/retry.ts');
    } finally {
      vi.useRealTimers();
    }
  });

  it('an agent starting your recipe, and what this run does differently (U10, U19)', () => {
    render(<WorkflowRunCard run={reviewRun({ startedBy: { by: 'agent', recipe: 'compare-abc', model: 'Opus 5.5' }, overrides: ['This run allows up to 5 rounds instead of 3'] })} />);
    expect(screen.getByTestId('workflow-started-by').textContent).toBe('Opus 5.5 started your /compare-abc');
    expect(screen.getByTestId('workflow-override').textContent).toBe('This run allows up to 5 rounds instead of 3');
  });

  it('waiting on a CR is a grey Waiting chip, no running light, and says what it waits for (U5)', () => {
    vi.useFakeTimers({ now: NOW });
    try {
      render(<WorkflowRunCard run={watchRun()} />);
      const card = screen.getByTestId('workflow-run-card');
      expect(card.getAttribute('aria-label')).toBe('Workflow respond-to-review, waiting');
      expect(card.textContent).toContain('Waiting');
      expect(card.querySelector('.term-dot-i--run')).toBeNull();
      const now = within(card).getByTestId('workflow-now');
      expect(now.hasAttribute('data-wait')).toBe(true);
      expect(now.textContent).toBe('◷Waitinga new reviewer comment on CR-100000001 · next check in 3m');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Authentication expired pauses the wait: Paused, and why (U5)', () => {
    render(<WorkflowRunCard run={watchRun(true)} />);
    const now = screen.getByTestId('workflow-now');
    expect(now.textContent).toBe('◷PausedAuthentication expired · the 22h 48m left resumes after you sign in');
    expect(screen.getByTestId('workflow-run-card').textContent).toContain('Paused');
  });

  it('a gate, a spent budget and a replay that went another way ask like a tool approval (U3, U4)', () => {
    const onAnswer = vi.fn();
    render(<WorkflowRunCard onAnswer={onAnswer} run={reviewRun({
      approvals: [
        { id: 'g', kind: 'question', title: 'Both reviewers approved draft v3. Take it?', options: [{ optionId: 'take', name: 'Take it' }, { optionId: 'more', name: 'One more round' }], requestedAt: NOW },
        { id: 'b', kind: 'budget', title: 'This run used its 3.0M tokens', detail: 'Paused before Revise · round 3.', options: [{ optionId: 'more', name: '+50% and continue' }, { optionId: 'stop', name: 'Stop', kind: 'reject_once' }], requestedAt: NOW },
      ],
    })} />);
    const gate = screen.getByRole('group', { name: 'Answer needed: Both reviewers approved draft v3. Take it?' });
    expect(gate.textContent).toContain('the script asks');
    const budget = screen.getByRole('group', { name: 'Decision needed: This run used its 3.0M tokens' });
    expect(budget.textContent).toContain('budget');
    fireEvent.click(within(gate).getByRole('button', { name: 'One more round' }));
    expect(onAnswer).toHaveBeenCalledWith('g', 'more');
    expect(screen.getByTestId('workflow-run-card').textContent).toContain('Needs you');
  });

  it('a finished run says what its worktrees changed (U12)', () => {
    render(<WorkflowRunCard run={reviewRun({ status: 'completed', endedAt: NOW, actions: [], changes: CHANGES })} />);
    expect(screen.getByTestId('workflow-changes-line').textContent).toBe('14 files changed in 14 worktrees · not applied yet');
  });
});

describe('workflow presentation for script runs', () => {
  it('tokens, chips and waits', () => {
    expect(workflowTokensLabel({ usage: { totalTokens: 860_000 } })).toBe('860k tokens');
    expect(workflowTokensLabel({ usage: { totalTokens: 860_000 }, limits: { tokens: 2_000_000 } })).toBe('860k / 2M tokens');
    expect(workflowChipOf(watchRun()).kind).toBe('waiting');
    expect(workflowChipOf(reviewRun()).kind).toBe('running');
    expect(workflowChipOf(watchRun(true)).kind).toBe('paused');
    expect(workflowNow(reviewRun({ status: 'completed' }))).toBeUndefined();
    expect(coarseSpan(30_000)).toBe('1m');
    expect(coarseSpan((22 * 60 + 47.5) * MIN)).toBe('22h 48m');
    const [wait] = watchRun().nodes.filter((item) => item.kind === 'watch');
    expect(watchSummary(wait, NOW)).toBe('Checked 2m ago · next in 3m');
    const [paused] = watchRun(true).nodes.filter((item) => item.kind === 'watch');
    expect(watchSummary(paused, NOW)).toBe('Authentication expired · checks paused, 22h 48m left kept');
  });
});

describe('WorktreeChanges and the save row', () => {
  it('lists the files and applies, reviews or discards them all together (U12)', () => {
    const commands = { apply: vi.fn(), reviewDiff: vi.fn(), discard: vi.fn() };
    const { rerender } = render(<WorktreeChanges changes={CHANGES} commands={commands} />);
    const box = screen.getByTestId('workflow-changes');
    expect(box.textContent).toContain('Changes · 14 files in 14 worktrees · not applied');
    expect(within(box).getByRole('list', { name: 'Changed files' }).textContent).toContain('12 more+203−178');
    fireEvent.click(screen.getByRole('button', { name: 'Apply to this checkout' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review diff' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect([commands.apply, commands.reviewDiff, commands.discard].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    rerender(<WorktreeChanges changes={CHANGES} commands={commands} pending="apply" />);
    expect((screen.getByRole('button', { name: 'Applying…' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<WorktreeChanges changes={{ ...CHANGES, status: 'conflict', conflicts: [{ agentRunId: 'ar_9', nodeId: 'n9', files: ['src/billing/invoice.ts'] }] }} commands={commands}
      stepName={(id) => (id === 'n9' ? 'invoice.ts' : undefined)} />);
    expect(screen.getByTestId('workflow-change-conflicts').textContent).toBe('invoice.tssrc/billing/invoice.ts');
    expect(screen.queryByRole('button', { name: 'Apply to this checkout' })).toBeNull();
    rerender(<WorktreeChanges changes={CHANGES} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('saves to the repo or for you, then says how to run it (U13)', () => {
    const onSave = vi.fn();
    const { rerender } = render(<WorkflowSaveRow save={{ name: 'review-loop' }} onSave={onSave} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Just me' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith('personal');
    rerender(<WorkflowSaveRow save={{ name: 'review-loop' }} onSave={onSave} repoAvailable={false} />);
    expect((screen.getByRole('radio', { name: 'This repo' }) as HTMLInputElement).disabled).toBe(true);
    rerender(<WorkflowSaveRow save={{ name: 'review-loop', saved: { source: 'repo' } }} />);
    expect(screen.getByTestId('workflow-save').textContent).toBe('Saved in this repo. Run it with /review-loop · it starts without a plan card next time');
    rerender(<WorkflowSaveRow save={{ name: 'review-loop' }} />);
    expect(screen.queryByTestId('workflow-save')).toBeNull();
  });
});

/** The domain holding `run`, as the feed would give it. */
function Loaded({ run, children }: { run: WorkflowRunDtoV1; children: React.ReactNode }) {
  const domain = useOptionalWorkflowDomain();
  useEffect(() => { void domain?.load({ backendConnectionId: 'local', id: run.id }); }, [domain, run.id]);
  return <>{children}</>;
}

function withDomain(run: WorkflowRunDtoV1, ui: React.ReactNode, commands?: WorkflowScriptRunCommands) {
  const api: WorkflowDomainApi = { get: vi.fn(async () => run), act: vi.fn(async () => run), answer: vi.fn(async () => run), subscribe: vi.fn(() => () => {}) };
  const tree = (
    <WorkflowDomainProvider api={api}>
      <Loaded run={run}>{ui}</Loaded>
    </WorkflowDomainProvider>
  );
  return render(commands ? <WorkflowScriptCommandsContext.Provider value={{ commandsFor: () => commands }}>{tree}</WorkflowScriptCommandsContext.Provider> : tree);
}

const RUN_KEY = (id: string) => workflowRunKey({ backendConnectionId: 'local', id });

describe('script runs on the Background work card', () => {
  it('numbers its stages as the plan, names runtimes and the recipe, and opens a step\'s own conversation (B, U1, U2, U10)', async () => {
    chat.actions = { openPanesSideBySide: vi.fn() };
    const opened = vi.fn();
    const listener = (event: Event) => opened(readOpenBackgroundWorkDetail(event));
    window.addEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
    try {
      withDomain(reviewRun(), <WorkflowWorkCard runKey={RUN_KEY('wfr_review')} rowKey="row" expanded onToggle={() => {}} />);
      const card = await screen.findByTestId('background-workflow-row');
      expect(within(card).getAllByTestId('workflow-stage').map((stage) => stage.getAttribute('aria-label'))).toEqual([
        '1. Draft, done', '2. Review, running, 1/2', '3. Revise, queued', '4. Decide, queued',
      ]);
      expect(within(card).getByTestId('workflow-runtimes').textContent).toBe('ClaudeCodexKiro');
      expect(card.textContent).toContain('1.12M / 3M tokens');
      expect(within(card).getByTestId('workflow-started-by').textContent).toBe('Started from /review-loop · Settings › Workflows');
      // The stage of two reviewers keeps their rows behind Show outputs.
      fireEvent.click(within(card).getByTestId('workflow-outputs-toggle'));
      fireEvent.click(within(card).getByRole('button', { name: /^GPT-6\.1 sol, running/ }));
      const detail = within(card).getByTestId('workflow-node-detail');
      expect(detail.textContent).toContain('Codex · gpt-6.1-sol · Agent Run');
      fireEvent.click(within(detail).getByRole('button', { name: 'Open run ›' }));
      // A step's Run opens as the subagent of the chat that started the workflow.
      expect(opened).toHaveBeenCalledWith({ nodeId: 'caller', focus: { kind: 'subagent', sessionId: 'agent-run:local:ar_codex' } });
      fireEvent.click(within(card).getByRole('button', { name: /^1\. Draft/ }));
      fireEvent.click(within(card).getByRole('button', { name: /^Opus 5\.5, done/ }));
      fireEvent.click(within(card).getByRole('button', { name: 'Open branch ›' }));
      expect(chat.actions.openPanesSideBySide).toHaveBeenCalledWith('caller', ['n-branch'], { focusNodeId: 'n-branch' });
    } finally {
      window.removeEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
      chat.actions = null;
    }
  });

  it('a gate\'s question is "Needs your answer"; a budget or replay is "Needs you" (U3, U4)', async () => {
    const question = { id: 'g', kind: 'question' as const, title: 'Take it?', options: [{ optionId: 'y', name: 'Take it' }], requestedAt: NOW };
    const { unmount } = withDomain(reviewRun({ approvals: [question] }), <WorkflowWorkCard runKey={RUN_KEY('wfr_review')} rowKey="row" expanded={false} onToggle={() => {}} />);
    const box = await screen.findByTestId('workflow-approvals');
    expect(box.textContent).toMatch(/^Needs your answerTake it\?the script asks/);
    unmount();
    withDomain(reviewRun({ approvals: [{ ...question, kind: 'diverged', title: 'This run took a different path after Michi updated' }] }),
      <WorkflowWorkCard runKey={RUN_KEY('wfr_review')} rowKey="row" expanded={false} onToggle={() => {}} />);
    expect((await screen.findByTestId('workflow-approvals')).textContent).toMatch(/^Needs youThis run took a different path after Michi updatedreplay/);
  });

  it('a wait\'s row says when it checks; its detail checks now or stops waiting, or refreshes Authentication (U5)', async () => {
    const commands = { checkWait: vi.fn(), stopWait: vi.fn(), refreshAuthentication: vi.fn() };
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    try {
      const { unmount } = withDomain(watchRun(), <WorkflowWorkCard runKey={RUN_KEY('wfr_review')} rowKey="row" expanded onToggle={() => {}} />, commands);
      const card = await screen.findByTestId('background-workflow-row');
      expect(within(card).getByTestId('background-workflow-status').getAttribute('data-chip')).toBe('waiting');
      expect(within(card).getAllByTestId('workflow-stage')[1].getAttribute('data-stage-state')).toBe('watch');
      const row = within(card).getByRole('button', { name: /^CR-100000001, running: Checked 2m ago · next in 3m/ });
      fireEvent.click(row);
      const detail = within(card).getByTestId('workflow-node-detail');
      expect(within(detail).getByRole('link', { name: 'a new reviewer comment on CR-100000001 ↗' }).getAttribute('href')).toBe('https://reviews.example.org/reviews/CR-100000001');
      expect(detail.textContent).toContain('14 checks · gives up in 22h 48m');
      fireEvent.click(within(detail).getByRole('button', { name: 'Check now' }));
      fireEvent.click(within(detail).getByRole('button', { name: 'Stop waiting' }));
      expect(commands.checkWait).toHaveBeenCalledWith('w2');
      expect(commands.stopWait).toHaveBeenCalledWith('w2');
      unmount();
      withDomain(watchRun(true), <WorkflowWorkCard runKey={RUN_KEY('wfr_review')} rowKey="row" expanded onToggle={() => {}} />, commands);
      const paused = await screen.findByTestId('background-workflow-row');
      fireEvent.click(within(paused).getByRole('button', { name: /^CR-100000001, paused: Authentication expired/ }));
      fireEvent.click(within(paused).getByRole('button', { name: 'Refresh Authentication' }));
      expect(commands.refreshAuthentication).toHaveBeenCalledTimes(1);
      expect(within(paused).queryByRole('button', { name: 'Check now' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a finished run offers Apply for its worktrees and Save as /name; a failed step offers Retry (U12, U13, U16)', async () => {
    const commands = { apply: vi.fn(), discard: vi.fn(), reviewDiff: vi.fn(), save: vi.fn(), retryStep: vi.fn() };
    const finished = reviewRun({
      status: 'completed', endedAt: NOW, actions: [], changes: CHANGES, save: { name: 'review-loop' }, startedBy: undefined,
      nodes: reviewRun().nodes.map((item) => (item.id === 'r2c' ? { ...item, status: 'failed' as const, error: 'Stream ended before it answered' }
        : item.status === 'running' || item.status === 'queued' ? { ...item, status: 'completed' as const } : item)),
    });
    withDomain(finished, <WorkflowWorkCard runKey={RUN_KEY('wfr_review')} rowKey="row" expanded onToggle={() => {}} />, commands);
    const card = await screen.findByTestId('background-workflow-row');
    fireEvent.click(within(card).getByRole('button', { name: 'Apply to this checkout' }));
    expect(commands.apply).toHaveBeenCalledTimes(1);
    fireEvent.click(within(within(card).getByTestId('workflow-save')).getByRole('button', { name: 'Save' }));
    expect(commands.save).toHaveBeenCalledWith('repo');
    fireEvent.click(within(card).getByRole('button', { name: /^2\. Review/ }));
    fireEvent.click(within(card).getByTestId('workflow-outputs-toggle'));
    const failed = within(card).getByRole('button', { name: /^GPT-6\.1 sol, failed/ });
    if (failed.getAttribute('aria-expanded') !== 'true') fireEvent.click(failed);
    fireEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(commands.retryStep).toHaveBeenCalledWith('r2c');
  });
});

describe('the script run pane', () => {
  it('names runtimes, opens a step\'s branch and shows the changes (U1, U2, U12)', () => {
    chat.actions = { openPanesSideBySide: vi.fn() };
    try {
      render(
        <WorkflowScriptCommandsContext.Provider value={{ commandsFor: () => ({ apply: vi.fn() }) }}>
          <WorkflowRunPane run={reviewRun({ status: 'completed', endedAt: NOW, actions: [], changes: CHANGES })} identity={{ backendConnectionId: 'local', id: 'wfr_review' }} onClose={() => {}} />
        </WorkflowScriptCommandsContext.Provider>,
      );
      const pane = screen.getByTestId('workflow-run-pane');
      expect(within(pane).getAllByTestId('workflow-runtimes')[0].textContent).toBe('ClaudeCodexKiro');
      expect(within(pane).getByTestId('workflow-started-by').textContent).toBe('Started from /review-loop');
      fireEvent.click(within(pane).getByRole('button', { name: 'open branch: Opus 5.5' }));
      expect(chat.actions.openPanesSideBySide).toHaveBeenCalledWith('caller', ['n-branch'], { focusNodeId: 'n-branch' });
      expect(within(pane).getByRole('button', { name: 'Apply to this checkout' })).toBeTruthy();
    } finally {
      chat.actions = null;
    }
  });
});

/** A Kiro workflow whose only open node is a watch polling a pipeline (kiroWorkflowFold's watch_poll): no script plan. */
function kiroWatchRun(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_kiro', runtime: 'kiro', nativeId: 'kiro_deploy', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: 'toolu_kiro',
    name: 'deploy-watch', status: 'running',
    nodes: [
      node('deploy', { kind: 'group', title: 'Deploy', status: 'running' }),
      node('build', { parentId: 'deploy', kind: 'step', title: 'build', status: 'completed', result: 'Built 3 packages' }),
      node('pipeline', { parentId: 'deploy', kind: 'watch', title: 'pipeline', status: 'running', startedAt: NOW - 5 * MIN, watch: { polls: 3, lastPollAt: NOW - 2 * MIN, lastOutcome: 'idle' } }),
    ],
    log: [{ at: NOW - MIN, text: 'Watching the pipeline' }],
    actions: ['stop'], startedAt: NOW - 10 * MIN, updatedAt: NOW, revision: 3,
    ...patch,
  };
}

describe('Claude and Kiro runs with the Workflows toggle off', () => {
  it('a Kiro run waiting on a watch reads as running, as it always has (no U5 presentation)', async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    try {
      expect(workflowChipOf(kiroWatchRun()).kind).toBe('running');
      expect(workflowNow(kiroWatchRun(), NOW)).toEqual({ detail: 'Watching the pipeline' });
      const { unmount } = render(<WorkflowRunCard run={kiroWatchRun()} />);
      const card = screen.getByTestId('workflow-run-card');
      expect(card.getAttribute('aria-label')).toBe('Workflow deploy-watch, running');
      expect(card.querySelector('.term-dot-i--run')).toBeTruthy();
      expect(card.textContent).not.toContain('◷');
      expect(within(card).getByTestId('workflow-now').hasAttribute('data-wait')).toBe(false);
      expect(within(card).getByTestId('workflow-now').textContent).toBe('❯Watching the pipeline');
      unmount();

      const view = withDomain(kiroWatchRun(), <WorkflowWorkCard runKey={RUN_KEY('wfr_kiro')} rowKey="row" expanded onToggle={() => {}} />);
      const work = await screen.findByTestId('background-workflow-row');
      expect(within(work).getByTestId('background-workflow-status').getAttribute('data-chip')).toBe('running');
      expect(within(work).getAllByTestId('workflow-stage').map((stage) => stage.getAttribute('data-stage-state'))).toEqual(['running']);
      expect(work.textContent).not.toMatch(/◷|Checked|Not checked yet/);
      fireEvent.click(within(work).getByRole('button', { name: /^pipeline, running/ }));
      expect(within(work).getByTestId('workflow-node-detail').textContent).not.toMatch(/checks|Waits for/);
      view.unmount();

      const approval = { id: 'a', title: 'Run deploy.sh?', options: [{ optionId: 'ok', name: 'Allow' }], requestedAt: NOW };
      render(<WorkflowRunPane run={kiroWatchRun({ approvals: [approval] })} identity={{ backendConnectionId: 'local', id: 'wfr_kiro' }} onClose={() => {}} />);
      const pane = screen.getByTestId('workflow-run-pane');
      expect(pane.textContent).not.toMatch(/Checked|Not checked yet/);
      expect(pane.textContent).toContain('needs approval');
      expect(pane.textContent).not.toContain('needs your approval');
    } finally {
      vi.useRealTimers();
    }
  });
});

const tool = (id: string, result: unknown, title = 'mcp____michi_internal____propose_workflow'): ToolCallState => ({
  id, title, status: 'completed', kind: 'tool', output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(result) }] }),
} as ToolCallState);

describe('WorkflowScriptReceipt', () => {
  it('shows the plan card under the reply that proposed it, the run card once started, and one line where a later reply revised it', async () => {
    const proposed = reviewRun({ status: 'paused', scriptPlan: plan({ phase: 'proposed', planRevision: 2, roles: [], script: 'export const meta = {}' }) });
    const { unmount } = withDomain(proposed, <WorkflowScriptReceipt tools={[tool('t1', { status: 'workflow_proposed', runId: 'wfr_review', revision: 2 })]} />);
    expect((await screen.findByTestId('workflow-plan-card')).getAttribute('data-revision')).toBe('2');
    unmount();
    const earlier = withDomain(proposed, <WorkflowScriptReceipt tools={[tool('t1', { status: 'workflow_proposed', runId: 'wfr_review', revision: 1 })]} />);
    expect((await screen.findByTestId('workflow-plan-revised')).textContent).toContain('Plan revised below (version 2)');
    earlier.unmount();
    withDomain(reviewRun(), <WorkflowScriptReceipt tools={[tool('t2', { status: 'workflow_started', runId: 'wfr_review', revision: 1 }, 'mcp____michi_internal____run_workflow')]} />);
    expect((await screen.findByTestId('workflow-run-card')).textContent).toContain('Started from /review-loop');
  });

  it('an earlier reply keeps its one line once the revised plan starts or is cancelled: one card per run', async () => {
    for (const phase of ['started', 'cancelled'] as const) {
      const revised = reviewRun({ scriptPlan: plan({ phase, planRevision: 2 }), ...(phase === 'cancelled' ? { status: 'cancelled' as const, endedAt: NOW } : {}) });
      const { unmount } = withDomain(revised, <WorkflowScriptReceipt tools={[tool('t1', { status: 'workflow_proposed', runId: 'wfr_review', revision: 1 })]} />);
      expect((await screen.findByTestId('workflow-plan-revised')).textContent).toContain('Plan revised below (version 2)');
      expect(screen.queryByTestId('workflow-run-card')).toBeNull();
      expect(screen.queryByTestId('workflow-plan-card')).toBeNull();
      unmount();
    }
  });

  it("reads propose_workflow's own answer, and sends Start, Cancel and a model swap (meta rewritten in place) to the script's routes", async () => {
    const script = "export const meta = {\n  agents: {\n    kiroRev: { runtime: 'kiro', model: 'sonnet', access: 'read-only' },\n  },\n}";
    const proposed = reviewRun({ status: 'paused', scriptPlan: plan({
      phase: 'proposed', planRevision: 2, script, phases: [{ title: 'Review', detail: 'review it', agents: ['kiroRev'] }],
      roles: [{ key: 'kiroRev', runtimeId: 'kiro', runtimeLabel: 'Kiro', providerId: null, modelId: 'sonnet', modelLabel: 'Sonnet 5', access: 'read-only', executor: 'run' }],
    }) });
    const api: WorkflowDomainApi = { get: vi.fn(async () => proposed), act: vi.fn(), answer: vi.fn(), subscribe: vi.fn(() => () => {}) };
    const scriptApi = {
      start: vi.fn(async () => proposed), edit: vi.fn(async () => proposed), cancel: vi.fn(async () => proposed),
      changes: vi.fn(), wait: vi.fn(), save: vi.fn(), trust: vi.fn(), revoke: vi.fn(),
    } as unknown as WorkflowScriptApi & Record<keyof WorkflowScriptApi, ReturnType<typeof vi.fn>>;
    const commands: { current?: ReturnType<typeof useWorkflowPlanCommands> } = {};
    function Commands() {
      commands.current = useWorkflowPlanCommands({ backendConnectionId: 'local', id: 'wfr_review' });
      return null;
    }
    const answer = { status: 'proposed', shape: 'script', runId: 'wfr_review', planRevision: 2, name: 'review-loop', description: '', phases: [], roles: {}, next: '' };
    render(
      <WorkflowDomainProvider api={api} scriptApi={scriptApi}>
        <Loaded run={proposed}><WorkflowScriptReceipt tools={[tool('t1', answer)]} /><Commands /></Loaded>
      </WorkflowDomainProvider>,
    );
    const card = await screen.findByTestId('workflow-plan-card');
    expect(card.getAttribute('data-revision')).toBe('2');
    commands.current!.replaceRole('kiroRev', { runtimeId: 'pi', providerId: null, modelId: 'gemini' });
    await waitFor(() => expect(scriptApi.edit).toHaveBeenCalledWith('local', 'wfr_review',
      "export const meta = {\n  agents: {\n    kiroRev: { runtime: 'pi', model: 'gemini', access: 'read-only' },\n  },\n}", 2));
    fireEvent.click(within(card).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(scriptApi.start).toHaveBeenCalledWith('local', 'wfr_review', 2));
    fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(scriptApi.cancel).toHaveBeenCalledWith('local', 'wfr_review'));
    // A role the script does not spell out as a plain literal is not guessed at.
    commands.current!.replaceRole('missing', { runtimeId: 'pi' });
    expect((await within(card).findByRole('alert')).textContent).toContain('Michi couldn’t change missing in this script');
    expect(scriptApi.edit).toHaveBeenCalledTimes(1);
  });

  it('shows no plan card on a backend from before script workflows', async () => {
    resetWorkflowScriptsAvailability();
    library.list.mockRejectedValueOnce(new WorkflowScriptsMissingError());
    try {
      const proposed = reviewRun({ status: 'paused', scriptPlan: plan({ phase: 'proposed', planRevision: 1, script: 'export const meta = {}' }) });
      const { container } = withDomain(proposed, <WorkflowScriptReceipt tools={[tool('t1', { status: 'workflow_proposed', runId: 'wfr_review', revision: 1 })]} />);
      await waitFor(() => expect(library.list).toHaveBeenCalled());
      await waitFor(() => expect(container.querySelector('[data-testid="workflow-plan-card"]')).toBeNull());
    } finally {
      resetWorkflowScriptsAvailability();
    }
  });

  it('ignores a multi-model proposal and other tools', async () => {
    const { container } = withDomain(reviewRun(), <WorkflowScriptReceipt tools={[
      tool('t3', { status: 'proposed', runId: 'wfr_review', nativeId: 'mm_review', shape: 'graph', revision: 1 }, 'mcp____michi_internal____propose_multi_model_plan'),
    ]} />);
    await waitFor(() => expect(container.querySelector('[data-testid="workflow-run-card"]')).toBeNull());
  });
});

describe('a Compare on the workflow engine', () => {
  const proposed = { status: 'workflow_proposed', runId: COMPARE_RUN_ID, revision: 1 };

  it('the workflow receipt shows the compare skin, not the plan or run card', async () => {
    const { unmount } = withDomain(compareRun(), <WorkflowScriptReceipt tools={[tool('t1', proposed)]} />);
    expect((await screen.findByTestId('multi-model-card')).getAttribute('data-phase')).toBe('proposed');
    expect(screen.queryByTestId('workflow-plan-card')).toBeNull();
    unmount();
    withDomain(startedCompareRun(), <WorkflowScriptReceipt tools={[tool('t1', proposed)]} />);
    const card = await screen.findByTestId('multi-model-card');
    expect(card.querySelector('[data-key="synth"]')).toBeTruthy();
    expect(screen.queryByTestId('workflow-run-card')).toBeNull();
  });

  it('the Background work card is the compare skin', async () => {
    withDomain(startedCompareRun(), <WorkflowWorkCard runKey={RUN_KEY(COMPARE_RUN_ID)} rowKey="row" expanded onToggle={() => {}} />);
    const card = await screen.findByTestId('multi-model-card');
    expect(card.closest('[data-testid="background-workflow-row"]')?.getAttribute('data-background-work-key')).toBe('row');
    expect(screen.queryByTestId('workflow-stage')).toBeNull();
  });
});
