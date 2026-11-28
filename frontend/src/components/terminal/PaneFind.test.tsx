import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import React, { useRef } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import PaneFind from './PaneFind';
import { MessageBlock } from './MessageBlock';
import { FindQueryContext, usePaneFindFolds } from './findFolds';
import type { AssistantBlock, ChatMessage, ToolCallState } from '../../state/chatTypes';
import { MetaChatDecorationsContext } from '../../state/metaChat/metaChatDecorations';

const flashed = vi.hoisted(() => [] as Range[]);
vi.mock('./paneFindMatches', async (importOriginal) => ({
  ...await importOriginal<typeof import('./paneFindMatches')>(),
  flashMatchOverlay: (range: Range) => { flashed.push(range); return () => {}; },
}));

// jsdom has Range and TreeWalker but no CSS Custom Highlight API or scrolling.
class FakeHighlight {
  readonly ranges: Range[];
  constructor(...ranges: Range[]) { this.ranges = ranges; }
}
const highlights = new Map<string, FakeHighlight>();
const scrolled: Element[] = [];
const painted = () => highlights.get('pane-find')?.ranges ?? [];

const message = (id: string, role: 'user' | 'assistant', text: string): ChatMessage =>
  ({ id, role, text, toolCalls: [], streaming: false }) as ChatMessage;

function Frame({ m }: { m: ChatMessage }) {
  return (
    <div data-msg-id={m.id}>
      <MessageBlock
        m={m} index={0} isDark={false} copyText={() => ''} onRetry={() => {}} showThoughts={false}
        density="comfortable" usageInfo={m.role === 'assistant' ? { durationMs: 1_000, totalTokens: 1_200 } : undefined}
      />
    </div>
  );
}

