import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Activity } from 'react';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { ToolCallGroup } from './ToolCallGroup';
import { MessageBlock, TermThoughtBlock } from './MessageBlock';
import { AgentTurnContext, AWAITING_CURRENT_STEP, AwaitingApprovalContext, LineRun, LineWorkFold } from './AgentLineBlocks';
import { deriveStreamActivity } from './StreamActivityIndicator';
import { DeferredToolCallsContext, DeferredToolCallsScope, type DeferredToolCalls } from '../../state/deferredToolCalls';
import type { ChatMessage, ChatNodeState, SubagentInfo, ToolCallState } from '../../state/chatTypes';

const NB = '\u00A0';
const T0 = 1_000_000;

function bash(id: string, command: string, description: string | undefined, extra: Partial<ToolCallState> = {}): ToolCallState {
  return {
    id, title: 'Bash', kind: 'bash', status: 'completed',
    inputJson: JSON.stringify({ command, ...(description ? { description } : {}) }),
    ...extra,
  };
}
function read(id: string, path: string, extra: Partial<ToolCallState> = {}): ToolCallState {
  return { id, title: 'Read', kind: 'read', status: 'completed', inputJson: JSON.stringify({ file_path: path }), ...extra };
}

/** What a layer shows the eye (screen-reader-only text removed). */
function visibleText(el: Element | undefined): string {
  if (!el) return '';
  const copy = el.cloneNode(true) as Element;
  for (const sr of copy.querySelectorAll('.sr-only')) sr.remove();
  return copy.textContent ?? '';
}
/** The label a line shows now (a leaving layer may still be fading out). */
function shownLead(scope: HTMLElement): string {
  const layers = [...scope.querySelectorAll('.agent-line__lead .agent-line__layer')].filter((el) => !el.hasAttribute('data-leaving'));
  return visibleText(layers[layers.length - 1]);
}
function shownRest(scope: HTMLElement): string {
  const layers = [...scope.querySelectorAll('.agent-line__rest .agent-line__layer')].filter((el) => !el.hasAttribute('data-leaving'));
  return layers[layers.length - 1]?.textContent ?? '';
}
/** Spinners shown now (not a glyph still scaling out). */
const spinners = (scope: Element) => [...scope.querySelectorAll('[data-spinner]')].filter((el) => !el.closest('[data-leaving]'));
const header = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('button.agent-line')!;
const bodyOf = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-controls')!)!;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const verify = (failedOutput = 'Exit code 1\nError: http://localhost:4173 is already used\nmore') => [
  bash('t8', 'npm run typecheck -w frontend', 'Typecheck frontend', { startedAt: T0, endedAt: T0 + 41_000 }),
  bash('t9', 'npm test -w frontend -- a.test.ts', 'Run related unit tests', { startedAt: T0 + 41_000, endedAt: T0 + 59_000 }),
  bash('t10', 'npm run test:e2e -- e2e/specs/send-scroll.spec.ts', 'Run send-scroll E2E', {
    status: 'failed', output: failedOutput, startedAt: T0 + 59_000, endedAt: T0 + 131_000,
  }),
];

describe('line chrome · one call', () => {
  it('is one native disclosure button that opens the payload well directly', () => {
    const tool = bash('t1', 'git rev-list --left-right --count dev...origin/dev', 'Count divergence', {
      output: '0\t23', startedAt: T0, endedAt: T0 + 1_400,
    });
    const { container } = render(<ToolCallGroup tools={[tool]} />);
    const button = header(container);
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelectorAll('button.agent-line')).toHaveLength(1);
    expect(shownLead(container)).toBe('Count divergence');
    // The duration reads in full for screen readers; the short form is visual only.
    expect(button.textContent).toContain('1.4 seconds');
    expect(button.querySelector('.agent-line__meta [aria-hidden]')?.textContent).toBe('1.4s');
    const body = bodyOf(button);
    expect(body.hidden).toBe(true);

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
    const well = within(body).getByRole('group', { name: 'Details: Count divergence' });
    const command = well.querySelector('code')!;
    expect(command.textContent).toBe('git rev-list --left-right --count dev...origin/dev');
    // Verbatim mono: ligatures off, so "--count" and "..." keep their spelling.
    expect(command.className).toContain('agent-verbatim');
    expect(within(well).getByRole('button', { name: 'Copy command' })).toBeTruthy();
    expect(well.textContent).toContain('0\t23');
    // No caps INPUT / OUTPUT section labels.
    expect([...well.querySelectorAll('*')].some((el) => /^(in|out|input|output)$/i.test(el.textContent?.trim() ?? ''))).toBe(false);
    expect(well.querySelector('.agent-line-payload__foot')?.textContent).toContain('Done');

    // The raw JSON input stays reachable behind its own disclosure.
    const raw = within(well).getByRole('button', { name: 'Raw input' });
    const rawBody = document.getElementById(raw.getAttribute('aria-controls')!)!;
    expect(rawBody.hidden).toBe(true);
    fireEvent.click(raw);
    expect(raw.getAttribute('aria-expanded')).toBe('true');
    expect(rawBody.hidden).toBe(false);
    expect(rawBody.textContent).toContain('"description": "Count divergence"');

    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(body.hidden).toBe(true);
  });

  it.each([
    ['head\n… 41 KB cleared after 7 days …\ntail', '… 41 KB cleared after 7 days …'],
    ['Output cleared 1 day after upkeep', 'Output cleared 1 day after upkeep'],
    ['head\n… [4000 chars omitted] …\ntail', '… [4000 chars omitted] …'],
    ['… [200 chars omitted] …\nhead\n… 41 KB cleared after 7 days …\ntail', '… 41 KB cleared after 7 days …'],
  ])('highlights the marker in %s and preserves the surrounding output', (output, marker) => {
    const { container } = render(<ToolCallGroup tools={[read('r', '/file', { output })]} />);
    fireEvent.click(header(container));
    const well = container.querySelector('.agent-line-payload__out')!;
    expect(well.textContent).toBe(output);
    expect([...well.querySelectorAll('.agent-line-payload__marker')].map(el => el.textContent)).toContain(marker);
    const accented = [...well.querySelectorAll('.agent-line-payload__marker[data-cleared]')].map(el => el.textContent);
    expect(accented).toEqual(marker.includes('omitted') ? [] : [marker]);
    expect(within(container).queryByRole('button', { name: 'Show all' })).toBeNull();
  });

  it('reports the copy result honestly', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const tool = read('r1', 'frontend/src/a.ts', { output: 'x', startedAt: T0, endedAt: T0 + 100 });
    const { container } = render(<ToolCallGroup tools={[tool]} />);
    fireEvent.click(header(container));
    const copy = within(container).getByRole('button', { name: 'Copy path' });
    await act(async () => { fireEvent.click(copy); });
    expect(writeText).toHaveBeenCalledWith('frontend/src/a.ts');
    expect(within(container).getByRole('status').textContent).toBe('Copied');
    await act(async () => { fireEvent.click(copy); });
    expect(within(container).getByRole('status').textContent).toMatch(/Couldn’t copy/);
  });
});

