import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MultiModelGraphLaneView, MultiModelGraphStepView, MultiModelGraphView, WorkflowNodeDto, WorkflowRunDtoV1 } from 'michi-shared';
import { StepDrawer } from './StepDrawer';

const chat = vi.hoisted(() => ({ actions: null as null | { openPanesSideBySide: ReturnType<typeof vi.fn> } }));
vi.mock('../../../../state/chatStore', () => ({ useOptionalChatActions: () => chat.actions }));

const identity = { backendConnectionId: 'local', id: 'wfr_1' };

const lane = (key: string, label: string, patch: Partial<MultiModelGraphLaneView> = {}): MultiModelGraphLaneView => ({
  key, label, runtimeId: 'codex', providerId: null, modelId: 'gpt', effort: null, runtimeLabel: 'Codex', modelLabel: 'GPT-6.1',
  context: 'fresh', access: 'read-only', childNodeId: null, ...patch,
});

const step = (id: string, laneKey: string, wave: number, patch: Partial<MultiModelGraphStepView> = {}): MultiModelGraphStepView => ({
  id, lane: laneKey, status: 'completed', wave, access: 'read-only', context: 'fresh', inputs: [], minInputs: 0, promptPreview: '', segments: [], ...patch,
});

const VIEW: MultiModelGraphView = {
  version: 2, phase: 'running', title: 'Review the payments retry design', taskPreview: '', planRevision: 1, callerNodeId: 'caller', callerMessageId: 'm1',
  autonomyChoices: ['ask'], autonomy: 'ask', budget: { limitTokens: null, usedTokens: 0 },
  lanes: [
    lane('author', 'Author', { runtimeId: 'claude', runtimeLabel: 'Claude Code', modelLabel: 'Opus 5.5', effort: 'high', access: 'write', childNodeId: 'child-author' }),
    lane('ra', 'Reviewer A'), lane('rb', 'Reviewer B'), lane('rc', 'Reviewer C', { runtimeId: 'kiro', runtimeLabel: 'Kiro' }),
  ],
  steps: [
    step('draft', 'author', 1, { access: 'write' }),
    step('review-a', 'ra', 2, { inputs: ['draft'], minInputs: 1 }),
    step('review-b', 'rb', 2, { inputs: ['draft'], minInputs: 1 }),
    step('review-c', 'rc', 2, { status: 'skipped', inputs: ['draft'], minInputs: 1, skippedByUser: true }),
    step('revise', 'author', 3, { access: 'write', inputs: ['review-a', 'review-b', 'review-c'], minInputs: 2, quorumWaitMin: 10, startedAt: 0, endedAt: 192_000, attempt: 2 }),
  ],
  finish: { kind: 'deliver', step: 'revise', status: 'pending' },
};

const NOW = Date.parse('2026-11-15T14:40:00');

const NODES: WorkflowNodeDto[] = [{ id: 'revise', kind: 'agent', title: 'revise', status: 'completed', activeMs: 192_000, waitingMs: 0, attemptsCount: 2, usage: { totalTokens: 38_000 } }];

function run(nodes = NODES, graph = VIEW): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null, name: 'Review',
    status: 'running', nodes, log: [], actions: ['stop'], startedAt: 0, updatedAt: 1, revision: 4, multiModelGraph: graph,
  };
}

type Page = Record<string, unknown>;
let pages: Record<string, Page | number>;
let fetchMock: ReturnType<typeof vi.fn>;
const asked = () => fetchMock.mock.calls.map(([url]) => {
  const query = new URL(url as string, 'http://x').searchParams;
  return [query.get('part'), query.get('cursor')];
});

function renderDrawer(onClose = vi.fn(), value = run()) {
  render(<StepDrawer run={value} identity={identity} stepId="revise" open onClose={onClose} />);
  return { onClose, drawer: screen.getByRole('dialog', { name: 'revise' }) };
}

