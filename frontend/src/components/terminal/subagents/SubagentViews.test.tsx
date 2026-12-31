import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react';
import { SUBAGENT_UNTRACKED_ERROR, type BackgroundSubagentsUpdateV1 } from 'michi-shared';
import { ChatNodeStoreContext } from '../../../state/chatStore';
import type { ChatMessage, ChatNodeState, SubagentActivity, SubagentInfo, ToolCallState } from '../../../state/chatTypes';
import { WorkflowDomainProvider, useOptionalWorkflowDomain, type WorkflowDomainApi } from '../../../state/workflowDomain';
import { ToolCallGroup } from '../ToolCallGroup';
import {
  BackgroundWorkNodeContext,
  OPEN_BACKGROUND_WORK_EVENT,
  type OpenBackgroundWorkDetail,
} from '../backgroundWork/backgroundWorkEvents';
import { SubagentDetail } from './SubagentDetail';
import { AtWorkCard } from './AtWorkCard';
import { MessageSubagentsMeta, SubagentSummaryLine } from './SubagentRoster';
import { SUBAGENT_TONE_LABEL, delegationStatus, firstPlainLine, subagentDisplayName, subagentRowTitle, subagentSummary, inlineSubagentRoster, withConversationTone, withDelegationStatus } from './subagentPresentation';

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

/** The line's hint, which it carries as its description rather than in its name. */
function hintOf(line: HTMLElement): string | null | undefined {
  const hint = document.getElementById(line.getAttribute('aria-describedby') ?? '');
  return hint?.hidden ? hint.textContent : null;
}

/** Renders inside a conversation and records drawer open requests. */
function inConversation(ui: React.ReactElement) {
  const requests: OpenBackgroundWorkDetail[] = [];
  const listener = (event: Event) => requests.push((event as CustomEvent<OpenBackgroundWorkDetail>).detail);
  window.addEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
  cleanups.push(() => window.removeEventListener(OPEN_BACKGROUND_WORK_EVENT, listener));
  const result = render(<BackgroundWorkNodeContext.Provider value="node-1">{ui}</BackgroundWorkNodeContext.Provider>);
  return { ...result, requests };
}

function subagent(patch: Partial<SubagentInfo> & { sessionId: string }): SubagentInfo {
  return {
    sessionName: '',
    agentName: '',
    initialQuery: '',
    status: 'working',
    group: '',
    dependsOn: [],
    ...patch,
  };
}

const agentTool = (id: string, status = 'in_progress'): ToolCallState => ({
  id,
  title: 'Agent',
  status,
  kind: 'tool',
  detail: JSON.stringify({ subagent_type: 'Explore', description: 'Map the auth flow' }),
});

const finished = subagent({
  sessionId: 'toolu_1',
  parentToolCallId: 'toolu_1',
  agentName: 'Explore',
  description: 'Map the auth flow',
  prompt: 'Find every place the session cookie is read.',
  status: 'terminated',
  outcome: 'completed',
  result: '**Three readers** in `src/auth.ts`.',
  model: 'haiku',
  usage: { totalTokens: 12_400, durationMs: 4_200 },
  source: 'claude',
  activity: [
    { id: 'c1', kind: 'tool', title: 'Read src/auth.ts', status: 'completed', toolKind: 'Read', detail: 'src/auth.ts', output: 'export function readCookie() {}', startedAt: 1_000, endedAt: 1_400 },
    { id: 'm1', kind: 'message', title: 'Checking the middleware next' },
  ],
});

const FADE = 'linear-gradient(to bottom, #000 calc(100% - 18px), transparent)';

/** jsdom lays nothing out: gives every box a scroll height and a height, as a clamp measures itself. */
function withHeights(content: number, box: number, run: () => void) {
  const heights = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(content);
  const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(box);
  try {
    run();
  } finally {
    heights.mockRestore();
    client.mockRestore();
  }
}

/** `count` finished Read steps, oldest first: file-1.ts … file-N.ts, each with its output. */
function steps(count: number, patch?: (index: number) => Partial<SubagentActivity>): SubagentActivity[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `s${index + 1}`, kind: 'tool' as const, title: `Read file-${index + 1}.ts`, status: 'completed', toolKind: 'Read',
    detail: `file-${index + 1}.ts`, output: `output ${index + 1}`, startedAt: 1_000, endedAt: 1_200, ...patch?.(index),
  }));
}

/** The step arguments in the page, in order: which steps show, and each once. */
const shownSteps = (view: { queryAllByText: (text: RegExp) => HTMLElement[] }) => view.queryAllByText(/^file-\d+\.ts$/).map((arg) => arg.textContent);
const newestFirst = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, index) => `file-${from - index}.ts`);