describe('line chrome · a deferred call', () => {
  function deferredLoader() {
    let status: 'loading' | 'failed' | undefined;
    const listeners = new Set<() => void>();
    const loader = {
      load: vi.fn(() => { status = 'loading'; listeners.forEach((listener) => listener()); }),
      status: () => status,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      fail: () => { status = 'failed'; listeners.forEach((listener) => listener()); },
    };
    return loader;
  }
  const scoped = (loader: ReturnType<typeof deferredLoader>, tools: ToolCallState[]) =>
    <DeferredToolCallsContext.Provider value={loader as unknown as DeferredToolCalls}>
      <DeferredToolCallsScope nodeId="n" messageId="a1"><ToolCallGroup tools={tools} /></DeferredToolCallsScope>
    </DeferredToolCallsContext.Provider>;

  it('reads its body when it opens, says so meanwhile and shows the output once it comes', () => {
    const loader = deferredLoader();
    const stub = bash('t1', 'npm test', 'Run the tests', { deferred: true, hasOutput: true, startedAt: T0, endedAt: T0 + 2_000 });
    const { container, rerender } = render(scoped(loader, [stub]));
    expect(loader.load).not.toHaveBeenCalled();
    fireEvent.click(header(container));
    expect(loader.load).toHaveBeenCalled();
    const well = within(bodyOf(header(container))).getByRole('group', { name: 'Details: Run the tests' });
    const note = () => well.querySelector('.agent-line-payload__wait')?.textContent;
    expect(note()).toBe('Loading output…');
    act(() => loader.fail());
    expect(note()).toContain('Couldn’t load the output.');
    const asked = loader.load.mock.calls.length;
    fireEvent.click(within(well).getByRole('button', { name: 'Retry' }));
    expect(loader.load).toHaveBeenCalledTimes(asked + 1);
    expect(note()).toBe('Loading output…');
    rerender(scoped(loader, [{ ...stub, deferred: undefined, hasOutput: undefined, output: '42 passed' }]));
    expect(within(bodyOf(header(container))).getByRole('group', { name: 'Details: Run the tests' }).textContent).toContain('42 passed');
  });

  it('opens without an input when it left an output on the server', () => {
    const loader = deferredLoader();
    const { container } = render(scoped(loader, [{ id: 't2', title: 'mcp__srv__ping', status: 'completed', deferred: true, hasOutput: true }]));
    expect(header(container).getAttribute('aria-controls')).toBeTruthy();
  });
});

describe('line chrome · what a call touched', () => {
  it('shows a web search\'s query as itself, not as a file with a Copy path button', () => {
    const tool: ToolCallState = {
      id: 'w1', title: 'WebSearch', kind: 'tool', status: 'completed', output: 'results',
      inputJson: JSON.stringify({ query: 'vitest fake timers' }), startedAt: T0, endedAt: T0 + 900,
    };
    const { container } = render(<ToolCallGroup tools={[tool]} />);
    fireEvent.click(header(container));
    const well = container.querySelector<HTMLElement>('.agent-line-payload')!;
    expect(well.querySelector('.agent-line-payload__cmd code')?.textContent).toBe('vitest fake timers');
    expect(well.querySelector('.agent-line-payload__cmd')?.textContent).not.toMatch(/^File/);
    expect(within(well).queryByRole('button', { name: 'Copy path' })).toBeNull();
    expect(within(well).getByRole('button', { name: 'Copy' })).toBeTruthy();
  });

  it('names the file a Kiro read opened', () => {
    const tool: ToolCallState = {
      id: 'k1', title: 'Reading a.ts', kind: 'read', status: 'completed', output: 'x',
      inputJson: JSON.stringify({ operations: [{ mode: 'Line', path: '/repo/a.ts' }] }), startedAt: T0, endedAt: T0 + 100,
    };
    const { container } = render(<ToolCallGroup tools={[tool]} />);
    fireEvent.click(header(container));
    const well = container.querySelector<HTMLElement>('.agent-line-payload')!;
    expect(well.querySelector('.agent-line-payload__cmd code')?.textContent).toBe('/repo/a.ts');
    expect(within(well).getByRole('button', { name: 'Copy path' })).toBeTruthy();
  });
});

