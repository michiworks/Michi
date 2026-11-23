import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MultiModelGraphLaneView,
  MultiModelGraphStepView,
  MultiModelGraphView,
  WorkflowApprovalDto,
  WorkflowNodeDto,
  WorkflowRunDtoV1,
} from 'michi-shared';
import { WorkflowDomainProvider, type WorkflowDomainApi } from '../../../../state/workflowDomain';
import { backendApiBase } from '../../../../config/backendConnections';
import { GraphProgressCard } from './GraphProgressCard';

const chat = vi.hoisted(() => ({ actions: null as null | { openPanesSideBySide: ReturnType<typeof vi.fn>; sendMessage: ReturnType<typeof vi.fn> } }));
vi.mock('../../../../state/chatStore', () => ({ useOptionalChatActions: () => chat.actions }));

const NOW = Date.parse('2026-11-15T14:40:00');
const identity = { backendConnectionId: 'local', id: 'wfr_1' };
const base = `${backendApiBase('local')}/multi-model-runs/wfr_1`;

const lane = (key: string, label: string, runtimeId: string, runtimeLabel: string, modelLabel: string, patch: Partial<MultiModelGraphLaneView> = {}): MultiModelGraphLaneView => ({
  key, label, runtimeId, providerId: null, modelId: null, effort: null, runtimeLabel, modelLabel, context: 'fresh', access: 'read-only', childNodeId: `child-${key}`, ...patch,
});

const step = (id: string, laneKey: string, wave: number, status: MultiModelGraphStepView['status'], patch: Partial<MultiModelGraphStepView> = {}): MultiModelGraphStepView => ({
  id, lane: laneKey, status, wave, access: 'read-only', context: 'fresh', inputs: [], minInputs: 0, promptPreview: '', segments: [], ...patch,
});

const LANES = [
  lane('author', 'Author', 'claude', 'Claude Code', 'Opus 5.5', { access: 'write' }),
  lane('ra', 'Reviewer A', 'codex', 'Codex', 'GPT-6.1'),
  lane('rb', 'Reviewer B', 'codex', 'Codex', 'GPT-6.1 mini'),
  lane('rc', 'Reviewer C', 'kiro', 'Kiro', 'Sonnet 5'),
];

/** The ranks are the backend's: here it puts the stalled Reviewer B before Reviewer C's approval. */
const RUNNING_STEPS = [
  step('draft', 'author', 1, 'completed', { access: 'write' }),
  step('review-a', 'ra', 2, 'completed', { inputs: ['draft'], minInputs: 1 }),
  step('review-b', 'rb', 2, 'running', { inputs: ['draft'], minInputs: 1, needsYouRank: 1 }),
  step('review-c', 'rc', 2, 'waiting', { inputs: ['draft'], minInputs: 1, needsYouRank: 2 }),
  step('revise', 'author', 3, 'pending', { access: 'write', inputs: ['review-a', 'review-b', 'review-c'], minInputs: 2 }),
];

const STALLED_ROOT = 'Reviewer B has been running rg -n retry for 12 min without output';
const APPROVAL_ROOT = 'Reviewer C waits for your approval of gh pr view 123 — fixture text';

type Node = Partial<WorkflowNodeDto> & { id: string };

const RUNNING_NODES: Node[] = [
  { id: 'review-b', currentTool: 'rg -n retry', blockedBy: { kind: 'stalled', text: 'has been running rg -n retry for 12 min without output', refs: [], root: STALLED_ROOT } },
  { id: 'review-c', blockedBy: { kind: 'approval', text: 'waits for your approval of gh pr view 123', refs: ['ap-1'], root: APPROVAL_ROOT, needsYou: true } },
  { id: 'revise', blockedBy: { kind: 'inputs', text: 'waits for Reviewer B and Reviewer C (1/3 inputs)', refs: ['review-b', 'review-c'], completed: 1, root: 'revise waits for Reviewer B; …' } },
];

const APPROVAL: WorkflowApprovalDto = {
  id: 'ap-1', nodeId: 'review-c', title: 'gh pr view 123', options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
  requestedAt: NOW - 240_000,
};