describe('SubagentDetail', () => {
  it('shows the result and the task at once, the steps behind their row, and what ran it', () => {
    const { getByTestId, getAllByTestId, getByRole, getByText, queryByRole, queryByTestId, queryByText } = render(<SubagentDetail subagent={finished} />);
    expect(getByTestId('subagent-task').textContent).toBe('Find every place the session cookie is read.');
    expect(getByTestId('subagent-result').querySelector('strong')?.textContent).toBe('Three readers');
    // Its length is on its row and its tools are the Steps count: neither is repeated here.
    expect(getByTestId('subagent-meta').textContent).toBe('haiku · 12k tokens · claude');
    // A runtime's own subagent has nothing to stop or open.
    expect(queryByRole('button', { name: /Stop|Open as chat/ })).toBeNull();
    // It ended: no live block, and no step listed until asked for.
    expect(queryByTestId('subagent-live')).toBeNull();
    expect(queryByTestId('subagent-activity-row')).toBeNull();
    const fold = getByRole('button', { name: 'Steps 2' });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    // Newest first.
    const rows = getAllByTestId('subagent-activity-row');
    expect(rows.map((row) => row.getAttribute('data-activity-kind'))).toEqual(['message', 'tool']);

    // Tool output stays folded until the row is opened.
    expect(queryByText('export function readCookie() {}')).toBeNull();
    fireEvent.click(within(rows[1]).getByRole('button'));
    expect(getByText('export function readCookie() {}')).toBeTruthy();
    // Everything that opens is a fold row: no underlined text link is left.
    expect(queryByText(/^Show /)).toBeNull();
  });

  it('shows cleared steps behind the Steps row, beside the retained result, even with stale activity', () => {
    const view = render(<SubagentDetail subagent={{ ...finished, eventsClearedAt: 123 }} />);
    expect(view.getByText('Three readers')).toBeTruthy();
    // The row has no count: there is nothing left to count.
    fireEvent.click(view.getByRole('button', { name: 'Steps' }));
    expect(view.getByText('Steps cleared after 7 days')).toBeTruthy();
    expect(view.queryByTestId('subagent-activity-row')).toBeNull();
  });

  it('keeps the runtime’s tool count on the footer line where the Steps row has no count', () => {
    // No step was reported, only how many tools it used.
    const counted = render(<SubagentDetail subagent={{ ...finished, activity: undefined, usage: { totalTokens: 12_400, toolUses: 7 } }} />);
    expect(counted.getByTestId('subagent-meta').textContent).toBe('haiku · 12k tokens · 7 tools · claude');
    counted.unmount();
    // Steps cleared: their row has no count either.
    const cleared = render(<SubagentDetail subagent={{ ...finished, eventsClearedAt: 123 }} />);
    expect(cleared.getByTestId('subagent-meta').textContent).toBe('haiku · 12k tokens · 1 tool · claude');
  });

  it('keeps the result and elapsed time on a conversation row with cleared steps', () => {
    const view = inConversation(<SubagentSummaryLine subagent={{ ...finished, eventsClearedAt: 123,
      usage: undefined, startedAt: 10, endedAt: 240_010 }} name="Explore" status="completed" glyph={null} className="agent-line" />);
    expect(view.getByText('Steps cleared after 7 days')).toBeTruthy();
    expect(view.getByText(/Three readers/)).toBeTruthy();
    expect(view.getByText(/4m/)).toBeTruthy();
  });

  it('lists no step until Steps is opened, and counts them all on its row', () => {
    const view = render(<SubagentDetail subagent={subagent({ sessionId: 's', status: 'terminated', outcome: 'completed', activity: steps(20) })} />);
    expect(view.queryByTestId('subagent-activity-row')).toBeNull();
    expect(shownSteps(view)).toEqual([]);
    const fold = view.getByRole('button', { name: 'Steps 20' });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fold);
    expect(view.getAllByTestId('subagent-activity-row').length).toBeGreaterThan(0);
    fireEvent.click(fold);
    expect(view.queryByTestId('subagent-activity-row')).toBeNull();
  });

  it('shows the newest three steps while it runs, newest first, and the others behind one "N earlier" row', () => {
    const activity = steps(5, (index) => (index === 4 ? { status: 'in_progress', endedAt: undefined, output: undefined } : {}));
    const view = render(<SubagentDetail subagent={subagent({ sessionId: 's', activity, currentTool: 'Read file-5.ts' })} />);
    const live = view.getByTestId('subagent-live');
    expect(within(live).getAllByTestId('subagent-live-step').map((line) => line.textContent)).toEqual(['Readfile-5.tsnow', 'Readfile-4.ts0.2s', 'Readfile-3.ts0.2s']);
    // Lines to read: none opens, and none is a list row.
    expect(within(live).queryByRole('button')).toBeNull();
    expect(view.queryByTestId('subagent-activity-row')).toBeNull();
    // The step at work says "now", in no run colour.
    expect(view.getByText('now').getAttribute('style')).not.toContain('var(--term-run)');

    // No Steps row: what is left of the list is one quiet row under the live lines.
    expect(view.queryByRole('button', { name: /^Steps/ })).toBeNull();
    expect(view.queryByText('Steps')).toBeNull();
    const earlier = view.getByRole('button', { name: '2 earlier' });
    expect(earlier.closest('.t-fold-line')?.classList.contains('subagent-fold--compact')).toBe(true);
    fireEvent.click(earlier);
    expect(view.getAllByTestId('subagent-activity-row').map((row) => row.textContent)).toEqual(['Readfile-2.ts0.2s', 'Readfile-1.ts0.2s']);
    // Nothing is listed twice.
    expect(shownSteps(view)).toEqual(newestFirst(5, 1));
  });

  it('has no Steps row at all while the live block shows every step', () => {
    const view = render(<SubagentDetail subagent={subagent({ sessionId: 's', activity: steps(2) })} />);
    expect(shownSteps(view)).toEqual(newestFirst(2, 1));
    expect(view.queryByText(/^Steps/)).toBeNull();
    expect(view.queryByRole('button', { name: /Steps|earlier/ })).toBeNull();
    expect(view.getByTestId('subagent-detail').querySelector('.subagent-fold')).toBeNull();
    // An ended agent has no live block: the same two steps wait behind the row.
    view.rerender(<SubagentDetail subagent={subagent({ sessionId: 's', status: 'terminated', outcome: 'completed', activity: steps(2) })} />);
    expect(shownSteps(view)).toEqual([]);
    expect(view.getByRole('button', { name: 'Steps 2' })).toBeTruthy();
  });

  it('lists the newest twelve steps and keeps the rest behind "N earlier"', () => {
    const view = render(<SubagentDetail subagent={subagent({ sessionId: 's', status: 'terminated', outcome: 'completed', activity: steps(30) })} />);
    fireEvent.click(view.getByRole('button', { name: 'Steps 30' }));
    expect(shownSteps(view)).toEqual(newestFirst(30, 19));
    const earlier = view.getByRole('button', { name: '18 earlier' });
    expect(earlier.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(earlier);
    expect(earlier.getAttribute('aria-expanded')).toBe('true');
    expect(shownSteps(view)).toEqual(newestFirst(30, 1));
    view.unmount();

    // While it runs the live block's three count toward the twelve.
    const running = render(<SubagentDetail subagent={subagent({ sessionId: 'r', activity: steps(30) })} />);
    fireEvent.click(running.getByRole('button', { name: '27 earlier' }));
    expect(shownSteps(running)).toEqual(newestFirst(30, 19));
    expect(running.getAllByTestId('subagent-activity-row')).toHaveLength(9);
    expect(running.getByRole('button', { name: '18 earlier' })).toBeTruthy();
  });

  it('says how many earlier steps were not kept, under the oldest step', () => {
    const view = render(<SubagentDetail subagent={subagent({
      sessionId: 's', activity: [{ id: 'a', kind: 'tool', title: 'Bash', status: 'in_progress' }], activityDropped: 4, currentTool: 'Bash',
    })} />);
    // The count is every step it took, the ones not kept included.
    expect(view.queryByText('4 earlier steps not kept')).toBeNull();
    // Under the live line, what is left: the four not kept.
    fireEvent.click(view.getByRole('button', { name: '4 earlier' }));
    expect(view.getByText('4 earlier steps not kept')).toBeTruthy();
    view.unmount();

    const many = render(<SubagentDetail subagent={subagent({ sessionId: 'm', status: 'terminated', outcome: 'completed', activity: steps(14), activityDropped: 1 })} />);
    fireEvent.click(many.getByRole('button', { name: 'Steps 15' }));
    expect(many.queryByText('1 earlier step not kept')).toBeNull();
    // The nested row is the compact one too.
    const nested = many.getByRole('button', { name: '2 earlier' });
    expect(nested.closest('.t-fold-line')?.classList.contains('subagent-fold--compact')).toBe(true);
    fireEvent.click(nested);
    expect(many.getByText('1 earlier step not kept')).toBeTruthy();
  });

  it("counts a failed agent's failed steps and opens the newest one's output with the list, once", () => {
    const activity = steps(4, (index) => (index === 1 || index === 2 ? { status: 'failed', output: `boom ${index + 1}` } : {}));
    const failed = subagent({ sessionId: 'f', status: 'terminated', outcome: 'failed', error: 'boom', activity });
    const view = render(<SubagentDetail subagent={failed} />);
    const fold = view.getByRole('button', { name: 'Steps 4 · 2 failed' });
    expect(view.queryByText('boom 3')).toBeNull();
    fireEvent.click(fold);
    // The newest failure's output needs no second click; the older one stays folded.
    expect(view.getByText('boom 3')).toBeTruthy();
    expect(view.queryByText('boom 2')).toBeNull();
    // Only the first time the list opens.
    fireEvent.click(fold);
    fireEvent.click(fold);
    expect(view.getAllByTestId('subagent-activity-row')).toHaveLength(4);
    expect(view.queryByText('boom 3')).toBeNull();
    view.unmount();

    // A completed agent's failed step is one step among the others.
    const done = render(<SubagentDetail subagent={{ ...failed, sessionId: 'd', outcome: 'completed', error: undefined }} />);
    fireEvent.click(done.getByRole('button', { name: 'Steps 4' }));
    expect(done.getAllByTestId('subagent-activity-row')).toHaveLength(4);
    expect(done.queryByText('boom 3')).toBeNull();
  });

  it('keeps the whole task in the page with its label in its first line, and a chevron only when it overflows', () => {
    const prompt = 'x'.repeat(900);
    const long = subagent({ sessionId: 's', status: 'terminated', outcome: 'completed', prompt });
    withHeights(400, 33, () => {
      const view = render(<SubagentDetail subagent={long} />);
      const task = view.getByTestId('subagent-task');
      expect(task.textContent).toBe(prompt);
      const box = task.parentElement!;
      // The label is beside the prompt, in the clamp, not a row above it.
      expect(task.previousElementSibling?.textContent).toBe('Task');
      expect(view.getByTestId('subagent-detail').querySelector('.subagent-fold')).toBeNull();
      const header = view.getByRole('button', { name: 'Task' });
      expect(header.closest('.t-fold-line')).toBeNull();
      expect(header.getAttribute('aria-expanded')).toBe('false');
      expect(header.getAttribute('aria-controls')).toBe(box.id);
      expect(box.dataset.open).toBe('false');
      expect(box.style.maskImage).toBe(FADE);
      fireEvent.click(header);
      expect(header.getAttribute('aria-expanded')).toBe('true');
      expect(box.dataset.open).toBe('true');
      expect(box.style.maskImage).toBe('');
      expect(view.getByTestId('subagent-task').textContent).toBe(prompt);
      view.unmount();
    });

    // jsdom lays nothing out, so the text fits: its label, and nothing to press.
    const view = render(<SubagentDetail subagent={long} />);
    expect(view.getByTestId('subagent-task').textContent).toBe(prompt);
    expect(view.getByTestId('subagent-task').previousElementSibling?.textContent).toBe('Task');
    expect(view.queryByRole('button', { name: 'Task' })).toBeNull();
    expect(view.getByTestId('subagent-task').parentElement!.style.maskImage).toBe('');
  });

  it('clamps a result that overflows, faded out at the bottom, and shows all of it once opened', () => {
    withHeights(400, 186, () => {
      const view = render(<SubagentDetail subagent={finished} />);
      const box = view.getByTestId('subagent-result').parentElement!;
      const header = view.getByRole('button', { name: 'Result' });
      expect(header.getAttribute('aria-expanded')).toBe('false');
      expect(box.dataset.open).toBe('false');
      expect(box.dataset.clipped).toBe('true');
      expect(box.style.maskImage).toBe(FADE);
      fireEvent.click(header);
      expect(header.getAttribute('aria-expanded')).toBe('true');
      expect(box.dataset.open).toBe('true');
      expect(box.dataset.clipped).toBeUndefined();
      expect(box.style.maskImage).toBe('');
      // Open, a click in the text leaves it open: its text can be selected and its links followed.
      fireEvent.click(box);
      expect(box.dataset.open).toBe('true');
      // The chevron closes it again; a click on the clipped text opens it too.
      fireEvent.click(header);
      expect(box.dataset.open).toBe('false');
      expect(box.style.maskImage).toBe(FADE);
      fireEvent.click(box);
      expect(header.getAttribute('aria-expanded')).toBe('true');
      view.unmount();
    });

    // A result that fits has no label, no chevron to press and no fade: its place says what it is.
    const view = render(<SubagentDetail subagent={finished} />);
    expect(view.queryByText('Result')).toBeNull();
    expect(view.getByTestId('subagent-detail').querySelector('.subagent-fold:not(.subagent-fold--compact)')?.textContent).toBe('Steps 2');
    expect(view.queryByRole('button', { name: 'Result' })).toBeNull();
    expect(view.getByTestId('subagent-result').parentElement!.dataset.clipped).toBeUndefined();
  });

  it("gives a stopped agent's reason a neutral label, and a failure no header unless it overflows", () => {
    const interrupted = subagent({ sessionId: 's', status: 'terminated', background: true, outcome: 'cancelled', error: SUBAGENT_UNTRACKED_ERROR });
    const { getByTestId, getByText, queryByRole, queryByText, unmount } = render(<SubagentDetail subagent={interrupted} active={false} />);
    const reason = getByTestId('subagent-error');
    expect(reason.textContent).toBe(SUBAGENT_UNTRACKED_ERROR);
    expect(reason.getAttribute('data-error-tone')).toBe('stopped');
    expect(reason.getAttribute('style')).toContain('var(--term-mid)');
    expect(reason.getAttribute('style')).not.toContain('var(--term-danger)');
    // The reason fits: its label starts its first line, in quiet ink.
    expect(reason.previousElementSibling).toBe(getByText('Why it stopped'));
    expect(queryByRole('button', { name: 'Why it stopped' })).toBeNull();
    expect(queryByText('Error')).toBeNull();
    unmount();

    const failed = subagent({ sessionId: 'f', status: 'terminated', outcome: 'failed', error: 'boom' });
    const view = render(<SubagentDetail subagent={failed} />);
    const error = view.getByTestId('subagent-error');
    expect(error.getAttribute('data-error-tone')).toBe('error');
    expect(error.getAttribute('style')).toContain('var(--term-danger-text)');
    // It fits: the error is the first thing under the row, with no header over it.
    expect(view.queryByText('Error')).toBeNull();
    expect(view.getByTestId('subagent-detail').firstElementChild?.contains(error)).toBe(true);
    expect(view.queryByText('Why it stopped')).toBeNull();
    view.unmount();

    // Longer than its three lines, it folds under a red "Error" row.
    withHeights(400, 45, () => {
      const long = render(<SubagentDetail subagent={failed} />);
      const header = long.getByRole('button', { name: 'Error' });
      expect(header.getAttribute('aria-expanded')).toBe('false');
      // The chevron says it; no word over the red text.
      expect(long.queryByText('Error')).toBeNull();
      expect(long.getByTestId('subagent-error').parentElement!.style.maskImage).toBe(FADE);
      fireEvent.click(header);
      expect(long.getByTestId('subagent-error').parentElement!.dataset.open).toBe('true');
      long.unmount();
    });
  });
});