function Pane({ messages, open = true, before, children, onVisitMatch }: {
  messages: ChatMessage[]; open?: boolean; before?: React.ReactNode; children?: React.ReactNode;
  onVisitMatch?: (range: Range) => () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  return (
    <>
      {before}
      <div ref={rootRef}>{messages.map((m) => <Frame key={m.id} m={m} />)}{children}</div>
      <PaneFind open={open} rootRef={rootRef} onClose={() => {}} onVisitMatch={onVisitMatch} />
    </>
  );
}

/** TPane's wiring: the transcript's shut blocks mount what may hold the query. */
function FoldPane({ messages, open = true }: { messages: ChatMessage[]; open?: boolean }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const folds = usePaneFindFolds(open);
  return (
    <>
      <div ref={rootRef}>
        <FindQueryContext.Provider value={folds.query}>{messages.map((m) => <Frame key={m.id} m={m} />)}</FindQueryContext.Provider>
      </div>
      <PaneFind open={open} rootRef={rootRef} onClose={() => {}} onSearch={folds.onSearch} searched={folds.searched} />
    </>
  );
}

const bash = (id: string, output: string): ToolCallState => ({
  id, title: 'Bash', kind: 'bash', status: 'completed', startedAt: 1_000, endedAt: 2_000,
  inputJson: JSON.stringify({ command: `git ${id}` }), output,
});
/** `after`: the answer text before it, which places it. */
const toolBlock = (tool: ToolCallState, after = ''): AssistantBlock =>
  ({ id: `b-${tool.id}`, kind: 'tool', toolCallId: tool.id, section: 'answer', rawOffset: after.length });
const turn = (id: string, blocks: AssistantBlock[], toolCalls: ToolCallState[], streaming = false): ChatMessage =>
  ({ id, role: 'assistant', text: '', toolCalls, blocks, streaming }) as ChatMessage;
const answerBlock = (id: string, rawText: string): AssistantBlock => ({ id, kind: 'answer', rawText });

const isShut = (range: Range) => !!range.startContainer.parentElement?.closest('[hidden]');
const stepRow = (command: string) => [...document.querySelectorAll<HTMLButtonElement>('button.agent-line--step')]
  .find((row) => row.textContent?.includes(command))!;
const groupRow = () => document.querySelector<HTMLButtonElement>('button[data-toolgroup-header]')!;

const input = () => screen.getByPlaceholderText(/find in pane/i);
const counter = () => document.querySelector('.t-pane-find-counter')?.textContent;
async function search(query: string) {
  fireEvent.change(input(), { target: { value: query } });
  await act(async () => { await vi.advanceTimersByTimeAsync(120); });
}

const question = message('m1', 'user', 'how does michi store turns?');
const answer = message('m2', 'assistant', 'Michi stores turns in SQLite');

describe('PaneFind', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { highlights });
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    highlights.clear();
    scrolled.length = 0;
    flashed.length = 0;
  });

  it('returns null when open is false', () => {
    const { container } = render(<PaneFind open={false} rootRef={{ current: null }} onClose={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('counts the hits it paints: what was said, not the speaker label or the time and usage row', async () => {
    // Pane answers carry no speaker line; the Meta agent window still labels its replies.
    render(
      <MetaChatDecorationsContext.Provider value={{ assistantLabel: '> michi' }}>
        <Pane messages={[question, answer]} />
      </MetaChatDecorationsContext.Provider>,
    );
    expect(document.body.textContent).toContain('> michi');
    await search('michi');
    expect(counter()).toBe('1 / 2');
    expect(painted().map((range) => range.startContainer.textContent)).toEqual([question.text, answer.text]);

    await search('tokens');
    expect(counter()).toBe('0 / 0');
    expect(painted()).toEqual([]);
  });

  it('skips text that is never shown: a diagram\'s stylesheet, the MathML copy of math, screen-reader text', async () => {
    // What a Mermaid diagram injects (mermaid puts its theme CSS in the SVG),
    // what rehype-katex renders (htmlAndMathml) and a visually hidden label.
    const shown = '<p>Each node has a label.</p>'
      + '<svg><style>#m .node rect{fill:#eee} #m .node .label{color:#333}</style><g><text>Start node</text></g></svg>'
      + '<span class="katex"><span class="katex-mathml"><math><annotation encoding="application/x-tex">node</annotation></math></span>'
      + '<span class="katex-html" aria-hidden="true">node</span></span>'
      + '<span class="sr-only">Show node label</span>';
    render(<Pane messages={[]}><div data-msg-id="m3" dangerouslySetInnerHTML={{ __html: shown }} /></Pane>);
    await search('node');
    expect(counter()).toBe('1 / 3');
    expect(painted().map((range) => range.startContainer.parentElement!.localName)).toEqual(['p', 'text', 'span']);
    expect(painted().every((range) => !range.startContainer.parentElement!.closest('style, .katex-mathml, .sr-only'))).toBe(true);

    await search('label');
    expect(counter()).toBe('1 / 1');
  });

  it('moves through the painted hits on Enter, scrolling to and flashing each', async () => {
    render(<Pane messages={[question, answer]} />);
    await search('michi');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(counter()).toBe('2 / 2');
    expect(flashed.at(-1)).toBe(painted()[1]);
    expect(flashed.at(-1)!.toString()).toBe('Michi');
    expect(scrolled.at(-1)!.textContent).toBe(answer.text);

    fireEvent.keyDown(input(), { key: 'Enter' }); // wraps
    expect(counter()).toBe('1 / 2');
    expect(flashed.at(-1)).toBe(painted()[0]);

    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
    expect(flashed.at(-1)).toBe(painted()[1]);
  });

  it('jumps to a hit instead of scrolling smoothly under Reduce motion', async () => {
    const behaviors: (ScrollBehavior | undefined)[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(options?: boolean | ScrollIntoViewOptions) {
      behaviors.push(typeof options === 'object' ? options.behavior : undefined);
    };
    render(<Pane messages={[question, answer]} />);
    await search('michi');
    fireEvent.keyDown(input(), { key: 'Enter' });
    document.documentElement.dataset.reduceMotion = 'on';
    try {
      fireEvent.keyDown(input(), { key: 'Enter' });
    } finally {
      delete document.documentElement.dataset.reduceMotion;
    }
    expect(behaviors.slice(-2)).toEqual(['smooth', 'auto']);
  });

  it('hands a visited hit to the pane that holds the view, and lets the previous one go', async () => {
    const release = vi.fn();
    const onVisitMatch = vi.fn((_range: Range) => release);
    render(<Pane messages={[question, answer]} onVisitMatch={onVisitMatch} />);
    await search('michi');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onVisitMatch).toHaveBeenLastCalledWith(painted()[1]);
    expect(scrolled).toEqual([]);
    expect(flashed).toEqual([]);

    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(release).toHaveBeenCalledTimes(1);
    expect(onVisitMatch).toHaveBeenLastCalledWith(painted()[0]);
  });

  it('finds only its own pane, whatever another pane shows that mentions this one', async () => {
    const elsewhere = (
      <div data-node-id="n1">
        <span data-node-id="n1">@michi notes</span>
        <div data-msg-id="other">michi in another pane</div>
      </div>
    );
    render(<Pane messages={[question, answer]} before={elsewhere} />);
    await search('michi');
    expect(counter()).toBe('1 / 2');
    expect(painted()).toHaveLength(2);
    expect(painted().every((range) => !range.startContainer.textContent?.includes('another pane'))).toBe(true);
  });

  it('keeps up with a streaming reply and keeps its place', async () => {
    const view = render(<Pane messages={[question, answer]} />);
    await search('michi');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(counter()).toBe('2 / 2');

    view.rerender(<Pane messages={[question, { ...answer, text: `${answer.text}, one row per michi turn` }]} />);
    // The new text appears over a few frames.
    await waitFor(() => expect(counter()).toBe('2 / 3'));
    expect(painted()).toHaveLength(3);
    expect(painted().every((range) => range.startContainer.isConnected)).toBe(true);
  });

  it('counts a hit inside a shut tool call, mounting only the bodies that hold the query', async () => {
    const tools = [bash('t1', 'nothing here'), bash('t2', 'src/HoverBar.tsx')];
    const said = 'Looking for the HoverBar.';
    const m = turn('a1', [answerBlock('p', said), ...tools.map((tool) => toolBlock(tool, said))], tools);
    render(<FoldPane messages={[m]} />);
    expect(groupRow().getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.agent-line-steps')).toBeNull();

    await search('HoverBar');
    expect(counter()).toBe('1 / 2');
    expect(painted().map(isShut)).toEqual([false, true]);
    // The group's steps and the one payload with the hit, never the other call's.
    expect(document.querySelectorAll('.agent-line-payload')).toHaveLength(1);
    expect(groupRow().getAttribute('aria-expanded')).toBe('false');

    await search('zzz');
    expect(counter()).toBe('0 / 0');
    expect(document.querySelector('.agent-line-steps')).toBeNull();
  });

  it('opens the shut blocks around a hit it visits, flashes it, and leaves them open after closing', async () => {
    const tools = [bash('t1', 'nothing here'), bash('t2', 'src/HoverBar.tsx')];
    const said = 'Looking for the HoverBar.';
    const m = turn('a1', [answerBlock('p', said), ...tools.map((tool) => toolBlock(tool, said))], tools);
    const view = render(<FoldPane messages={[m]} />);
    await search('hoverbar');
    fireEvent.keyDown(input(), { key: 'Enter' });

    expect(counter()).toBe('2 / 2');
    const visited = flashed.at(-1)!;
    expect(visited.toString()).toBe('HoverBar');
    expect(visited.startContainer.isConnected).toBe(true);
    expect(isShut(visited)).toBe(false);
    expect(scrolled.at(-1)!.textContent).toBe('src/HoverBar.tsx');
    expect(groupRow().getAttribute('aria-expanded')).toBe('true');
    expect(stepRow('git t2').getAttribute('aria-expanded')).toBe('true');
    expect(stepRow('git t1').getAttribute('aria-expanded')).toBe('false');
    expect(painted()).toHaveLength(2);

    view.rerender(<FoldPane messages={[m]} open={false} />);
    expect(groupRow().getAttribute('aria-expanded')).toBe('true');
    expect(stepRow('git t2').getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain('src/HoverBar.tsx');
  });

  it('reaches a hit nested in a shut step, in a shut group, in a finished turn\'s work fold', async () => {
    const tools = [bash('t1', 'clean'), bash('t2', 'src/HoverBar.tsx'), bash('t3', 'merged')];
    const m = turn('a2', [
      toolBlock(tools[0]), toolBlock(tools[1]),
      answerBlock('n', 'Both checks passed.'),
      toolBlock(tools[2], 'Both checks passed.'),
      answerBlock('f', 'Moved the HoverBar into the row.'),
    ], tools);
    render(<FoldPane messages={[m]} />);
    const work = screen.getByRole('button', { name: /Worked for/ });
    expect(work.getAttribute('aria-expanded')).toBe('false');

    await search('hoverbar');
    // Document order: the folded work comes before the final answer.
    expect(counter()).toBe('1 / 2');
    expect(painted().map(isShut)).toEqual([true, false]);

    fireEvent.keyDown(input(), { key: 'Enter' }); // the answer
    expect(isShut(flashed.at(-1)!)).toBe(false);
    expect(work.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(input(), { key: 'Enter' }); // wraps to the folded one
    expect(counter()).toBe('1 / 2');
    expect(flashed.at(-1)!.toString()).toBe('HoverBar');
    expect(isShut(flashed.at(-1)!)).toBe(false);
    expect(work.getAttribute('aria-expanded')).toBe('true');
    expect(groupRow().getAttribute('aria-expanded')).toBe('true');
    expect(stepRow('git t2').getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps its place in shut blocks while a reply streams more calls into them', async () => {
    const tools = [bash('t1', 'src/HoverBar.tsx'), bash('t2', 'src/HoverBar.css')];
    const live = (calls: ToolCallState[]) => turn('a3', calls.map((call) => toolBlock(call)), calls, true);
    const view = render(<FoldPane messages={[live(tools)]} />);
    await search('hoverbar');
    expect(counter()).toBe('1 / 2');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(counter()).toBe('2 / 2');
    const visited = flashed.at(-1)!;

    view.rerender(<FoldPane messages={[live([...tools, bash('t3', 'src/HoverBar.test.tsx')])]} />);
    await waitFor(() => expect(counter()).toBe('2 / 3'));
    expect(painted().map(isShut)).toEqual([true, false, true]);
    expect(visited.startContainer.isConnected).toBe(true);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(counter()).toBe('3 / 3');
    expect(stepRow('git t3').getAttribute('aria-expanded')).toBe('true');
  });

  it('opens a shut disclosure that renders its body anew, at once, on the hit it visits', async () => {
    // A multi-model plan's result: one line whose Show opens the body (Reveal).
    const result = {
      ...message('u2', 'user', '### Codex (Fork)\nMove the HoverBar into the row.'),
      threadMessage: { fromNodeId: 'caller', fromTitle: 'Memory timing', hop: 2, plan: { runId: 'wfr_1', step: 'synthesis', branches: 3 } },
    } as ChatMessage;
    render(<FoldPane messages={[result]} />);
    const show = screen.getByRole('button', { name: 'Show' });
    await search('hoverbar');
    expect(counter()).toBe('1 / 1');
    expect(painted().map(isShut)).toEqual([true]);

    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(show.textContent).toBe('Hide');
    const visited = flashed.at(-1)!;
    expect(visited.toString()).toBe('HoverBar');
    expect(visited.startContainer.isConnected).toBe(true);
    expect(isShut(visited)).toBe(false);
    // Settled, not tweened open from 1px.
    const body = visited.startContainer.parentElement!.closest<HTMLElement>('[data-reveal="disclosure"]')!;
    expect(body.style.height).not.toBe('1px');
    expect(painted()).toEqual([visited]);
  });

  it('opens a long message whose clamp hides the hit it visits, not one whose hit shows', async () => {
    const text = `HoverBar first. HoverBar second. ${'filler '.repeat(60)}HoverBar last.`;
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 180 } as DOMRect);
    // jsdom lays nothing out: the last hit sits under the clamp.
    const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
    Range.prototype.getBoundingClientRect = function getBoundingClientRect(this: Range) {
      return { top: 0, bottom: this.startOffset > 100 ? 300 : 20 } as DOMRect;
    };
    try {
      render(<Pane messages={[message('u1', 'user', text)]} />);
      const toggle = screen.getByRole('button', { name: 'Show more' });
      await search('hoverbar');
      expect(counter()).toBe('1 / 3');
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(counter()).toBe('3 / 3');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    } finally {
      height.mockRestore();
      width.mockRestore();
      box.mockRestore();
      if (rangeRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect);
      else delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    }
  });

  it('clears its highlight when closed', async () => {
    const view = render(<Pane messages={[question, answer]} />);
    await search('michi');
    expect(painted()).toHaveLength(2);
    view.rerender(<Pane messages={[question, answer]} open={false} />);
    expect(highlights.has('pane-find')).toBe(false);
  });

  it('Escape calls onClose', () => {
    const onClose = vi.fn();
    render(<PaneFind open rootRef={{ current: null }} onClose={onClose} />);
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])('stays open on the Esc that ends an IME composition (%o)', (ime) => {
    const onClose = vi.fn();
    render(<PaneFind open rootRef={{ current: null }} onClose={onClose} />);
    fireEvent.keyDown(input(), { key: 'Escape', ...ime });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows that older messages are still being read, or are not searched yet and can be', () => {
    const onLoadOlder = vi.fn();
    const { rerender } = render(<PaneFind open rootRef={{ current: null }} onClose={vi.fn()} olderHistory="reading" onLoadOlder={onLoadOlder} />);
    expect(screen.getByText('…')).toBeTruthy();
    rerender(<PaneFind open rootRef={{ current: null }} onClose={vi.fn()} olderHistory="more" onLoadOlder={onLoadOlder} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search older' }));
    expect(onLoadOlder).toHaveBeenCalled();
  });
});