describe('line chrome · failure and recovery', () => {
  it('says what a run that ended failing did with its own icon, and what failed at the end in danger text', () => {
    const { container } = render(<ToolCallGroup tools={verify()} />);
    // The sentence is the rest of the run; the failure stands apart, not as the run's name or mark.
    expect(shownLead(container)).toBe('Typecheck and a.test.ts passed');
    const frag = container.querySelector('.agent-line__frag')!;
    expect(frag.className).toContain('is-danger');
    expect(frag.textContent).toBe('send-scroll E2E failed');
    expect(container.querySelector('.agent-line__ico .is-fail')).toBeNull();
  });

  it('counts a failed call that is not a check at the end, never as the section’s mark', () => {
    const tools = [read('r1', 'src/a.ts'), read('r2', 'docs/x.md', { status: 'failed', output: 'Error: ENOENT' })];
    const { container } = render(<ToolCallGroup tools={tools} />);
    expect(container.querySelector('.agent-line__ico .is-fail')).toBeNull();
    expect(container.querySelector('.agent-line__frag')?.textContent).toBe(`1${NB}failed`);
  });

  it('leads with the failure when it was all the run did: its name, exit code and error line', () => {
    const { container } = render(<ToolCallGroup tools={[verify()[2]]} />);
    expect(shownLead(container)).toBe('Run send-scroll E2E');
    expect(container.querySelector('.agent-line__frag')?.textContent).toBe(`exit${NB}1`);
    expect(shownRest(container)).toBe('http://localhost:4173 is already used');
    expect(container.querySelector('.agent-line__rest')?.className).toContain('is-error');
    expect(container.querySelector('.agent-line__ico .is-fail')).not.toBeNull();
  });

  it('keeps the sentence when the run went on after a failure, counting it calmly', () => {
    const tools = [...verify(), read('r1', 'e2e/specs/send-scroll.spec.ts', { startedAt: T0 + 131_000, endedAt: T0 + 132_000 })];
    const { container } = render(<ToolCallGroup tools={tools} />);
    expect(shownLead(container)).toBe('Read send-scroll.spec.ts; send-scroll E2E failed, typecheck and a.test.ts passed');
    expect(container.querySelector('.agent-line__ico .is-fail')).toBeNull();
    const frag = container.querySelector('.agent-line__frag')!;
    // Danger is for a run that ended failing; this one moved past it.
    expect(frag.className).toContain('is-calm');
    expect(frag.textContent).toBe(`1${NB}failed`);
  });

  it('returns to the outcome once a later call recovered it, with a muted “rerun passed”', () => {
    const { container } = render(
      <AgentTurnContext.Provider value={{ recovered: new Map([['t10', 't11']]) }}>
        <ToolCallGroup tools={verify()} />
      </AgentTurnContext.Provider>,
    );
    const button = header(container);
    expect(button.hasAttribute('data-toolgroup-header')).toBe(true);
    // Settled, one sentence in the order things happened; the rest is empty.
    expect(shownLead(container)).toBe('Typecheck, a.test.ts and send-scroll E2E passed');
    expect(shownRest(container)).toBe('');
    expect(container.querySelector('.agent-line__lead')!.classList.contains('is-sentence')).toBe(true);
    const frag = container.querySelector('.agent-line__frag')!;
    expect(frag.className).toContain('is-calm');
    expect(frag.textContent).toBe(`1${NB}failed, rerun passed`);
    expect(button.textContent).toContain('2 minutes 11 seconds');

    // Opened: step rows, each a native button; the failed row keeps its words, muted.
    fireEvent.click(button);
    const rows = [...bodyOf(button).querySelectorAll<HTMLButtonElement>('button.agent-line--step')];
    expect(rows.map((r) => shownLead(r))).toEqual(['Typecheck frontend', 'Run related unit tests', 'Run send-scroll E2E']);
    for (const el of container.querySelectorAll('[aria-expanded]')) expect(el.tagName).toBe('BUTTON');
    const failed = rows[2];
    expect(failed.textContent).toContain('rerun passed');
    // Named in the agent's words: no command beside them, no error once a rerun passed.
    expect(shownRest(failed)).toBe('');
    fireEvent.click(failed);
    const foot = bodyOf(failed).querySelector('.agent-line-payload__foot')!;
    expect(foot.textContent).toContain('exit 1');
    expect(foot.textContent).toContain('rerun passed');
    // Failure is marked in the footer only, not by tinting the output.
    expect(bodyOf(failed).querySelector('.agent-line-payload__out')?.className).not.toMatch(/danger|bad/);
  });

  it('finds recoveries across the groups of one turn (MessageBlock)', () => {
    const m: ChatMessage = {
      id: 'm1', role: 'assistant', text: '', streaming: false,
      toolCalls: [
        ...verify(),
        bash('t11', 'E2E_PORT=4317 npm run test:e2e -- e2e/specs/send-scroll.spec.ts', 'Rerun send-scroll E2E', { startedAt: T0 + 140_000, endedAt: T0 + 205_000 }),
      ],
      blocks: [
        { id: 'a1', kind: 'answer', rawText: 'Verifying.', streaming: false },
        { id: 'b8', kind: 'tool', toolCallId: 't8', section: 'answer', rawOffset: 10 },
        { id: 'b9', kind: 'tool', toolCallId: 't9', section: 'answer', rawOffset: 10 },
        { id: 'b10', kind: 'tool', toolCallId: 't10', section: 'answer', rawOffset: 10 },
        { id: 'a2', kind: 'answer', rawText: ' Port in use; rerunning.', streaming: false },
        { id: 'b11', kind: 'tool', toolCallId: 't11', section: 'answer', rawOffset: 34 },
        { id: 'a3', kind: 'answer', rawText: ' Done.', streaming: false },
      ],
    };
    const { container, getByRole } = render(
      <MessageBlock m={m} index={0} isDark={false} copyText={() => ''} showThoughts density="compact" />,
    );
    // The finished turn's work is folded; its row already counts the recovery.
    const fold = getByRole('button', { name: /Worked for/ });
    expect(fold.textContent).toContain('rerun passed');
    fireEvent.click(fold);
    const groups = [...container.querySelectorAll<HTMLElement>('.agent-line-group')];
    expect(groups).toHaveLength(2);
    expect(shownLead(groups[0])).toBe('Typecheck, a.test.ts and send-scroll E2E passed');
    expect(groups[0].textContent).toContain('rerun passed');
    // A run of one check says its fact.
    expect(shownLead(groups[1])).toBe('Ran send-scroll E2E');
  });
});

describe('line chrome · live', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });

  it('shows the spinner only after 200ms, keeps it spinning and counts whole seconds', () => {
    const running = bash('s1', 'npm test -w backend -- test/chatHub.replay.test.ts', 'Run backend replay tests', { status: 'running', startedAt: T0 });
    const { container } = render(<ToolCallGroup tools={[running]} />);
    expect(shownLead(container)).toBe('Run backend replay tests…');
    // The instruction names the step; the command stays in its payload.
    expect(shownRest(container)).toBe('');
    expect(spinners(container)).toHaveLength(0);
    expect(header(container).hasAttribute('data-live')).toBe(true);

    act(() => { vi.advanceTimersByTime(250); });
    expect(spinners(container).map((el) => el.getAttribute('data-spinner'))).toEqual(['spinning']);
    // The run colour, not the accent: a red accent must not read as failed.
    expect(spinners(container)[0].querySelector('path')?.getAttribute('stroke')).toBe('var(--term-run)');
    expect(container.querySelector('.agent-line__meta')?.textContent).toBe('');

    act(() => { vi.advanceTimersByTime(1_000); });
    expect(container.querySelector('.agent-line__meta [aria-hidden]')?.textContent).toBe('1s');

    act(() => { vi.advanceTimersByTime(4_000); });
    expect(container.querySelector('.agent-line__meta [aria-hidden]')?.textContent).toBe('5s');
    expect(container.querySelector('.agent-line__meta')?.textContent).toContain('5 seconds');
    // A long step never looks stalled: the spinner turns until the call ends.
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(spinners(container).map((el) => el.getAttribute('data-spinner'))).toEqual(['spinning']);
    expect(shownLead(container)).toBe('Run backend replay tests…');
  });

  it('names a live call without an instruction by its command', () => {
    const running = bash('s2', './scripts/deploy.sh --fast', undefined, { status: 'running', startedAt: T0 });
    const { container } = render(<ToolCallGroup tools={[running]} />);
    expect(shownRest(container)).toBe('./scripts/deploy.sh --fast');
  });

  it('keeps each live label at least 400ms', () => {
    const a = read('a', 'src/a.ts', { status: 'running', startedAt: T0 });
    const { container, rerender } = render(<ToolCallGroup tools={[a]} />);
    expect(shownLead(container)).toBe('Read a.ts…');
    act(() => { vi.advanceTimersByTime(100); });
    const done = { ...a, status: 'completed', endedAt: T0 + 100 };
    const b = read('b', 'src/b.ts', { status: 'running', startedAt: T0 + 100 });
    rerender(<ToolCallGroup tools={[done, b]} />);
    expect(shownLead(container)).toBe('Read a.ts…');
    act(() => { vi.advanceTimersByTime(320); });
    expect(shownLead(container)).toBe('Read b.ts…');
    expect(shownRest(container)).toBe('read a.ts');
  });

  it('says “Working…” in a gap over 600ms while the group is the live tail, then settles', () => {
    const a = read('a', 'src/a.ts', { startedAt: T0 - 300, endedAt: T0 - 100 });
    const { container, rerender } = render(<ToolCallGroup tools={[a]} live />);
    expect(shownLead(container)).toBe('Read a.ts…');
    act(() => { vi.advanceTimersByTime(600); });
    expect(shownLead(container)).toBe('Working…');
    rerender(<ToolCallGroup tools={[a]} live={false} />);
    expect(shownLead(container)).toBe('Read a.ts');
    expect(header(container).hasAttribute('data-live')).toBe(false);
  });

  it('opened mid-run, the header says “Working…” and the running row owns the only spinner', () => {
    const tools = [read('a', 'src/a.ts', { startedAt: T0 - 2_000, endedAt: T0 - 1_000 }), read('b', 'src/b.ts', { status: 'running', startedAt: T0 - 1_000 })];
    const { container } = render(<ToolCallGroup tools={tools} />);
    expect(spinners(container)).toHaveLength(1);
    fireEvent.click(header(container));
    expect(shownLead(header(container))).toBe('Working…');
    expect(spinners(header(container))).toHaveLength(0);
    const rows = bodyOf(header(container)).querySelectorAll('button.agent-line--step');
    expect(rows).toHaveLength(2);
    expect(spinners(rows[1])).toHaveLength(1);
    expect(spinners(container)).toHaveLength(1);
  });
});