describe('delegation status', () => {
  it('follows an exactly linked agent past its launch receipt', () => {
    const backgrounded = subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1' });
    expect(delegationStatus(agentTool('toolu_1', 'completed'), [backgrounded])).toBe('in_progress');
    expect(delegationStatus(agentTool('toolu_1', 'completed'), [{ ...backgrounded, status: 'terminated', outcome: 'failed' }])).toBe('failed');
  });

  it('only trusts a heuristic legacy match while the chip runs', () => {
    const legacy = subagent({ sessionId: 'kiro-1', agentName: 'Explore' });
    expect(delegationStatus(agentTool('t1', 'in_progress'), [legacy])).toBe('in_progress');
    expect(delegationStatus(agentTool('t1', 'completed'), [legacy])).toBe('completed');
  });

  it('keeps a crew working while any agent works and fails it only when all failed', () => {
    const crew: ToolCallState = { id: 'crew', title: 'Spawning agent crew', status: 'completed', kind: 'other' };
    const a = subagent({ sessionId: 'a', parentToolCallId: 'crew', status: 'terminated', outcome: 'failed' });
    const b = subagent({ sessionId: 'b', parentToolCallId: 'crew' });
    expect(delegationStatus(crew, [a, b])).toBe('in_progress');
    expect(delegationStatus(crew, [a, { ...b, status: 'terminated', outcome: 'completed' }])).toBe('completed');
    expect(delegationStatus(crew, [a, { ...b, status: 'terminated', outcome: 'failed' }])).toBe('failed');
  });

  it('keeps a crew running while its own call runs, after every stage stopped', () => {
    const crew: ToolCallState = { id: 'crew', title: 'Spawning agent crew', status: 'in_progress', kind: 'other' };
    const stopped = (sessionId: string) => subagent({ sessionId, parentToolCallId: 'crew', status: 'terminated', outcome: 'cancelled' });
    expect(delegationStatus(crew, [stopped('a'), stopped('b')])).toBe('in_progress');
    expect(delegationStatus({ ...crew, status: 'completed' }, [stopped('a'), stopped('b')])).toBe('completed');
  });

  it('rewrites only delegation chips and keeps identity when nothing changes', () => {
    const tools = [agentTool('toolu_1', 'completed'), { id: 'r', title: 'Read x', status: 'completed', kind: 'read' }];
    const roster = [subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1' })];
    const next = withDelegationStatus(tools, roster);
    expect(next[0].status).toBe('in_progress');
    expect(next[1]).toBe(tools[1]);
    expect(withDelegationStatus(tools, [])).toBe(tools);
  });

  it('gives a lone delegation\'s chrome the conversation\'s failure and runs it only while both copies run', () => {
    const status = (own: string, tone: Parameters<typeof withConversationTone>[1]) => withConversationTone([agentTool('toolu_1', own)], tone)[0].status;
    expect(status('completed', 'failed')).toBe('failed');
    expect(status('in_progress', 'failed')).toBe('failed');
    expect(status('in_progress', 'running')).toBe('in_progress');
    // A background agent a later turn carries working: its own turn is over.
    expect(status('completed', 'running')).toBe('completed');
    for (const tone of ['completed', 'cancelled', 'background', 'ended'] as const) {
      expect(status('in_progress', tone)).toBe('completed');
      expect(status('failed', tone)).toBe('completed');
    }
    const lone = [agentTool('toolu_1', 'completed')];
    expect(withConversationTone(lone, 'completed')).toBe(lone);
    expect(withConversationTone(lone, undefined)).toBe(lone);
    const several = [agentTool('toolu_1', 'in_progress'), agentTool('toolu_2', 'in_progress')];
    expect(withConversationTone(several, 'completed')).toBe(several);
  });
});

describe('subagent status vocabulary', () => {
  it('uses the drawer words, including running in background and ended without an outcome', () => {
    expect(SUBAGENT_TONE_LABEL).toEqual({
      running: 'Running', completed: 'Done', failed: 'Failed', cancelled: 'Stopped',
      background: 'In background', ended: 'Ended',
    });
  });
});

describe('delegation chips with a linked roster', () => {
  it('one line with name, result and status that opens the drawer', () => {
    const tool: ToolCallState = { id: 'toolu_1', title: 'Task', status: 'completed', kind: 'subagent' };
    const { getByTestId, requests } = inConversation(<ToolCallGroup tools={[tool]} subagents={[finished]} />);
    const card = getByTestId('subagent-card');
    const line = within(card).getByTestId('subagent-summary');
    expect(line.tagName).toBe('BUTTON');
    expect(line.hasAttribute('title')).toBe(false);
    const opensAside = line.querySelector('.lucide-panel-right-open');
    expect(opensAside?.getAttribute('aria-hidden')).toBe('true');
    expect(opensAside?.getAttribute('width')).toBe('13');
    expect(opensAside?.getAttribute('style')).toContain('color: var(--term-muted)');
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.focus(line);
    expect(within(document.body).getByRole('tooltip').textContent).toBe('Show in background work');
    expect(line.textContent).toContain('Explore');
    expect(line.textContent).toContain('Three readers in src/auth.ts.');
    expect(line.textContent).toContain('Done');
    expect(within(card).queryByTestId('subagent-detail')).toBeNull();
    fireEvent.click(line);
    expect(requests).toEqual([{ nodeId: 'node-1', focus: { kind: 'subagent', sessionId: 'toolu_1' } }]);
  });

  it('renders a static line outside a conversation and for a chip without a roster', () => {
    const { getByTestId, unmount } = render(<ToolCallGroup tools={[agentTool('toolu_1', 'completed')]} subagents={[finished]} />);
    expect(getByTestId('subagent-summary').tagName).toBe('DIV');
    expect(getByTestId('subagent-summary').textContent).toContain('Three readers in src/auth.ts.');
    unmount();
    const { getByTestId: get } = inConversation(<ToolCallGroup tools={[agentTool('toolu_2')]} />);
    const line = get('subagent-summary');
    expect(line.tagName).toBe('DIV');
    expect(line.textContent).toContain('Map the auth flow');
  });

  it("marks a completed agent with the drawer's green ✓ and a stopped one with the quiet dot", () => {
    const green = (row: HTMLElement) => [...row.querySelectorAll('[style]')].filter((el) => el.getAttribute('style')?.includes('var(--term-digest)'));
    const line = (subagent: SubagentInfo) => render(<ToolCallGroup tools={[agentTool('toolu_1', 'completed')]} subagents={[subagent]} />);
    const done = line(finished);
    const [check, word] = green(done.getByTestId('subagent-summary'));
    expect(check.querySelector('svg')).not.toBeNull();
    expect(word.textContent).toBe('Done');
    done.unmount();
    // Its tool status reads completed too; its own tone says stopped.
    const stopped = line({ ...finished, outcome: 'cancelled' });
    expect(green(stopped.getByTestId('subagent-summary'))).toEqual([]);
    expect(stopped.getByTestId('subagent-summary').querySelector('.term-dot-i')).not.toBeNull();
  });
});

describe('subagent summaries', () => {
  it('says what runs now, else what came back, else the mission', () => {
    const base = subagent({ sessionId: 's', description: 'Map the auth flow' });
    expect(subagentSummary({ ...base, currentTool: 'Read a.ts' }, { running: true })).toEqual({ tone: 'now', text: 'Read a.ts' });
    expect(subagentSummary({ ...base, statusMessage: 'Checking middleware' }, { running: true })).toEqual({ tone: 'status', text: 'Checking middleware' });
    expect(subagentSummary(finished, { running: false })).toEqual({ tone: 'result', text: 'Three readers in src/auth.ts.' });
    expect(subagentSummary({ ...finished, outcome: 'failed', error: 'boom\ntrace' }, { running: false })).toEqual({ tone: 'error', text: 'boom' });
    // A stale "working" roster under a completed chip does not claim a now line.
    expect(subagentSummary({ ...base, currentTool: 'Glob' }, { running: false })).toEqual({ tone: 'mission', text: 'Map the auth flow' });
    expect(subagentSummary(undefined, { running: true, fallback: 'From the tool input' })).toEqual({ tone: 'mission', text: 'From the tool input' });
    expect(subagentSummary(undefined, { running: true })).toBeUndefined();
  });

  it('leaves out a mission the row title already says, and nothing else', () => {
    const base = subagent({ sessionId: 's', description: 'Map the auth flow' });
    expect(subagentSummary(base, { running: true, title: 'Map the auth flow' })).toBeUndefined();
    expect(subagentSummary(base, { running: true, title: 'Explore' })).toEqual({ tone: 'mission', text: 'Map the auth flow' });
    expect(subagentSummary({ ...base, statusMessage: 'Map the auth flow' }, { running: true, title: 'Map the auth flow' })).toEqual({ tone: 'status', text: 'Map the auth flow' });
    expect(subagentSummary({ ...finished, result: 'Map the auth flow' }, { running: false, title: 'Map the auth flow' })).toEqual({ tone: 'result', text: 'Map the auth flow' });
  });

  it('names a chat line once when its mission is its name', () => {
    const run = subagent({ sessionId: 'run-1', agentName: 'Map the auth flow', description: 'Map the auth flow' });
    const { getByTestId } = render(<SubagentSummaryLine subagent={run} name="Map the auth flow" status="in_progress" glyph={null} className="" />);
    expect(getByTestId('subagent-summary').textContent?.split('Map the auth flow')).toHaveLength(2);
  });

  it('titles a drawer row by its task, with the agent type as its label', () => {
    expect(subagentRowTitle(subagent({ sessionId: 's', agentName: 'general-purpose', description: 'Triage failing E2E group C' })))
      .toEqual({ title: 'Triage failing E2E group C', kind: 'general-purpose' });
    // A plugin agent's name drops its plugin; a placeholder name is no type.
    expect(subagentRowTitle(subagent({ sessionId: 's', agentName: 'Builder:pipeline-assistant', description: 'Diagnose the deploy' })).kind).toBe('pipeline-assistant');
    expect(subagentRowTitle(subagent({ sessionId: 's', agentName: 'subagent', description: 'Diagnose the deploy' }))).toEqual({ title: 'Diagnose the deploy' });
    // No task: the name is the title, said once.
    expect(subagentRowTitle(subagent({ sessionId: 's', agentName: 'Explore' }))).toEqual({ title: 'Explore' });
  });

  it('strips markdown from a first line', () => {
    expect(firstPlainLine('\n## **Summary**\nrest')).toBe('Summary');
    expect(firstPlainLine('- `a.ts` changed')).toBe('a.ts changed');
    expect(firstPlainLine('   ')).toBeUndefined();
  });
});

describe('background agents', () => {
  // Owner 2026-12-09: the turn did not wait for it, so its line records the launch and stays so.
  it('reads started on the spawning message, with its task, and opens in the drawer', () => {
    const bg = subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1', agentName: 'Explore', status: 'terminated', background: true, prompt: 'Scan' });
    const { getByTestId, requests } = inConversation(<ToolCallGroup tools={[agentTool('toolu_1', 'completed')]} subagents={[bg]} />);
    const line = getByTestId('subagent-summary');
    expect(getByTestId('subagent-card').textContent).not.toMatch(/In background|Running/);
    expect(within(line).getByTestId('subagent-summary-text').getAttribute('data-summary-tone')).toBe('mission');
    expect(within(getByTestId('subagent-card')).getByRole('button', { name: 'Explore Map the auth flow started' })).toBe(line);
    expect(line.querySelector('.term-dot-i')).toBeNull();
    expect(hintOf(line)).toBe('Show in background work');
    fireEvent.click(line);
    expect(requests).toEqual([{ nodeId: 'node-1', focus: { kind: 'subagent', sessionId: 'toolu_1' } }]);
  });

  /**
   * A delegation chip in the first assistant message of conversation
   * node-1, and the conversation's card and meta count for the agent, rendered
   * inside a store the test drives (`show` replaces the conversation's
   * messages after the launch message, and sets its status).
   */
  function launchedInConversation(launch: SubagentInfo) {
    const tools = [agentTool('toolu_1', 'completed')];
    const launched: ChatMessage[] = [
      { id: 'u1', role: 'user', text: 'go', toolCalls: [] },
      { id: 'a1', role: 'assistant', text: '', toolCalls: tools, subagents: [launch] },
    ];
    const conversation = (messages: ChatMessage[], status: ChatNodeState['status'] = 'idle'): ChatNodeState => ({ nodeId: 'node-1', kind: 'chat', chatId: null, projectId: 'ws', messages, followUps: [], status } as ChatNodeState);
    let current = conversation(launched);
    const listeners = new Set<() => void>();
    const store = {
      getNode: (id: string) => (id === 'node-1' ? current : undefined),
      getNodes: () => ({ 'node-1': current }), getSettledNodes: () => ({ 'node-1': current }),
      subscribeNode: (_id: string, listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      subscribe: () => () => {},
      getStructureVersion: () => 0,
      subscribeStructure: () => () => {},
    };
    // The workflow-runs feed, which also says which background agents a live process tracks.
    const feeds: Array<Parameters<WorkflowDomainApi['subscribe']>[1]> = [];
    const api: WorkflowDomainApi = {
      get: vi.fn(), act: vi.fn(), answer: vi.fn(),
      subscribe: vi.fn((_workspaceId, options) => { feeds.push(options); return () => {}; }),
    };
    function Subscribe() {
      const domain = useOptionalWorkflowDomain();
      React.useEffect(() => domain?.subscribeWorkspace('ws'), [domain]);
      return null;
    }
    const { getByTestId, queryByTestId } = inConversation(
      <ChatNodeStoreContext.Provider value={store}>
        <WorkflowDomainProvider api={api}>
          <Subscribe />
          <ToolCallGroup tools={tools} subagents={[launch]} />
          <AtWorkCard nodeId="node-1" agents={[launch]} />
          <MessageSubagentsMeta subagents={[launch]} />
        </WorkflowDomainProvider>
      </ChatNodeStoreContext.Provider>,
    );
    return {
      line: () => getByTestId('subagent-summary'),
      // The mark of its seat in the conversation's card.
      roster: () => queryByTestId('at-work-row')?.dataset.mark,
      meta: () => queryByTestId('message-subagents-meta')?.textContent,
      show: (later: ChatMessage[], status?: ChatNodeState['status']) => {
        current = conversation([...launched, ...later], status);
        act(() => { for (const listener of listeners) listener(); });
      },
      live: (update: BackgroundSubagentsUpdateV1) => act(() => feeds[0].onBackgroundSubagents?.(update)),
    };
  }

  const STARTED = 'Explore Map the auth flow started';

  it('keeps its launch line while the card says running, then stopped once no live process tracks it', () => {
    const launch = subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1', agentName: 'Explore', status: 'terminated', background: true, prompt: 'Scan', startedAt: 1_000, endedAt: 13_000 });
    const { line, roster, live } = launchedInConversation(launch);
    expect(line().textContent).toContain('started');
    expect(roster()).toBe('running');
    live({ snapshot: true, nodes: { 'node-1': ['toolu_1'] } });
    expect(roster()).toBe('running');

    // The process that ran it ended before it reported back.
    live({ snapshot: false, nodes: { 'node-1': [] } });
    expect(roster()).toBe('stopped');
    expect(within(document.body).getByRole('button', { name: STARTED })).toBe(line());
    expect(line().textContent).not.toContain(SUBAGENT_UNTRACKED_ERROR.split('\n')[0]);
  });

  it('names its task while it runs, not what it does now or its status line', () => {
    const launch = subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1', agentName: 'Explore', currentTool: 'Read a.ts', statusMessage: 'Reading the auth module', startedAt: 1_000 });
    const { line } = launchedInConversation(launch);
    expect(line().textContent).toContain('Running');
    expect(within(line()).getByTestId('subagent-summary-text').getAttribute('data-summary-tone')).toBe('mission');
    expect(line().textContent).toContain('Map the auth flow');
    expect(line().textContent).not.toMatch(/Read a\.ts|Reading the auth module|❯/);
  });

  it('keeps its launch line when the working agent\'s process ended before its turn did', () => {
    // The app quit mid-turn: the launch turn never closed its roster.
    const launch = subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1', agentName: 'Explore', background: true, currentTool: 'Read a.ts', prompt: 'Scan', startedAt: 1_000 });
    const { line, roster, live } = launchedInConversation(launch);
    expect(roster()).toBe('running');
    live({ snapshot: true, nodes: {} });
    expect(roster()).toBe('stopped');
    expect(within(document.body).getByRole('button', { name: STARTED })).toBe(line());
    expect(line().textContent).not.toMatch(/Read a\.ts|❯|Stopped|Running/);
  });

  it('keeps its launch line once a later turn brought its completion, which the meta line counts', () => {
    const launch = subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1', agentName: 'Explore', status: 'terminated', background: true, prompt: 'Scan', startedAt: 1_000, endedAt: 13_000 });
    const { line, roster, meta, show } = launchedInConversation(launch);
    expect(roster()).toBe('running');
    expect(meta()).toBeUndefined();
    // No duration: 12s was its launch turn, not the agent.
    expect(line().textContent).not.toContain('12s');

    // The CLI's own turn carries the completion.
    show([{ id: 'self', role: 'assistant', text: '', toolCalls: [], subagents: [subagent({ sessionId: 'toolu_1', status: 'terminated', outcome: 'completed', result: 'Found **two** readers.', usage: { durationMs: 42_000 } })] }]);
    // All Done: the meta line counts it, the card is gone (owner 2026-12-15).
    expect(roster()).toBeUndefined();
    expect(meta()).toBe('1 agent');
    expect(within(document.body).getByRole('button', { name: STARTED })).toBe(line());
    expect(line().textContent).not.toMatch(/Found two readers|Done|42s/);
  });

  it('keeps its outcome and result when a later turn reports it closed without one', () => {
    // A Codex child completed in a1; closing it in a2 reports a bare terminated state.
    const completed = subagent({
      sessionId: 'toolu_1', parentToolCallId: 'toolu_1', agentName: 'Explore', status: 'terminated', outcome: 'completed',
      result: 'Found 3 issues', usage: { durationMs: 9_000 }, startedAt: 1_000, endedAt: 10_000,
    });
    const { line, show } = launchedInConversation(completed);
    const name = 'Explore Found 3 issues Done 9.0s';
    expect(line().textContent).toContain('Found 3 issues');
    show([
      { id: 'u2', role: 'user', text: 'close it', toolCalls: [] },
      { id: 'a2', role: 'assistant', text: '', toolCalls: [], subagents: [subagent({ sessionId: 'toolu_1', status: 'terminated' })] },
    ]);
    expect(within(line()).queryByText('ended')).toBeNull();
    expect(line().textContent).toContain('Found 3 issues');
    expect(line().textContent).toContain('Done');
    expect(within(document.body).getByRole('button', { name })).toBe(line());
  });

  it('keeps its launch line once a restart interrupted it, on a later copy or its own', () => {
    const launch = subagent({ sessionId: 'toolu_1', parentToolCallId: 'toolu_1', agentName: 'Explore', status: 'terminated', background: true, prompt: 'Scan', startedAt: 1_000, endedAt: 13_000 });
    const { line, roster, show } = launchedInConversation(launch);
    show([{ id: 'a2', role: 'assistant', text: '', toolCalls: [], subagents: [subagent({
      sessionId: 'toolu_1', status: 'terminated', background: true, outcome: 'cancelled', endedAt: 40_000,
      error: 'Interrupted: Michi restarted while this subagent was running\nexit code 143',
    })] }]);
    expect(roster()).toBe('stopped');
    expect(within(document.body).getByRole('button', { name: STARTED })).toBe(line());
    expect(line().textContent).not.toContain('Interrupted');

    // Recorded in place on its own copy, it reads the same.
    const interrupted = { ...launch, outcome: 'cancelled' as const, endedAt: 40_000, error: 'Interrupted: Michi restarted while this subagent was running' };
    const { container } = inConversation(<ToolCallGroup tools={[agentTool('toolu_1', 'completed')]} subagents={[interrupted]} />);
    const own = within(container).getByTestId('subagent-summary');
    expect(own.textContent).not.toMatch(/Interrupted|Stopped|Running/);
    expect(within(container).getByRole('button', { name: STARTED })).toBe(own);
  });

  it('explains a background agent in its detail', () => {
    const bg = subagent({ sessionId: 'toolu_1', agentName: 'Explore', status: 'terminated', background: true, prompt: 'Scan' });
    const { getByText } = render(<SubagentDetail subagent={bg} />);
    expect(getByText(/Its result arrives with a later reply/)).toBeTruthy();
  });

  it('names Codex children by thread id when they have no nickname', () => {
    const child = subagent({ sessionId: '01a13922-817a', source: 'codex', status: 'terminated', outcome: 'completed' });
    expect(subagentDisplayName(child)).toContain('Codex 01a13922');
  });
});

describe('message-level roster', () => {
  const rosterNode = (subagents: SubagentInfo[], toolCalls: ToolCallState[]): ChatNodeState => ({
    nodeId: 'node-1', kind: 'chat', chatId: null, projectId: 'ws', followUps: [], status: 'idle',
    messages: [{ id: 'a1', role: 'assistant', text: '', toolCalls, subagents }],
  } as ChatNodeState);

  it('lists the agents a chip in the message claims with those none does', () => {
    const crewAgent = subagent({ sessionId: 'crew-1', agentName: 'researcher', source: 'crew' });
    const roster = inlineSubagentRoster(rosterNode([finished, crewAgent], [agentTool('toolu_1', 'completed')]));
    expect(roster?.subagents.map((entry) => entry.sessionId)).toEqual(['toolu_1', 'crew-1']);
  });

  // Owner 2026-12-15 (mocks/subagents-done-recede, B).
  it('counts the agents in the meta line instead of the card once every one is Done', () => {
    const roster = [finished, subagent({ sessionId: 'done-2', status: 'terminated', outcome: 'completed' })];
    const { queryByTestId, getByTestId, getByRole } = render(<><AtWorkCard nodeId={null} agents={roster} /><MessageSubagentsMeta subagents={roster} /></>);
    expect(queryByTestId('at-work-card')).toBeNull();
    expect(getByTestId('message-subagents-meta').textContent).toBe('2 agents');
    // Outside a conversation there is no drawer to open.
    expect(getByRole('img', { name: '2 subagents' })).toBe(getByTestId('message-subagents-meta'));
  });

  it.each([
    ['runs', subagent({ sessionId: 'run-1', status: 'working' }), 'running'],
    ['runs in background', subagent({ sessionId: 'bg-1', status: 'terminated', background: true }), 'running'],
    ['failed', subagent({ sessionId: 'fail-1', status: 'terminated', outcome: 'failed', error: 'Tool crashed' }), 'failed'],
    // A stop the person made and an interrupted agent read the same.
    ['stopped', subagent({ sessionId: 'stop-1', status: 'terminated', outcome: 'cancelled' }), 'stopped'],
  ])('keeps the card and no meta count while one agent %s', (_state, other, mark) => {
    const roster = [finished, other];
    const { getByTestId, queryByTestId } = render(<><AtWorkCard nodeId={null} agents={roster} /><MessageSubagentsMeta subagents={roster} /></>);
    expect([...getByTestId('at-work-card').querySelectorAll<HTMLElement>('.seat')].map((row) => row.dataset.mark)).toEqual(['done', mark]);
    expect(queryByTestId('message-subagents-meta')).toBeNull();
  });

  it('opens the background work drawer from the meta count', () => {
    const { getByTestId, requests } = inConversation(<MessageSubagentsMeta subagents={[finished]} />);
    const count = getByTestId('message-subagents-meta');
    expect(count.tagName).toBe('BUTTON');
    expect(count.getAttribute('aria-label')).toBe('1 subagent');
    expect(count.textContent).toBe('1 agent');
    expect(hintOf(count)).toBe('Show in background work');
    fireEvent.click(count);
    expect(requests).toEqual([{ nodeId: 'node-1', subagentIds: ['toolu_1'] }]);
  });

  it('lists the Runs of a turn, waited for or not, under the newest message that reports an agent', () => {
    const waited = subagent({ sessionId: 'agent-run:local:w', parentToolCallId: 'call-w', status: 'working' });
    const woken = subagent({ sessionId: 'agent-run:local:k', parentToolCallId: 'call-k', status: 'working', background: true });
    const messages: ChatMessage[] = [
      { id: 'a1', role: 'assistant', text: '', toolCalls: [] },
      { id: 'u2', role: 'user', text: 'more', toolCalls: [] },
      { id: 'a2', role: 'assistant', text: '', toolCalls: [] },
    ];
    const node = { ...rosterNode([], []), messages } as ChatNodeState;
    expect(inlineSubagentRoster(node, new Map([['a1', [waited, woken]]]))).toEqual({ messageId: 'a1', subagents: [waited, woken] });
    expect(inlineSubagentRoster(node, new Map([['a1', [waited]]]))).toEqual({ messageId: 'a1', subagents: [waited] });

    // A native background agent a later reply reports takes the line there, with the Run.
    const native = subagent({ sessionId: 'bg-1', parentToolCallId: 'toolu_9', status: 'terminated', background: true });
    const later = { ...node, messages: [...messages.slice(0, 2), { ...messages[2], subagents: [native] }] } as ChatNodeState;
    expect(inlineSubagentRoster(later, new Map([['a1', [woken]]]))).toEqual({ messageId: 'a2', subagents: [native, woken] });

    // What an earlier turn waited for stays with that turn once it ended; a Run still working comes along.
    const ended = { ...waited, sessionId: 'agent-run:local:e', status: 'terminated', outcome: 'failed' } as SubagentInfo;
    expect(inlineSubagentRoster(later, new Map([['a1', [ended, waited]]]))).toEqual({ messageId: 'a2', subagents: [native, waited] });
    expect(inlineSubagentRoster(node, new Map([['a1', [ended]], ['a2', [woken]]]))).toEqual({ messageId: 'a2', subagents: [woken] });
  });

  it('leaves a native agent an earlier turn waited for to its chip there', () => {
    const next = subagent({ sessionId: 'toolu_2', parentToolCallId: 'toolu_2', status: 'working' });
    const first = rosterNode([finished], [agentTool('toolu_1', 'completed')]);
    expect(inlineSubagentRoster(first)).toEqual({ messageId: 'a1', subagents: [finished] });
    const node = { ...first, messages: [...first.messages, { id: 'a2', role: 'assistant', text: '', toolCalls: [agentTool('toolu_2')], subagents: [next] }] } as ChatNodeState;
    expect(inlineSubagentRoster(node)).toEqual({ messageId: 'a2', subagents: [next] });
  });
});