function view(patch: Partial<MultiModelGraphView> = {}): MultiModelGraphView {
  return {
    version: 2, phase: 'running', title: 'Review the payments retry design', taskPreview: '', planRevision: 1, callerNodeId: 'caller', callerMessageId: 'm1',
    autonomyChoices: ['ask'], autonomy: 'ask', budget: { limitTokens: null, usedTokens: 412_000 }, lanes: LANES, steps: RUNNING_STEPS,
    finish: { kind: 'deliver', step: 'revise', status: 'pending' }, startedAt: NOW - 372_000, ...patch,
  };
}

/** The run with its plan view and step nodes; its actions are the hub's for a running run whose Stop is registered. */
function run(graph: MultiModelGraphView, nodes: Node[], patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null, name: 'Review',
    status: 'running', nodes: nodes.map((node) => ({ kind: 'agent', title: node.id, status: 'running', ...node })), log: [], actions: ['stop'],
    startedAt: NOW - 372_000, updatedAt: NOW, revision: 7, multiModelGraph: graph, ...patch,
  };
}

let domainApi: WorkflowDomainApi;
function renderCard(runValue: WorkflowRunDtoV1, props: Partial<React.ComponentProps<typeof GraphProgressCard>> = {}) {
  const element = (r: WorkflowRunDtoV1) => (
    <WorkflowDomainProvider api={domainApi}><GraphProgressCard run={r} identity={identity} {...props} /></WorkflowDomainProvider>
  );
  const utils = render(element(runValue));
  return { ...utils, card: screen.getByTestId('graph-progress-card'), rerenderCard: (r: WorkflowRunDtoV1) => utils.rerender(element(r)) };
}

