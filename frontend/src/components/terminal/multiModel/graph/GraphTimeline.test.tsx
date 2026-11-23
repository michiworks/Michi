import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MultiModelGraphLaneView, MultiModelGraphStepView, MultiModelGraphView, WorkflowRunDtoV1 } from 'michi-shared';
import { GraphTimeline, GraphTimelineDrawer } from './GraphTimeline';

const T0 = Date.parse('2026-11-15T14:00:00');
const s = (seconds: number) => T0 + seconds * 1_000;

const lane = (key: string, label: string, runtimeId: string, runtimeLabel: string): MultiModelGraphLaneView => ({
  key, label, runtimeId, providerId: null, modelId: null, effort: null, runtimeLabel, modelLabel: 'Default model', context: 'fresh', access: 'read-only', childNodeId: null,
});

const step = (id: string, laneKey: string, wave: number, patch: Partial<MultiModelGraphStepView> = {}): MultiModelGraphStepView => ({
  id, lane: laneKey, status: 'completed', wave, access: 'read-only', context: 'fresh', inputs: [], minInputs: 0, promptPreview: '', segments: [], ...patch,
});

/** Author drafts, then revises once the reviews are in; Reviewer C waits on an approval since 185s. */
const VIEW: MultiModelGraphView = {
  version: 2, phase: 'running', title: 'Review the payments retry design', taskPreview: '', planRevision: 1, callerNodeId: 'caller', callerMessageId: 'm1',
  autonomyChoices: ['ask'], autonomy: 'ask', budget: { limitTokens: null, usedTokens: 0 }, startedAt: T0,
  lanes: [lane('author', 'Author', 'claude', 'Claude Code'), lane('ra', 'Reviewer A', 'codex', 'Codex'), lane('rc', 'Reviewer C', 'kiro', 'Kiro')],
  steps: [
    step('draft', 'author', 1, { segments: [{ k: 'queued', from: s(0), to: s(5) }, { k: 'active', from: s(5), to: s(125) }] }),
    step('review-a', 'ra', 2, { segments: [{ k: 'active', from: s(125), to: s(245) }] }),
    step('review-c', 'rc', 2, { status: 'waiting', segments: [{ k: 'active', from: s(125), to: s(185) }, { k: 'approval', from: s(185) }] }),
    step('revise', 'author', 3, { status: 'running', segments: [{ k: 'admission', from: s(250), to: s(260) }, { k: 'active', from: s(260) }] }),
  ],
  finish: { kind: 'deliver', step: 'revise', status: 'pending' },
};

const lanes = () => screen.getAllByTestId('graph-timeline-lane');
const stepOf = (stepId: string) => document.querySelector<HTMLElement>(`[data-testid="graph-timeline-step"][data-step="${stepId}"]`)!;
const box = (element: HTMLElement) => [element.style.left, element.style.width];

beforeEach(() => {
  vi.useFakeTimers({ now: s(400), toFake: ['Date', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
  window.innerWidth = 1024;
});

describe('GraphTimeline', () => {
  it('draws a swimlane per lane, each step on one axis to now: active solid, waiting hatched, the lane\'s steps joined in order', () => {
    render(<GraphTimeline view={VIEW} />);
    expect(lanes().map((row) => [row.getAttribute('data-lane'), row.getAttribute('aria-label')])).toEqual([['author', 'Author'], ['ra', 'Reviewer A'], ['rc', 'Reviewer C']]);
    // 400s from the run's start to now: draft takes its first 125s.
    expect(box(stepOf('draft'))).toEqual(['0%', '31.25%']);
    expect(within(stepOf('draft')).getAllByTestId('graph-timeline-segment').map((segment) => [segment.getAttribute('data-kind'), ...box(segment)]))
      .toEqual([['queued', '0%', '4%'], ['active', '4%', '96%']]);
    // An open stretch lasts to now.
    expect(box(stepOf('review-c'))).toEqual(['31.25%', '68.75%']);
    expect(within(stepOf('review-c')).getAllByTestId('graph-timeline-segment').map((segment) => segment.getAttribute('data-kind'))).toEqual(['active', 'approval']);
    expect(stepOf('review-c').getAttribute('aria-label')).toBe('Reviewer C: running 1m, waiting for your approval 3m 35s');
    // One dashed line: from draft's end to revise's start, in Author's lane.
    const links = screen.getAllByTestId('graph-timeline-link');
    expect(links.map((link) => [link.closest('[data-lane]')?.getAttribute('data-lane'), ...box(link)])).toEqual([['author', '31.25%', '31.25%']]);
    expect(screen.getByTestId('graph-timeline').hasAttribute('data-phone')).toBe(false);
  });

  it('ends an ended run\'s axis at its last stretch, and says when nothing has run', () => {
    const ended: MultiModelGraphView = {
      ...VIEW, phase: 'completed',
      steps: VIEW.steps.map((entry) => ({ ...entry, status: 'completed', segments: entry.segments.map((segment) => ({ ...segment, to: segment.to ?? s(300) })) })),
    };
    const { unmount } = render(<GraphTimeline view={ended} />);
    // 300s: revise ran from 250s to 300s.
    expect(box(stepOf('revise')).map((value) => Number(value.replace('%', '')))).toEqual([expect.closeTo(83.33, 2), expect.closeTo(16.67, 2)]);
    expect(screen.getByTestId('graph-timeline').querySelector('.gtl-ticks')?.textContent).toBe('0s2m 30s5m');
    unmount();
    render(<GraphTimeline view={{ ...VIEW, steps: VIEW.steps.map((entry) => ({ ...entry, status: 'pending', segments: [] })) }} />);
    expect(screen.getByTestId('graph-timeline').textContent).toBe('No step has started yet.');
  });

  it('on a phone: the lanes stack, their tracks scrolling sideways', () => {
    window.innerWidth = 600;
    render(<GraphTimeline view={VIEW} />);
    expect(screen.getByTestId('graph-timeline').hasAttribute('data-phone')).toBe(true);
  });
});

describe('GraphTimelineDrawer', () => {
  const run = (graph: WorkflowRunDtoV1['multiModelGraph']): WorkflowRunDtoV1 => ({
    version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null, name: 'Review',
    status: 'running', nodes: [], log: [], actions: [], startedAt: T0, updatedAt: s(400), revision: 3, multiModelGraph: graph,
  });

  it('shows the run\'s timeline in a drawer of its own, and nothing without a plan view', () => {
    const onClose = vi.fn();
    const { unmount } = render(<GraphTimelineDrawer run={run(VIEW)} open onClose={onClose} />);
    const drawer = screen.getByRole('dialog', { name: 'Timeline' });
    expect(within(drawer).getByRole('heading').textContent).toBe('Review the payments retry design');
    expect(within(drawer).getAllByTestId('graph-timeline-lane')).toHaveLength(3);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    render(<GraphTimelineDrawer run={run({ version: 3, phase: 'running', title: 'Next', unsupported: true })} open onClose={onClose} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