describe('line chrome · thinking', () => {
  it('live: “Thinking…” with the sentence being written', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const { container } = render(
      <TermThoughtBlock text="用户要把它合进 dev 再 push。先确认 origin/dev 有没有" streaming phase="thinking" startedAt={T0} />,
    );
    expect(container.querySelector('[data-agent-block]')).not.toBeNull();
    expect(shownLead(container)).toBe('Thinking…');
    expect(shownRest(container)).toBe('用户要把它合进 dev 再 push。');
  });

  it('settled: “Thought for 3.1s” and its conclusion; a question falls back to the label', () => {
    const { container, unmount } = render(
      <TermThoughtBlock text="先确认 origin/dev。测试只挑和发送动效有关的。" durationMs={3_100} />,
    );
    const button = header(container);
    expect(shownLead(container)).toBe('Thought for 3.1s');
    expect(button.textContent).toContain('3.1 seconds');
    expect(shownRest(container)).toBe('测试只挑和发送动效有关的。');
    const body = bodyOf(button);
    expect(body.hidden).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(body.textContent).toContain('先确认 origin/dev。');
    // Open, the body ends on the conclusion: the header does not repeat it.
    expect(shownRest(container)).toBe('');
    unmount();

    const q = render(<TermThoughtBlock text="Merged cleanly. Should I push now?" durationMs={2_000} />);
    expect(shownLead(q.container)).toBe('Thought for 2.0s');
    expect(shownRest(q.container)).toBe('');
  });

  it('an agent block lists step rows with the thought prose between them', () => {
    const m: ChatMessage = {
      id: 'm2', role: 'assistant', text: '', streaming: false,
      toolCalls: [
        read('r1', 'src/TPane.tsx', { startedAt: T0, endedAt: T0 + 200 }),
        bash('g1', 'git merge origin/dev --no-edit', 'Merge origin/dev', { startedAt: T0 + 1_000, endedAt: T0 + 1_900 }),
      ],
      blocks: [
        { id: 'th1', kind: 'thinking', rawText: 'Look first.', streaming: false, startedAt: T0 - 500, endedAt: T0 },
        { id: 'b1', kind: 'tool', toolCallId: 'r1', section: 'thinking', rawOffset: 11 },
        { id: 'th2', kind: 'thinking', rawText: 'Safe to merge.', streaming: false, startedAt: T0 + 300, endedAt: T0 + 1_000 },
        { id: 'b2', kind: 'tool', toolCallId: 'g1', section: 'thinking', rawOffset: 25 },
        { id: 'a1', kind: 'answer', rawText: 'Merged.', streaming: false, startedAt: T0 + 2_000, endedAt: T0 + 2_100 },
      ],
    };
    const { container } = render(
      <MessageBlock m={m} index={0} isDark={false} copyText={() => ''} showThoughts density="compact" />,
    );
    const block = container.querySelector<HTMLElement>('[data-agent-block]')!;
    expect(shownLead(block)).toBe('Read TPane.tsx, then merged origin/dev');
    expect(shownRest(block)).toBe('');
    expect(block.querySelector('.agent-line__ico svg')).not.toBeNull();
    fireEvent.click(header(block));
    const items = [...bodyOf(header(block)).querySelectorAll('.agent-line-steps > li')];
    expect(items.map((li) => (li.classList.contains('agent-line-steps__thought') ? `~${li.textContent}` : shownLead(li as HTMLElement))))
      .toEqual(['~Look first.', 'Read TPane.tsx', '~Safe to merge.', 'Merge origin/dev']);
    // Only calls carry a glyph; the prose between them has none.
    const thoughts = items.filter((li) => li.classList.contains('agent-line-steps__thought'));
    expect(thoughts.map((li) => li.querySelector('svg'))).toEqual([null, null]);
    // A row shows what it touched beside its name; one named in the agent's words shows no command.
    const calls = items.filter((li) => !thoughts.includes(li));
    // Beside a name that says the file, its folder.
    expect(calls.map((li) => shownRest(li as HTMLElement))).toEqual(['src', '']);
    // The path describes a row; it is not its name.
    expect(calls[0].querySelector('button.agent-line--step')?.getAttribute('aria-describedby')).toBe(calls[0].querySelector('.agent-line__rest')?.id);
  });
});

