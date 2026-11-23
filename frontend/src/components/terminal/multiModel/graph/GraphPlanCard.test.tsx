import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MultiModelGraphLaneView, MultiModelGraphStepView, MultiModelGraphView, WorkflowRunDtoV1 } from 'michi-shared';
import { WorkflowDomainProvider, type WorkflowDomainApi } from '../../../../state/workflowDomain';
import { backendApiBase } from '../../../../config/backendConnections';
import { GraphPlanCard } from './GraphPlanCard';

const identity = { backendConnectionId: 'local', id: 'wfr_1' };
const base = `${backendApiBase('local')}/multi-model-runs/wfr_1`;

function lane(key: string, label: string, runtimeId: string, runtimeLabel: string, modelLabel: string, patch: Partial<MultiModelGraphLaneView> = {}): MultiModelGraphLaneView {
  return {
    key, label, runtimeId, providerId: null, modelId: modelLabel.toLowerCase(), effort: null, runtimeLabel, modelLabel,
    context: 'fresh', access: 'read-only', childNodeId: null, ...patch,
  };
}

function step(id: string, laneKey: string, wave: number, patch: Partial<MultiModelGraphStepView> = {}): MultiModelGraphStepView {
  return { id, lane: laneKey, status: 'pending', wave, access: 'read-only', context: 'fresh', inputs: [], minInputs: 0, promptPreview: `Prompt for ${id}`, segments: [], ...patch };
}

const LANES = [
  lane('author', 'Author', 'claude', 'Claude Code', 'Opus 5.5', { effort: 'high', context: 'fork', access: 'write' }),
  lane('ra', 'Reviewer A', 'codex', 'Codex', 'GPT-6.1'),
  lane('rb', 'Reviewer B', 'kiro', 'Kiro', 'Sonnet 5'),
];

// The waves are the backend's: it puts review-b a wave after review-a, though both read only draft.
const STEPS = [
  step('draft', 'author', 1, { access: 'write', context: 'fork' }),
  step('review-a', 'ra', 2, { inputs: ['draft'], minInputs: 1 }),
  step('review-b', 'rb', 3, { inputs: ['draft'], minInputs: 1 }),
  step('revise', 'author', 4, { access: 'write', context: 'fork', inputs: ['review-a', 'review-b'], minInputs: 1, quorumWaitMin: 10 }),
];

function view(patch: Partial<MultiModelGraphView> = {}): MultiModelGraphView {
  return {
    version: 2, phase: 'proposed', title: 'Review the payments retry design', taskPreview: 'Draft, review, revise', planRevision: 1,
    callerNodeId: 'caller', callerMessageId: 'msg-1', autonomyChoices: ['ask', 'approve'], budget: { limitTokens: null, usedTokens: 0 },
    lanes: LANES, steps: STEPS, finish: { kind: 'deliver', step: 'revise', status: 'pending' }, ...patch,
  };
}

function run(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null,
    name: 'Review the payments retry design', status: 'paused', nodes: [], log: [], actions: [], startedAt: 1, updatedAt: 2, revision: 3, ...patch,
  };
}

const api = (): WorkflowDomainApi => ({ get: vi.fn(), act: vi.fn(), answer: vi.fn(), subscribe: vi.fn(() => () => {}) });

function card(value: MultiModelGraphView, props: Partial<React.ComponentProps<typeof GraphPlanCard>> = {}) {
  return <WorkflowDomainProvider api={api()}><GraphPlanCard run={run({ multiModelGraph: value })} identity={identity} {...props} /></WorkflowDomainProvider>;
}