let fetchMock: ReturnType<typeof vi.fn>;
const urls = () => fetchMock.mock.calls.map(([url]) => url as string);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  chat.actions = { openPanesSideBySide: vi.fn(), sendMessage: vi.fn() };
  domainApi = { get: vi.fn(), act: vi.fn(), answer: vi.fn(async () => run(view(), RUNNING_NODES)), subscribe: vi.fn(() => () => {}) };
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: run(view(), RUNNING_NODES) })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('GraphProgressCard', () => {
  it('draws each step\'s chip in its wave, lists what needs you in the backend\'s order, and opens a step', () => {
    const { card } = renderCard(run(view(), RUNNING_NODES, { approvals: [APPROVAL] }));
    expect(within(card).getByTestId('graph-chip-run').textContent).toBe('Running6m 12s');
    const chips = within(within(card).getByTestId('graph-lanes')).getAllByTestId('graph-chip');
    expect(Object.fromEntries(chips.map((chip) => [chip.dataset.step, chip.dataset.tone]))).toEqual({
      draft: 'done', revise: 'idle', 'review-a': 'done', 'review-b': 'need', 'review-c': 'need',
    });
    // The backend's count of the inputs revise waits on.
    expect(within(card).getByRole('button', { name: 'revise, Waiting, 1 of 3 inputs' }).textContent).toBe('revise1/3');
    const needs = within(card).getAllByTestId('graph-need');
    expect(needs.map((row) => [row.dataset.step, row.dataset.kind])).toEqual([['review-b', 'stalled'], ['review-c', 'approval']]);
    expect(within(card).getByRole('heading', { name: 'Needs you (2)' })).toBeTruthy();
    expect(needs[0].querySelector('.line')?.textContent).toBe('has been running rg -n retry for 12 min without output');
    expect(within(needs[1]).getByTestId('graph-approval').textContent).toContain('gh pr view 123');
    expect(within(needs[1]).getByText('gh pr view 123').className).toContain('agent-verbatim');
    expect(within(card).getByTestId('graph-finish-status').textContent).toBe("Then revise's answer comes to this chat");
    expect(within(card).getByTestId('graph-budget').textContent).toBe('412k tokens used');

    fireEvent.click(within(card).getByRole('button', { name: 'Reviewer C, Needs you' }));
    expect(screen.getByRole('dialog', { name: 'Reviewer C' })).toBeTruthy();
  });

  it('says verbatim the chain of the latest step that waits on you, else what holds the first thing that needs you, else what a running step runs', () => {
    // Reviewer B's stall ranks first, but only Reviewer C's chain ends at you.
    const { card, rerenderCard } = renderCard(run(view(), RUNNING_NODES));
    const live = () => within(card).getByTestId('graph-live').textContent;
    expect(live()).toBe(APPROVAL_ROOT);
    const chain = 'revise waits for Reviewer C; Reviewer C waits for your approval of gh pr view 123';
    const [stalled, approval, revise] = RUNNING_NODES;
    rerenderCard(run(view(), [stalled, approval, { ...revise, blockedBy: { ...revise.blockedBy!, root: chain, needsYou: true } }]));
    expect(live()).toBe(chain);
    // A backend that marks no chain: what holds the first thing that needs you.
    rerenderCard(run(view(), [stalled, { ...approval, blockedBy: { ...approval.blockedBy!, needsYou: undefined } }, revise]));
    expect(live()).toBe(STALLED_ROOT);

    const calm = RUNNING_STEPS.map((entry) => ({ ...entry, needsYouRank: undefined }));
    rerenderCard(run(view({ steps: calm }), [{ id: 'review-b', currentTool: 'rg -n retry' }]));
    expect(within(card).getByTestId('graph-live').textContent).toBe('❯ Reviewer B · rg -n retry');
    expect(within(card).queryByRole('heading', { name: /Needs you/ })).toBeNull();
  });

  it('answers an approval in place, skips its step, opens its branch, and stops the run', async () => {
    const { card } = renderCard(run(view(), RUNNING_NODES, { approvals: [APPROVAL] }));
    const row = within(card).getAllByTestId('graph-need')[1];
    fireEvent.click(within(row).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(domainApi.answer).toHaveBeenCalledWith('local', 'wfr_1', 'ap-1', 'allow'));
    fireEvent.click(within(row).getByRole('button', { name: 'Skip this step' }));
    await waitFor(() => expect(urls()).toEqual([`${base}/steps/review-c/skip`]));
    fireEvent.click(within(row).getByRole('button', { name: 'Open branch' }));
    expect(chat.actions!.openPanesSideBySide).toHaveBeenCalledWith('caller', ['child-rc'], { focusNodeId: 'child-rc' });
    fireEvent.click(within(card).getByRole('button', { name: 'Stop all' }));
    await waitFor(() => expect(urls()[1]).toBe(`${base}/stop`));
  });

  it('holds a budget pause\'s steps in one row with +50% while the hub offers Resume, and says what the budget could not count', async () => {
    const paused = (id: string, laneKey: string, wave: number, rank: number) => step(id, laneKey, wave, 'pending', { needsYouRank: rank });
    const text = 'waits for you to continue: the token budget is used up (1.52M of 1.5M)';
    const pausedRun = (actions: WorkflowRunDtoV1['actions']) => run(
      view({ phase: 'paused', pauseReason: 'budget', budget: { limitTokens: 1_500_000, usedTokens: 1_520_000, unknownSteps: ['review-c'] },
        steps: [RUNNING_STEPS[0], RUNNING_STEPS[1], paused('review-b', 'rb', 2, 1), paused('review-c', 'rc', 2, 2), paused('revise', 'author', 3, 3)] }),
      ['review-b', 'review-c', 'revise'].map((id) => ({ id, blockedBy: { kind: 'run_paused' as const, text, refs: [], root: `${id} ${text}` } })),
      { status: 'paused', actions },
    );
    const { card, rerenderCard } = renderCard(pausedRun(['stop']));
    expect(within(card).queryByRole('button', { name: '+50% and continue' })).toBeNull();
    rerenderCard(pausedRun(['resume', 'stop']));
    expect(within(card).getByTestId('graph-chip-run').textContent).toBe('Paused');
    const [row] = within(card).getAllByTestId('graph-need');
    expect(within(card).getAllByTestId('graph-need')).toHaveLength(1);
    expect(row.textContent).toContain('Token budget · 3 steps held');
    expect(row.querySelector('.line')?.textContent).toBe(`review-b ${text}`);
    expect(within(card).getByTestId('graph-budget').textContent).toBe('1.52M of 1.5M tokens used · Usage unknown for Reviewer C');
    fireEvent.click(within(row).getByRole('button', { name: '+50% and continue' }));
    await waitFor(() => expect(urls()).toEqual([`${base}/budget/continue`]));
  });

  it('a pause is the run\'s: one that holds only the finish still says why and offers +50%', () => {
    const done = RUNNING_STEPS.map((entry) => ({ ...entry, status: 'completed' as const, needsYouRank: undefined }));
    const { card } = renderCard(run(view({ phase: 'paused', pauseReason: 'budget', budget: { limitTokens: 1_500_000, usedTokens: 1_900_000 }, steps: done }),
      [], { status: 'paused', actions: ['resume', 'stop'] }));
    const why = 'The token budget is used up (1.9M of 1.5M)';
    expect(within(card).getByTestId('graph-live').textContent).toBe(why);
    const [row] = within(card).getAllByTestId('graph-need');
    expect(row.querySelector('.who')?.textContent).toBe('Token budget · the finish held');
    expect(row.querySelector('.line')?.textContent).toBe(why);
    expect(within(row).getByRole('button', { name: '+50% and continue' })).toBeTruthy();
  });

  it('read-only: no Stop all, Skip or +50%, and the approvals stay answerable', async () => {
    const { card } = renderCard(run(view(), RUNNING_NODES, { approvals: [APPROVAL] }), { readOnly: true, onOpenTimeline: vi.fn() });
    expect(within(card).queryByRole('button', { name: 'Stop all' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Skip this step' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Timeline' })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(domainApi.answer).toHaveBeenCalledWith('local', 'wfr_1', 'ap-1', 'allow'));
  });

  it('a failed run offers Retry under its title, waiting while its turns settle, and no Stop all', async () => {
    const failed = view({ phase: 'failed', steps: RUNNING_STEPS.map((entry) => (entry.id === 'review-b' ? { ...entry, status: 'failed' as const, needsYouRank: 1, errorKind: 'rate_limit' as const } : { ...entry, needsYouRank: undefined })) });
    const nodes: Node[] = [{ id: 'review-b', errorKind: 'rate_limit', error: '429 Too Many Requests' }];
    const ended = { status: 'failed' as const, statusDetail: 'Reviewer B failed', actions: [] };
    const { card, rerenderCard } = renderCard(run({ ...failed, settling: true }, nodes, ended));
    expect(within(card).getByTestId('graph-chip-run').textContent).toBe('Failed');
    expect(within(card).queryByRole('button', { name: 'Stop all' })).toBeNull();
    expect(within(card).getByTestId('graph-need').querySelector('.line')?.textContent).toBe('Rate limited: 429 Too Many Requests');
    expect((within(card).getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true);
    rerenderCard(run(failed, nodes, ended));
    fireEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(urls()).toEqual([`${base}/retry`]));
  });

  it('a completed run offers Save as preset, which asks the agent in the chat that proposed it to draft the preset', () => {
    const done = view({ phase: 'completed', steps: RUNNING_STEPS.map((entry) => ({ ...entry, status: 'completed' as const, needsYouRank: undefined })) });
    const { card, unmount } = renderCard(run(done, [], { status: 'completed', actions: [] }));
    fireEvent.click(within(card).getByRole('button', { name: 'Save as preset' }));
    expect(chat.actions!.sendMessage).toHaveBeenCalledWith('caller', expect.stringMatching(/^Save the workflow "Review the payments retry design" as a preset .*presetDraft, from run wfr_1\.$/));
    unmount();
    expect(within(renderCard(run(view(), RUNNING_NODES)).card).queryByRole('button', { name: 'Save as preset' })).toBeNull();
  });
});