describe('line chrome · Codex reasoning headings', () => {
  const edit: ToolCallState = {
    id: 'e1', title: 'Edit resolve_import.py', kind: 'edit', status: 'completed', startedAt: T0, endedAt: T0 + 100,
    inputJson: JSON.stringify({ type: 'fileChange', changes: [{ path: '/tmp/s/resolve_import.py', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] }),
  };
  const search = bash('s1', `/bin/zsh -lc "rg -n -A 7 '^>>>>>>> theirs' backend/src"`, undefined, { title: 'Shell', startedAt: T0 + 200, endedAt: T0 + 2_400 });

  it('makes each run of headings one row between the calls, not a checklist', () => {
    const { container } = render(
      <TermThoughtBlock
        runtimeId="codex"
        durationMs={3_000}
        segments={[
          { key: 'x1', kind: 'tools', tools: [edit] },
          { key: 'x2', kind: 'text', text: '\n**Checking conflict-block endings**\n**Selecting conflict-block deletion**\n**Selecting conflict-block deletion**' },
          { key: 'x3', kind: 'tools', tools: [search] },
          { key: 'x4', kind: 'text', text: '\n' },
          { key: 'x5', kind: 'text', text: '**Grouping scan hits by file**' },
        ]}
      />,
    );
    fireEvent.click(header(container));
    const items = [...bodyOf(header(container)).querySelectorAll('.agent-line-steps > li')];
    // A bare part boundary renders nothing; a repeated heading is said once.
    expect(items.map((li) => (li.classList.contains('agent-line-steps__thought') ? `~${visibleText(li)}` : shownLead(li as HTMLElement))))
      .toEqual(['Edit resolve_import.py', '~Checking conflict-block endings·Selecting conflict-block deletion', 'Search for >>>>>>> theirs', '~Grouping scan hits by file']);
    const headings = items.filter((li) => li.classList.contains('agent-line-steps__thought'));
    expect(headings.every((li) => li.classList.contains('agent-line-steps__thought--headings'))).toBe(true);
    expect(headings.map((li) => li.querySelector('svg'))).toEqual([null, null]);
    // Read aloud, the headings are separated; the dot between them is not read.
    expect(headings[0].querySelector('.codex-steps__sep')?.getAttribute('aria-hidden')).toBe('true');
    expect(headings[0].textContent).toBe('Checking conflict-block endings·; Selecting conflict-block deletion');
    // The calls read what they did: the file once beside its lines, where the search looked, no time under a second.
    const calls = items.filter((li) => !headings.includes(li));
    expect(calls.map((li) => shownRest(li as HTMLElement))).toEqual(['+1 −1 · /tmp/s', 'in backend/src']);
    expect(calls.map((li) => visibleText(li.querySelector('.agent-line__meta') ?? undefined))).toEqual(['', '2.2s']);
  });

  it('shows a thought-only block\'s headings a line each, without checkmarks', () => {
    const { container } = render(<TermThoughtBlock runtimeId="codex" text={'**Checking the diff**\n**Reviewing the commit scope**'} durationMs={2_000} />);
    fireEvent.click(header(container));
    const body = bodyOf(header(container));
    expect([...body.querySelectorAll('.codex-steps__item')].map((el) => el.textContent)).toEqual(['Checking the diff', 'Reviewing the commit scope']);
    expect(body.querySelector('svg')).toBeNull();
  });
});

describe('line chrome · step area', () => {
  /** jsdom has no layout: the step area is `client` tall and holds a list `scroll` tall. */
  function stepArea(scroll: number, client: number) {
    const isArea = (el: Element) => el.classList.contains('agent-line-steps-scroll');
    const isList = (el: Element) => el.classList.contains('agent-line-steps');
    const sh = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return isArea(this) ? scroll : 0; });
    const oh = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return isList(this) ? scroll : 0; });
    const ch = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return isArea(this) ? client : 0; });
    return () => { sh.mockRestore(); oh.mockRestore(); ch.mockRestore(); };
  }
  const many = (n: number, extra: Partial<ToolCallState> = {}) =>
    Array.from({ length: n }, (_, i) => read(`r${i}`, `src/f${i}.ts`, { startedAt: T0 + i * 100, endedAt: T0 + i * 100 + 50, ...extra }));

  it('shows an opened run’s steps under its words, in an area that scrolls and fades the edge that hides more', () => {
    const restore = stepArea(400, 148);
    try {
      const { container } = render(<ToolCallGroup tools={many(12)} />);
      fireEvent.click(header(container));
      const area = bodyOf(header(container)).querySelector<HTMLElement>('.agent-line-stepbox > .agent-line-steps-scroll')!;
      expect(area.querySelectorAll('button.agent-line--step')).toHaveLength(12);
      // A settled run opens at its first step; more waits below.
      expect(area.scrollTop).toBe(0);
      expect(area.getAttribute('data-more')).toBe('down');
      expect(area.getAttribute('role')).toBe('region');
      expect(area.getAttribute('aria-label')).toBe('Steps');
      expect(area.tabIndex).toBe(0);
      area.scrollTop = 120;
      fireEvent.scroll(area);
      expect(area.getAttribute('data-more')).toBe('up down');
      area.scrollTop = 252;
      fireEvent.scroll(area);
      expect(area.getAttribute('data-more')).toBe('up');
    } finally {
      restore();
    }
  });

  it('adds no region or tab stop when every step shows', () => {
    const restore = stepArea(96, 96);
    try {
      const { container } = render(<ToolCallGroup tools={many(3)} />);
      fireEvent.click(header(container));
      const area = bodyOf(header(container)).querySelector<HTMLElement>('.agent-line-steps-scroll')!;
      expect(area.hasAttribute('data-more')).toBe(false);
      expect(area.hasAttribute('role')).toBe(false);
      expect(area.hasAttribute('tabindex')).toBe(false);
    } finally {
      restore();
    }
  });

  it('follows a live run’s newest step until the reader scrolls up', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 5_000);
    const restore = stepArea(400, 148);
    try {
      const done = many(10);
      const running = read('live1', 'src/live1.ts', { status: 'running', startedAt: T0 + 4_000 });
      const { container, rerender } = render(<ToolCallGroup tools={[...done, running]} />);
      fireEvent.click(header(container));
      const area = () => bodyOf(header(container)).querySelector<HTMLElement>('.agent-line-steps-scroll')!;
      expect(area().scrollTop).toBe(400);
      // The reader scrolls up: a new step no longer pulls the list down.
      area().scrollTop = 0;
      fireEvent.scroll(area());
      const next = read('live2', 'src/live2.ts', { status: 'running', startedAt: T0 + 4_500 });
      rerender(<ToolCallGroup tools={[...done, { ...running, status: 'completed', endedAt: T0 + 4_500 }, next]} />);
      expect(area().scrollTop).toBe(0);
      // Back at the end, it follows again.
      area().scrollTop = 252;
      fireEvent.scroll(area());
      const last = read('live3', 'src/live3.ts', { status: 'running', startedAt: T0 + 4_800 });
      rerender(<ToolCallGroup tools={[...done, { ...running, status: 'completed', endedAt: T0 + 4_500 }, { ...next, status: 'completed', endedAt: T0 + 4_800 }, last]} />);
      expect(area().scrollTop).toBe(400);
    } finally {
      restore();
    }
  });
});