beforeEach(() => {
  chat.actions = { openPanesSideBySide: vi.fn() };
  pages = {};
  fetchMock = vi.fn(async (url: string) => {
    const query = new URL(url, 'http://x').searchParams;
    const page = pages[`${query.get('part')}:${query.get('cursor') ?? ''}`];
    return typeof page === 'number' ? new Response('Cannot GET', { status: page }) : new Response(JSON.stringify(page));
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.innerWidth = 1024;
});

describe('StepDrawer', () => {
  it('opens on what the step saw: each input as it arrived, with what it read, and one that has not arrived', async () => {
    pages = {
      'inputs:': {
        part: 'inputs', total: 2, nextCursor: null,
        entries: [
          { stepId: 'review-a', chars: 6_210, truncated: true, status: 'used', excerpt: 'The retry design looks sound.' },
          { stepId: 'review-c', chars: 0, truncated: false, status: 'missing', reason: 'skipped by you at 14:32' },
        ],
      },
    };
    const { drawer } = renderDrawer();
    expect(within(drawer).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['What it saw', 'Prompt', 'Output', 'Tools', 'Usage & attempts']);
    expect(within(drawer).getByTestId('graph-step-head').textContent).toBe('CAuthor · Claude Code · Opus 5.5 · highWritesDone · 3m 12s');
    const rows = within(await within(drawer).findByTestId('graph-step-inputs')).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Reviewer AUsed6,210 characters, cut to fitWhat it readThe retry design looks sound.',
      'Reviewer CMissingskipped by you at 14:32',
      'Reviewer BNot received yet',
    ]);
    expect(drawer.textContent).toContain('Goes ahead with 2 of 3.');
    expect(asked()).toEqual([['inputs', null]]);
  });

  it('cuts a long excerpt at its box with a fade, and Show more shows the rest in place', async () => {
    pages = { 'inputs:': { part: 'inputs', total: 1, nextCursor: null, entries: [{ stepId: 'review-a', chars: 6_210, truncated: false, status: 'used', excerpt: 'A line.\n'.repeat(40) }] } };
    // jsdom lays nothing out: make the excerpt taller than its cut.
    const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(600);
    const cut = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(198);
    onTestFinished(() => { tall.mockRestore(); cut.mockRestore(); });
    const { drawer } = renderDrawer();
    const toggle = await within(drawer).findByRole('button', { name: 'Show more' });
    const text = within(drawer).getByText(/^A line\./);
    expect([text.hasAttribute('data-long'), text.hasAttribute('data-open'), toggle.getAttribute('aria-expanded')]).toEqual([true, false, 'false']);
    fireEvent.click(toggle);
    expect([text.hasAttribute('data-open'), toggle.getAttribute('aria-expanded'), toggle.textContent]).toEqual([true, 'true', 'Show less']);
  });

  it('reads the prompt, then the output page by page, and opens the branch from the output', async () => {
    pages = {
      'prompt:': { part: 'prompt', text: 'Revise the draft with the reviews below.', totalBytes: 40, nextCursor: null, source: 'plan' },
      'output:': { part: 'output', text: 'The retry keeps the idempotency key, ', totalBytes: 59, nextCursor: '37', partial: true },
      'output:37': { part: 'output', text: 'and backs off for 30s.', totalBytes: 59, nextCursor: null, partial: true },
    };
    const { drawer, onClose } = renderDrawer();
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Prompt' }));
    expect(await within(drawer).findByText('Revise the draft with the reviews below.')).toBeTruthy();
    expect(drawer.textContent).toContain('As planned: the step has not been sent yet.');

    fireEvent.click(within(drawer).getByRole('tab', { name: 'Output' }));
    await waitFor(() => expect(within(drawer).getByTestId('graph-step-text').textContent).toBe('The retry keeps the idempotency key,'));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(within(drawer).getByTestId('graph-step-text').textContent).toBe('The retry keeps the idempotency key, and backs off for 30s.'));
    expect(within(drawer).queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(within(drawer).getByTestId('graph-step-partial').textContent).toBe('Partial: the step is still writing.');
    expect(asked()).toEqual([['inputs', null], ['prompt', null], ['output', null], ['output', '37']]);

    fireEvent.click(within(drawer).getByRole('button', { name: 'Open branch' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(chat.actions!.openPanesSideBySide).toHaveBeenCalledWith('caller', ['child-author'], { focusNodeId: 'child-author' });
  });

  it('lists the tools, and the usage with each attempt', async () => {
    pages = {
      'log:': {
        part: 'log', total: 2, nextCursor: null,
        entries: [{ id: 't1', title: 'rg -n retry src', status: 'completed', startedAt: 0, durationMs: 1_200 }, { id: 't2', title: 'Edit retry.ts', status: 'failed' }],
      },
      'attempts:': {
        part: 'attempts', total: 2, nextCursor: null,
        entries: [
          { attempt: 1, turnId: 'mm-a1', outcome: 'failed', errorKind: 'rate_limit', error: '429 Too Many Requests', startedAt: 0, endedAt: 12_000 },
          { attempt: 2, turnId: 'mm-a2', outcome: 'completed', startedAt: 20_000, endedAt: 212_000, tokens: { total: 38_000, input: 30_000, output: 8_000 } },
        ],
      },
    };
    const { drawer } = renderDrawer();
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Tools' }));
    const tools = await within(drawer).findByTestId('graph-step-tools');
    expect(within(tools).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['rg -n retry srcDone1.2s', 'Edit retry.tsFailed']);
    expect(within(tools).getByText('rg -n retry src').className).toContain('agent-verbatim');

    fireEvent.click(within(drawer).getByRole('tab', { name: 'Usage & attempts' }));
    expect(within(drawer).getByTestId('graph-step-usage').textContent).toBe('Tokens38kActive3m 12s');
    const attempts = await within(drawer).findByTestId('graph-step-attempts');
    expect(within(attempts).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Attempt 1Rate limited12s429 Too Many Requests',
      'Attempt 2Done3m 12s38k tokens (30k in, 8k out)',
    ]);
  });

  it('names the tool call that waits for your approval, and its attempt waits on you as the step does', async () => {
    pages = {
      'log:': {
        part: 'log', total: 2, nextCursor: null,
        entries: [
          { id: 't1', title: 'Read docs/design/payments-retry.md', status: 'completed', durationMs: 1_300 },
          { id: 't2', title: 'gh pr view 123 --comments', status: 'pending', durationMs: 216_000, awaitingApproval: true },
        ],
      },
      'attempts:': { part: 'attempts', total: 1, nextCursor: null, entries: [{ attempt: 1, turnId: 'mm-a1', outcome: null, startedAt: 0 }] },
    };
    const waiting = VIEW.steps.map((entry) => (entry.id === 'revise' ? { ...entry, status: 'waiting' as const, endedAt: undefined } : entry));
    const { drawer } = renderDrawer(vi.fn(), run([{ ...NODES[0], status: 'running' }], { ...VIEW, steps: waiting }));
    expect(within(drawer).getByTestId('graph-step-head').textContent).toContain('Needs you');
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Tools' }));
    const tools = await within(drawer).findByTestId('graph-step-tools');
    expect(within(tools).getAllByRole('listitem').map((row) => row.textContent))
      .toEqual(['Read docs/design/payments-retry.mdDone1.3s', 'gh pr view 123 --commentsWaiting for your approval3m 36s']);
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Usage & attempts' }));
    const attempts = await within(drawer).findByTestId('graph-step-attempts');
    expect(within(attempts).getByRole('listitem').textContent).toBe('Attempt 1Needs you');
  });

  it('counts an open stretch on from when it began, ticking, beside the closed time', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
    pages = { 'attempts:': { part: 'attempts', total: 0, nextCursor: null, entries: [] } };
    const waiting = { ...NODES[0], status: 'running' as const, activeMs: 60_000, waitingMs: 0, waitingSince: NOW - 20_000 };
    const { drawer } = renderDrawer(vi.fn(), run([waiting], { ...VIEW, steps: VIEW.steps.map((entry) => (entry.id === 'revise' ? { ...entry, status: 'waiting' as const } : entry)) }));
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Usage & attempts' }));
    const usage = within(drawer).getByTestId('graph-step-usage');
    expect(usage.textContent).toBe('Tokens38kActive1mWaited on you20s');
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(usage.textContent).toBe('Tokens38kActive1mWaited on you25s');
  });

  it('says so when the run\'s backend has no step route', async () => {
    pages = { 'prompt:': 404 };
    const { drawer } = renderDrawer();
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Prompt' }));
    expect((await within(drawer).findByTestId('graph-step-unsupported')).textContent).toBe('The backend this run is on is too old to show step details.');
  });

  it('is one Tab stop: the arrows, Home and End select the tab they reach and take the focus there', () => {
    const { drawer } = renderDrawer();
    const tabs = within(drawer).getAllByRole('tab');
    const shown = () => tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    fireEvent.keyDown(tabs[0], { key: 'ArrowLeft' });
    expect([shown(), document.activeElement]).toEqual([4, tabs[4]]);
    fireEvent.keyDown(tabs[4], { key: 'ArrowRight' });
    expect([shown(), document.activeElement]).toEqual([0, tabs[0]]);
    fireEvent.keyDown(tabs[0], { key: 'End' });
    expect([shown(), document.activeElement]).toEqual([4, tabs[4]]);
    fireEvent.keyDown(tabs[4], { key: 'Home' });
    expect([shown(), document.activeElement]).toEqual([0, tabs[0]]);
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect([shown(), document.activeElement]).toEqual([1, tabs[1]]);
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
    expect(within(drawer).getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tabs[1].id);
  });

  it('on a phone: short tab names, the step\'s line stacked, Back to close', () => {
    window.innerWidth = 600;
    const { drawer } = renderDrawer();
    expect(within(drawer).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Saw', 'Prompt', 'Output', 'Tools', 'Usage']);
    expect(within(drawer).getByTestId('graph-step-head').hasAttribute('data-stacked')).toBe(true);
    expect(within(drawer).getByRole('button', { name: 'Back' })).toBeTruthy();
  });
});