let fetchMock: ReturnType<typeof vi.fn>;
const posts = () => fetchMock.mock.calls.map(([url, init]) => [url as string, JSON.parse((init as RequestInit).body as string)]);

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ run: run({ status: 'running' }) })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('GraphPlanCard', () => {
  it('says what runs, lists each lane, and groups the steps by the backend\'s waves with what each reads', () => {
    render(card(view()));
    const plan = screen.getByTestId('graph-plan-card');
    expect(screen.getByTestId('graph-summary').textContent).toBe(
      "First draft on Opus 5.5, then Reviewer A on GPT-6.1 (read-only), then Reviewer B on Sonnet 5 (read-only), then revise on Opus 5.5. Delivers revise's answer to this chat.",
    );
    const lanes = within(plan).getAllByTestId('graph-lane');
    expect(lanes.map((row) => row.querySelector('.who')?.textContent)).toEqual(['Author · Claude Code · Opus 5.5 · high', 'Reviewer A · Codex · GPT-6.1', 'Reviewer B · Kiro · Sonnet 5']);
    expect(within(lanes[0]).getByRole('button', { name: 'Fork' }).title).toBe("Fork: inherits this conversation's history");
    expect(lanes.map((row) => row.querySelector('.gbadge')?.textContent)).toEqual(['Writes', 'Read-only', 'Read-only']);

    const waves = within(plan).getAllByTestId('graph-wave');
    expect(waves.map((wave) => within(wave).getAllByTestId('graph-plan-step').map((row) => row.dataset.step))).toEqual([['draft'], ['review-a'], ['review-b'], ['revise']]);
    expect(within(waves[0]).getByText('Starts from its prompt')).toBeTruthy();
    expect(within(waves[2]).getByText('Reads draft')).toBeTruthy();
    expect(within(waves[3]).getByText('Reads Reviewer A and Reviewer B; with 1 of 2 in, it waits up to 10 min for the rest')).toBeTruthy();
    const prompt = within(waves[0]).getByRole('button', { name: 'Prompt for draft' });
    expect(prompt.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(prompt);
    expect(prompt.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('graph-finish').querySelector('.sd')?.textContent).toBe("Sends revise's answer to this chat");

    // Each chip sits in the column of its wave: the lane's cell, then one cell per wave.
    const grid = screen.getByTestId('graph-lanes');
    const cells = [...grid.children];
    const column = (chip: HTMLElement) => cells.indexOf(chip.parentElement!) % 5;
    expect(Object.fromEntries(within(grid).getAllByTestId('graph-chip').map((chip) => [chip.dataset.step, column(chip)]))).toEqual({
      draft: 1, 'review-a': 2, 'review-b': 3, revise: 4,
    });
  });

  it('offers only the view\'s permission choices and starts at the shown revision with the choice and budget', async () => {
    render(card(view({ autonomyChoices: ['ask', 'approve'], budget: { limitTokens: 1_500_000, usedTokens: 0 } })));
    const group = screen.getByRole('radiogroup', { name: 'Permissions' });
    expect(within(group).getAllByRole('radio').map((radio) => radio.closest('label')?.textContent)).toEqual(['Ask', 'Ask · Approve for me']);
    expect((within(group).getByRole('radio', { name: 'Ask' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(group).getByRole('radio', { name: 'Ask · Approve for me' }));

    const budget = screen.getByRole('textbox', { name: 'Token budget' }) as HTMLInputElement;
    expect(budget.value).toBe('1.5M');
    fireEvent.change(budget, { target: { value: 'lots' } });
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(budget, { target: { value: '800k' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(posts()).toEqual([[`${base}/start`, { expectedRevision: 1, autonomy: 'approve', budgetTokens: 800_000 }]]));

    fireEvent.change(budget, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(posts()[1]).toEqual([`${base}/start`, { expectedRevision: 1, autonomy: 'approve' }]));
  });

  it('asks for the run again when the plan was revised since, and the revision starts at its own number', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'The plan changed. Check it and press Start again.', code: 'revision_mismatch' }), { status: 409 }));
    const onRefresh = vi.fn();
    const { rerender } = render(card(view(), { onRefresh }));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce());

    const revised = view({ planRevision: 2, lanes: [...LANES, lane('rc', 'Reviewer C', 'pi', 'Pi', 'Gemini 3.1')], steps: [...STEPS, step('review-c', 'rc', 2, { inputs: ['draft'], minInputs: 1 })] });
    rerender(card(revised, { onRefresh }));
    expect(screen.getByTestId('graph-plan-card').querySelector('.gmeta')?.textContent).toBe('4 lanes · 5 steps · version 2');
    expect(screen.getAllByTestId('graph-lane').map((row) => row.dataset.key)).toEqual(['author', 'ra', 'rb', 'rc']);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(posts()[1]).toEqual([`${base}/start`, { expectedRevision: 2, autonomy: 'ask' }]));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('cancels the plan; read-only shows the plan without controls', async () => {
    const { unmount } = render(card(view()));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${base}/cancel`]));
    unmount();
    render(card(view(), { readOnly: true }));
    const plan = screen.getByTestId('graph-plan-card');
    expect(within(plan).getAllByTestId('graph-plan-step')).toHaveLength(4);
    expect(within(plan).queryByRole('button', { name: 'Start' })).toBeNull();
    expect(within(plan).queryByRole('radiogroup')).toBeNull();
    expect(plan.textContent).not.toContain('Describe changes in the composer below');
  });

  it('a plan cancelled before Start is one line', () => {
    render(card(view({ phase: 'cancelled' })));
    expect(screen.getByTestId('graph-plan-card').textContent).toBe('Workflow planReview the payments retry designPlan cancelled');
  });
});