describe('line chrome · subagents', () => {
  it('keeps the delegation line (subagent-card / subagent-summary) with its status word', () => {
    const agent: ToolCallState = {
      id: 'sa', title: 'Task', kind: 'tool', status: 'running',
      inputJson: JSON.stringify({ subagent_type: 'Explore', description: 'Find every caller of anchorComposer' }),
    };
    const { getByTestId } = render(<ToolCallGroup tools={[agent]} />);
    const card = getByTestId('subagent-card');
    const line = within(card).getByTestId('subagent-summary');
    expect(line.textContent).toContain('Explore');
    expect(line.textContent).toContain('Find every caller of anchorComposer');
    expect(line.textContent).toContain('Running');
  });

  // As the backend words it for a chat whose delegation policy redirects (nativeSubagentPolicy.ts).
  const refusal = 'Your own subagent tool is off in this chat: its delegation policy (the workspace setting) hands this work to Michi\'s Agent Runs. '
    + 'Call spawn_agent {"taskClass":"simple_research","task":"<a self-contained task>"} instead, with one of these task classes: simple_research. Do work no class covers yourself.';
  const task = (output: string): ToolCallState => ({
    id: 'sa', title: 'Task', kind: 'tool', status: 'failed', output,
    inputJson: JSON.stringify({ subagent_type: 'general-purpose', description: 'Compare retry libraries' }),
  });

  it('shows a declined call as a calm denial, on every runtime\'s words for it', () => {
    // Every runtime ends it `declined` (ToolCallEvents); a stored row says failed, with the denial in its output.
    for (const denied of [
      bash('d', 'git push origin dev', 'Push dev to origin', { status: 'declined', output: 'Tool use was rejected by the user.' }),
      bash('d', 'git push origin dev', 'Push dev to origin', { status: 'failed', output: 'Permission to use Bash with command git push origin dev has been denied.' }),
    ]) {
      const { container, unmount } = render(<ToolCallGroup tools={[read('r1', 'src/a.ts'), denied]} />);
      const frags = [...container.querySelectorAll('.agent-line__frag')].filter((frag) => frag.textContent);
      expect(frags.map((frag) => frag.textContent)).toContain('denied');
      expect(container.querySelector('.is-danger')).toBeNull();
      unmount();
    }
  });

  it('counts a declined call and a redirected one side by side, calmly, in a run that did other work', () => {
    const denied = bash('d', 'git push origin dev', 'Push dev to origin', { status: 'failed', output: 'Permission to use Bash with command git push origin dev has been denied.' });
    const { container } = render(<ToolCallGroup tools={[read('r1', 'src/a.ts'), denied, task(refusal)]} />);
    const frags = [...container.querySelectorAll('.agent-line__frag')].filter((frag) => frag.textContent);
    expect(frags.map((frag) => frag.textContent)).toContain(`1${NB}denied · 1${NB}redirected`);
    expect(frags.every((frag) => !frag.className.includes('is-danger'))).toBe(true);
  });

  it('says the one word when a redirected call is all a run did, and counts it on a turn\'s work fold', () => {
    const shownFrag = (container: HTMLElement) => container.querySelector('.agent-line__frag')!;
    // A thought, then the call: one run line, named for the call, as a declined call's is.
    const run = render(<LineRun kind="thought" live={false} items={[
      { kind: 'text', key: 't', text: 'I will hand the search to a subagent.' },
      { kind: 'tool', key: 'sa', tool: task(refusal) },
    ]} />);
    expect(shownFrag(run.container).textContent).toBe('redirected');
    expect(shownFrag(run.container).className).toContain('is-calm');
    run.unmount();
    const fold = render(<LineWorkFold tools={[read('r1', 'src/a.ts'), task(refusal)]} notes={0}>{null}</LineWorkFold>);
    expect(shownFrag(fold.container).textContent).toBe(`1${NB}redirected`);
    expect(shownFrag(fold.container).className).toContain('is-calm');
    fold.unmount();
    // The same turn with the call failing for another reason counts a failure.
    const failed = render(<LineWorkFold tools={[read('r1', 'src/a.ts'), task('Error: the agent crashed')]} notes={0}>{null}</LineWorkFold>);
    expect(shownFrag(failed.container).textContent).toBe(`1${NB}failed`);
  });

  it('says a call the delegation policy turned away was redirected, quietly: it did not run, and nothing failed', () => {
    const { getByTestId, unmount } = render(<ToolCallGroup tools={[task(refusal)]} />);
    const line = within(getByTestId('subagent-card')).getByTestId('subagent-summary');
    expect(line.textContent).toContain('redirected');
    expect(line.textContent).not.toContain('failed');
    expect(line.querySelector<HTMLElement>('[data-subagent-name]')!.style.color).toBe('var(--term-mid)');
    unmount();
    // The same call failing for any other reason is still a failure, in danger text.
    const failed = render(<ToolCallGroup tools={[task('Error: the agent crashed')]} />);
    const failedLine = within(failed.getByTestId('subagent-card')).getByTestId('subagent-summary');
    expect(failedLine.textContent).toContain('Failed');
    expect(failedLine.textContent).not.toContain('redirected');
    expect(failedLine.querySelector<HTMLElement>('[data-subagent-name]')!.style.color).toBe('var(--term-danger-text)');
    failed.unmount();
    // Another tool that failed printing the same sentence failed: a search for it, say.
    const search = render(<ToolCallGroup tools={[bash('g', 'rg "Your own subagent tool is off in this chat" backend/src', 'Search for the refusal', { status: 'failed', output: `Exit code 1\n${refusal}` })]} />);
    const frag = search.container.querySelector('.agent-line__frag')!;
    expect(frag.className).toContain('is-danger');
    expect(frag.textContent).not.toContain('redirected');
  });
});

describe('line chrome · agents side by side', () => {
  const agent = (id: string, status: string, extra: Partial<ToolCallState> = {}): ToolCallState => ({
    id, title: 'Task', kind: 'tool', status, startedAt: T0, endedAt: status === 'running' ? undefined : T0 + 60_000,
    inputJson: JSON.stringify({ subagent_type: 'Explore', description: `Search part ${id}` }),
    ...(status === 'failed' ? { output: `Error: part ${id} crashed` } : {}),
    ...extra,
  });
  const cards = (scope: HTMLElement) => scope.querySelectorAll('[data-testid="subagent-card"]');

  it('keeps one agent on its own line', () => {
    const { container, queryByTestId } = render(<ToolCallGroup tools={[agent('a', 'completed')]} />);
    expect(queryByTestId('agent-stack')).toBeNull();
    expect(cards(container)).toHaveLength(1);
  });

  it('stacks two agents into one line that opens on both', () => {
    const { container, getByTestId } = render(<ToolCallGroup tools={[agent('a', 'completed'), agent('b', 'completed')]} />);
    const stack = getByTestId('agent-stack');
    expect(shownLead(stack)).toBe('2 agents finished');
    expect(cards(container)).toHaveLength(0);
    fireEvent.click(header(stack));
    expect(cards(bodyOf(header(stack)))).toHaveLength(2);
  });

  it('counts the finished ones while others still run, with no failure shown', () => {
    const { getByTestId } = render(<ToolCallGroup tools={[agent('a', 'running'), agent('b', 'completed'), agent('c', 'running')]} />);
    const stack = getByTestId('agent-stack');
    expect(shownLead(stack)).toBe('3 agents');
    expect(shownRest(stack)).toBe(`2${NB}running · 1${NB}done`);
    expect(stack.querySelector('.agent-line__frag')!.textContent).toBe('');
  });

  it('shows its failures under the line until it is opened or closed once, failed first when open', () => {
    const tools = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => agent(id, id === 'b' || id === 'e' ? 'failed' : 'completed'));
    const { getByTestId, queryByTestId } = render(<ToolCallGroup tools={tools} />);
    const stack = getByTestId('agent-stack');
    expect(shownLead(stack)).toBe('6 agents finished');
    expect(stack.querySelector('.agent-line__frag')!.textContent).toBe(`2${NB}failed`);
    const failed = getByTestId('agent-stack-failed');
    expect([...cards(failed)].map((card) => card.textContent)).toEqual([
      expect.stringContaining('part b'), expect.stringContaining('part e'),
    ]);
    expect(failed.textContent).toContain(`4${NB}more`);
    fireEvent.click(header(stack));
    expect(queryByTestId('agent-stack-failed')).toBeNull();
    const open = [...cards(bodyOf(header(stack)))].map((card) => card.textContent);
    expect(open).toHaveLength(6);
    expect(open.slice(0, 2)).toEqual([expect.stringContaining('part b'), expect.stringContaining('part e')]);
    fireEvent.click(header(stack));
    expect(queryByTestId('agent-stack-failed')).toBeNull();
  });

  it('lists five before "N more", and six whole', () => {
    const eight = render(<ToolCallGroup tools={'abcdefgh'.split('').map((id) => agent(id, 'completed'))} />);
    const stack = eight.getByTestId('agent-stack');
    fireEvent.click(header(stack));
    const body = bodyOf(header(stack));
    expect(cards(body)).toHaveLength(5);
    fireEvent.click(within(body).getByRole('button', { name: `3${NB}more` }));
    expect(cards(body)).toHaveLength(8);
    eight.unmount();
    const six = render(<ToolCallGroup tools={'abcdef'.split('').map((id) => agent(id, 'completed'))} />);
    const sixStack = six.getByTestId('agent-stack');
    fireEvent.click(header(sixStack));
    expect(cards(bodyOf(header(sixStack)))).toHaveLength(6);
  });

  // Owner 2026-12-09: the turn did not wait for them, so the line records the launch and no later state changes it.
  it('says the agents its turn did not wait for started, with no spinner, whatever they do since', () => {
    const launched = (id: string, patch: Partial<SubagentInfo> = {}): SubagentInfo => ({
      sessionId: `s-${id}`, sessionName: '', agentName: 'Explore', initialQuery: `Search part ${id}`, status: 'working',
      group: '', dependsOn: [], parentToolCallId: id, background: true, ...patch,
    });
    const roster = [launched('a'), launched('b', { status: 'terminated', outcome: 'failed', error: 'crashed' })];
    const both = render(<ToolCallGroup tools={[agent('a', 'completed'), agent('b', 'completed')]} subagents={roster} />);
    const stack = both.getByTestId('agent-stack');
    expect(shownLead(stack)).toBe('Started 2 agents');
    expect(shownRest(stack)).toBe('');
    expect(stack.hasAttribute('data-live')).toBe(false);
    expect(spinners(stack)).toHaveLength(0);
    expect(stack.querySelector('.agent-line__frag')!.textContent).toBe('');
    expect(both.queryByTestId('agent-stack-failed')).toBeNull();
    fireEvent.click(header(stack));
    const open = [...cards(bodyOf(header(stack)))];
    expect(open).toHaveLength(2);
    for (const card of open) {
      expect(card.textContent).toContain('started');
      expect(card.textContent).not.toMatch(/Running|Failed|crashed/);
    }
    both.unmount();

    // Beside one its turn waits for, they count as started.
    const mixed = render(<ToolCallGroup tools={[agent('a', 'completed'), agent('b', 'completed'), agent('c', 'running')]} subagents={roster} />);
    const mixedStack = mixed.getByTestId('agent-stack');
    expect(shownLead(mixedStack)).toBe('3 agents');
    expect(shownRest(mixedStack)).toBe(`1${NB}running · 2${NB}started`);
  });

  it('stacks agents started side by side among a run\'s other steps, as one step', () => {
    const run = render(<LineRun kind="group" live={false} items={[
      { kind: 'tool', key: 'r1', tool: read('r1', 'src/a.ts') },
      { kind: 'tool', key: 'a', tool: agent('a', 'completed') },
      { kind: 'text', key: 'gap', text: '\n' },
      { kind: 'tool', key: 'b', tool: agent('b', 'completed') },
      { kind: 'tool', key: 'r2', tool: read('r2', 'src/b.ts') },
    ]} />);
    fireEvent.click(header(run.container));
    const steps = run.container.querySelectorAll('.agent-line-steps > li');
    expect(steps).toHaveLength(3);
    expect(shownLead(steps[1] as HTMLElement)).toBe('2 agents finished');
  });
});

describe('one tool kind', () => {
  it('does not call Pi\'s web searches commands', () => {
    const search = (id: string, query: string): ToolCallState => ({
      id, title: 'web_search', kind: 'execute', status: 'completed', startedAt: T0, endedAt: T0 + 100, inputJson: JSON.stringify({ query }),
    });
    const tools = [search('1', 'a'), search('2', 'b'), search('3', 'c')];
    const { container } = render(<ToolCallGroup tools={tools} />);
    expect(container.textContent?.replace(/\s/g, ' ')).toContain('Used 3 tools');
    expect(container.textContent).not.toMatch(/ran 3 commands|Bash/i);
  });
});

describe('StreamActivityIndicator · line chrome', () => {
  const node = (blocks: ChatMessage['blocks'], toolCalls: ToolCallState[]): ChatNodeState => ({
    status: 'streaming',
    messages: [{ id: 'm', role: 'assistant', text: '', streaming: true, blocks, toolCalls }],
  } as unknown as ChatNodeState);

  it('stays silent while the live tool row owns a gap, and speaks otherwise', () => {
    const n = node([
      { id: 'a1', kind: 'answer', rawText: 'Checking.', streaming: false },
      { id: 'b1', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 9 },
    ], [read('t1', 'a.ts')]);
    expect(deriveStreamActivity(n, { showThoughts: true })).toBeNull();
    const hiddenOnly = node([
      { id: 'a1', kind: 'answer', rawText: 'Done.', streaming: false },
      { id: 'b1', kind: 'tool', toolCallId: 'h', section: 'answer', rawOffset: 5 },
    ], [{ id: 'h', title: 'set_follow_ups', status: 'completed' }]);
    expect(deriveStreamActivity(hiddenOnly, { showThoughts: true })?.label).toBe('Working');
  });

  it('keeps the newest tool group of a streaming turn live between calls (MessageBlock)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const m: ChatMessage = {
      id: 'm3', role: 'assistant', text: '', streaming: true,
      toolCalls: [read('t1', 'src/a.ts', { startedAt: T0 - 900, endedAt: T0 - 700 })],
      blocks: [
        { id: 'a1', kind: 'answer', rawText: 'Checking.', streaming: false },
        { id: 'b1', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 9 },
      ],
    };
    const { container } = render(
      <MessageBlock m={m} index={0} isDark={false} copyText={() => ''} showThoughts density="compact" hideActions />,
    );
    const group = container.querySelector<HTMLElement>('.agent-line-group')!;
    expect(header(group).hasAttribute('data-live')).toBe(true);
    expect(shownLead(group)).toBe('Working…');
  });
});

describe('line chrome · settled sentence', () => {
  // jsdom has no layout and no canvas: give the line 300px and the text 7px per character.
  let measured = 0;
  const pen = { measureText: (text: string) => { measured += 1; return { width: text.length * 7 }; } };
  let spies: Array<{ mockRestore(): void }> = [];
  beforeEach(() => {
    measured = 0;
    spies = [
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('agent-line__lead') ? 300 : 0;
      }),
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => pen as never),
    ];
  });
  afterEach(() => { for (const spy of spies) spy.mockRestore(); });

  it('fits the sentence by dropping whole phrases into +N, keeping every phrase for screen readers', () => {
    const many: ToolCallState[] = [
      bash('d1', 'git diff --stat dev...origin/dev', 'Show files origin/dev changed'),
      read('r1', 'frontend/src/a.ts'), read('r2', 'frontend/src/b.ts'), read('r3', 'frontend/src/c.ts'),
      bash('m1', 'git merge origin/dev --no-edit', 'Merge origin/dev'),
      bash('t1', 'npm test -w frontend -- src/a.test.ts src/b.test.tsx', 'Run related unit tests'),
    ];
    const { container } = render(<ToolCallGroup tools={many} />);
    const lead = container.querySelector<HTMLElement>('.agent-line__lead.is-sentence')!;
    // 300px holds 42 characters: what the run looked at goes first; the merge and the checks stay.
    expect(shownLead(container)).toBe(`Merged origin/dev; 2${NB}test files passed${NB}+1`);
    expect(lead.querySelector('.sr-only')!.textContent)
      .toBe(`Explored 3${NB}files and 1${NB}command, then merged origin/dev; 2${NB}test files passed`);
    expect(lead.querySelector('.agent-line__sentence')!.getAttribute('title')).toBe(lead.querySelector('.sr-only')!.textContent);
  });

  it('does not measure again when the transcript reappears at the same width', () => {
    const many: ToolCallState[] = [
      bash('d1', 'git diff --stat dev...origin/dev', 'Show files origin/dev changed'),
      read('r1', 'frontend/src/a.ts'), read('r2', 'frontend/src/b.ts'),
      bash('m1', 'git merge origin/dev --no-edit', 'Merge origin/dev'),
      bash('t1', 'npm test -w frontend -- src/a.test.ts src/b.test.tsx', 'Run related unit tests'),
    ];
    const view = (mode: 'visible' | 'hidden') => <Activity mode={mode}><ToolCallGroup tools={many} /></Activity>;
    const { container, rerender } = render(view('visible'));
    const shown = shownLead(container);
    expect(measured).toBeGreaterThan(0);
    measured = 0;
    act(() => rerender(view('hidden')));
    act(() => rerender(view('visible')));
    expect(measured).toBe(0);
    expect(shownLead(container)).toBe(shown);
  });
});

describe('a step held for your approval (UX-AG-03)', () => {
  const T0 = Date.parse('2026-11-26T10:00:00Z');
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
  afterEach(() => { vi.useRealTimers(); });
  const items = [
    { kind: 'tool' as const, key: 't1', tool: bash('t1', 'npm test', 'Run the tests', { startedAt: T0 - 120_000, endedAt: T0 - 100_000 }) },
    { kind: 'tool' as const, key: 't2', tool: bash('t2', 'git push origin dev', 'Push to origin', { status: 'in_progress', startedAt: T0 - 90_000 }) },
  ];
  const line = (awaiting: string | null) => render(
    <AwaitingApprovalContext.Provider value={awaiting}><LineRun kind="group" live items={items} /></AwaitingApprovalContext.Provider>,
  ).container.querySelector('.agent-line')!;

  it('reads as waiting for you, with no spinner and no clock, while a permission request holds its step', () => {
    const row = line('t2');
    expect(row.hasAttribute('data-waiting')).toBe(true);
    expect(visibleText(row)).toContain('Waiting for you');
    expect(row.querySelector('[data-spinner]')).toBeNull();
    expect(visibleText(row)).not.toMatch(/\d+m|\d+s/);
  });

  it('runs as before when nothing waits, or when the request is for another call', () => {
    for (const awaiting of [null, 'elsewhere']) {
      const row = line(awaiting);
      expect(row.hasAttribute('data-waiting')).toBe(false);
      expect(visibleText(row)).not.toContain('Waiting for you');
      cleanup();
    }
  });

  it('holds the current step when the request names no call', () => {
    expect(visibleText(line(AWAITING_CURRENT_STEP))).toContain('Waiting for you');
  });

  it('holds a completed ask_user step while its question waits, then resumes after the answer', () => {
    const completed = items.map((item) => ({ ...item, tool: { ...item.tool, status: 'completed' } }));
    const renderLine = (awaiting: string | null) => (
      <AwaitingApprovalContext.Provider value={awaiting}>
        <LineRun kind="group" live items={completed} />
      </AwaitingApprovalContext.Provider>
    );
    const { container, rerender } = render(renderLine(AWAITING_CURRENT_STEP));
    const row = container.querySelector('.agent-line')!;
    expect(visibleText(row)).toContain('Waiting for you');
    expect(row.querySelector('[data-spinner]')).toBeNull();
    expect(visibleText(row)).not.toMatch(/\d+m|\d+s/);
    rerender(renderLine(null));
    act(() => { vi.advanceTimersByTime(400); });
    expect(shownLead(container)).not.toContain('Waiting for you');
  });
});
