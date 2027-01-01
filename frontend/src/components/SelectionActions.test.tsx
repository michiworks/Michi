import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DOCK_ROOM_VAR } from './selectionDockRoom';
import SelectionActions, { dockClearance, measureRange, placeDock, placeTouchPopup, selectionBridge, stickyPlacement, findMessageIdForRange, type SelectionActionsProps } from './SelectionActions';
import type { AgentStatus } from '../services/api';

vi.mock('../hooks/useRuntimeCatalog', () => ({
  useRuntimeCatalog: () => ({
    models: [
      { id: 'astra', label: 'GPT-6.2 Astra', supportedReasoningLevels: ['low', 'high'], defaultReasoning: 'low' },
      { id: 'deep', label: 'GPT-6.2 Deep', supportedReasoningLevels: ['low', 'high'], defaultReasoning: 'high' },
    ],
    providers: [], capabilities: { models: true, reasoning: true, supportedReasoningLevels: ['low', 'high'] },
    loading: false, waiting: false, error: null, retry: vi.fn(),
  }),
}));

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

function rectValues(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

describe('SelectionActions', () => {
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;
  const originalGetClientRects = Range.prototype.getClientRects;

  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: vi.fn(() => rect(40, 50, 160, 40)),
    });
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: vi.fn(() => [
        rect(40, 50, 120, 18),
        rect(40, 72, 160, 18),
      ] as unknown as DOMRectList),
    });
  });

  afterEach(() => {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: originalGetBoundingClientRect,
    });
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: originalGetClientRects,
    });
    window.getSelection()?.removeAllRanges();
    pointerDown('mouse');
    mouseDown(1);
    vi.useRealTimers();
  });

  function ContextHarness(props: Omit<SelectionActionsProps, 'containerRef'>) {
    const ref = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
      if (ref.current) ref.current.getBoundingClientRect = () => rect(0, 0, 400, 300);
    }, []);
    return <div ref={ref}><span>immutable source text</span><SelectionActions {...props} containerRef={ref} /></div>;
  }

  function selectContextSource() {
    act(() => {
      const range = document.createRange();
      range.selectNodeContents(screen.getByText('immutable source text'));
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(80);
    });
  }

  const branchModel: NonNullable<SelectionActionsProps['branchModel']> = {
    binding: { runtime: 'codex', model: 'astra', provider: undefined, reasoning: 'low', source: 'node' },
    agentStatus: { runtime: 'codex', model: 'astra', reasoning: 'low', availableRuntimes: [],
      capabilities: { models: true, reasoning: true, supportedReasoningLevels: ['low', 'high'] } } as unknown as AgentStatus,
  };

  it('shows a branch-local icon button, preserves the draft through the picker, and sends its selection', async () => {
    const onBranch = vi.fn();
    render(<ContextHarness onBranch={onBranch} onComment={vi.fn()} branchModel={branchModel} />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: 'Branch' }));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Keep this draft' } });
    const trigger = screen.getByRole('button', { name: 'Model for this branch · GPT-6.2 Astra · Low' });
    expect(trigger.textContent).toBe('');
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Model settings' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemradio', { name: /GPT-6.2 Deep/ }));
    await act(async () => { vi.advanceTimersByTime(500); });
    expect((input as HTMLTextAreaElement).value).toBe('Keep this draft');
    expect(trigger.textContent).toBe('6.2 Deep');
    expect(trigger.classList.contains('is-changed')).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole('dialog', { name: 'Model settings' })).toBeNull();
    expect(screen.getByRole('textbox')).toBe(input);
    fireEvent.click(screen.getByRole('button', { name: 'Branch' }));
    expect(onBranch).toHaveBeenCalledWith('immutable source text', 'Keep this draft', undefined, expect.any(Range), undefined,
      { runtimeId: 'codex', providerId: undefined, modelId: 'deep', reasoning: 'low' });
  });

  it('Esc closes the picker before the selection popover and leaves an unchanged branch without an override', async () => {
    const onBranch = vi.fn();
    render(<ContextHarness onBranch={onBranch} onComment={vi.fn()} branchModel={branchModel} />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: 'Branch' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'default branch' } });
    fireEvent.click(screen.getByRole('button', { name: /^Model for this branch/ }));
    fireEvent.keyDown(window, { key: 'Escape' });
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(screen.getByRole('textbox')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Branch' }));
    expect(onBranch).toHaveBeenCalledWith('immutable source text', 'default branch', undefined, expect.any(Range));
  });

  it('does not put a branch model button in Comment', () => {
    render(<ContextHarness onBranch={vi.fn()} onComment={vi.fn()} branchModel={branchModel} />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(screen.queryByRole('button', { name: /^Model for this branch/ })).toBeNull();
  });

  it('keeps the phone keyboard field and draft when opening the picker', async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      render(<ContextHarness onBranch={vi.fn()} onComment={vi.fn()} branchModel={branchModel} />);
      selectContextSource();
      pointerDown('touch');
      fireEvent.click(screen.getByRole('button', { name: 'Branch' }));
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'Phone draft' } });
      const trigger = screen.getByRole('button', { name: /^Model for this branch/ });
      expect(getComputedStyle(trigger).width).toBe('40px');
      expect(getComputedStyle(trigger).height).toBe('40px');
      fireEvent.mouseDown(trigger);
      fireEvent.click(trigger);
      expect(document.activeElement).toBe(input);
      expect((input as HTMLTextAreaElement).value).toBe('Phone draft');
      expect(screen.getByRole('dialog', { name: 'Model settings' })).toBeTruthy();
      fireEvent.keyDown(window, { key: 'Escape' });
      await act(async () => { vi.advanceTimersByTime(500); });
      expect(screen.getByRole('textbox')).toBe(input);
      fireEvent.keyDown(window, { key: 'Escape' });
      await act(async () => { vi.advanceTimersByTime(500); });
      expect(screen.queryByRole('textbox')).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    }
  });

  it('measures only the selected text nodes in a long conversation', () => {
    const container = document.createElement('div');
    container.innerHTML = '<p>outside</p>'.repeat(300);
    document.body.append(container);
    container.getBoundingClientRect = () => rect(50, 60, 100, 100);
    const start = container.children[150].firstChild!;
    const end = container.children[151].firstChild!;
    const range = document.createRange();
    range.setStart(start, 2);
    range.setEnd(end, 4);
    const intersects = vi.spyOn(range, 'intersectsNode');
    expect(measureRange(range, container)).toEqual({
      bounds: rectValues(40, 50, 160, 40),
      highlightRects: [
        rectValues(50, 60, 100, 8), rectValues(50, 72, 100, 18),
        rectValues(50, 60, 100, 8), rectValues(50, 72, 100, 18),
      ],
    });
    expect(intersects).toHaveBeenCalledTimes(2);
    container.remove();
  });

  it('preserves element-offset boundaries, skipped text and the empty-rect fallback', () => {
    const container = document.createElement('div');
    container.innerHTML = '<p>before</p><p>selected <b style="user-select:none">skip</b><i>end</i></p><p>after</p>';
    document.body.append(container);
    const range = document.createRange();
    range.setStart(container, 1);
    range.setEnd(container, 2);
    const rects = vi.spyOn(Range.prototype, 'getClientRects');
    rects.mockClear();
    expect(measureRange(range)?.highlightRects).toHaveLength(4);
    expect(rects).toHaveBeenCalledTimes(2);
    expect((rects.mock.contexts as Range[]).map(r => [r.startContainer.textContent, r.startOffset, r.endOffset]))
      .toEqual([['selected ', 0, 9], ['end', 0, 3]]);
    const clip = document.createElement('div');
    clip.getBoundingClientRect = () => rect(800, 800, 20, 20);
    expect(measureRange(range, clip)?.highlightRects).toEqual([rectValues(40, 50, 160, 40)]);
    container.remove();
  });

  it('serializes only the owning pane and waits until settle to measure', () => {
    render(<>{Array.from({ length: 4 }, (_, i) => <ContextHarness key={i} onBranch={vi.fn()} onComment={vi.fn()} />)}</>);
    const selection = window.getSelection()!;
    const stringify = vi.spyOn(selection, 'toString');
    const measure = vi.spyOn(Range.prototype, 'getBoundingClientRect');
    act(() => {
      const range = document.createRange();
      range.selectNodeContents(screen.getAllByText('immutable source text')[0]);
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(stringify).toHaveBeenCalledTimes(1);
    expect(measure).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(80); });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('group', { name: 'Selection actions' })).toHaveLength(1);
    stringify.mockRestore();
  });

  it('coalesces visible selection edits into one frame without resubscribing listeners', () => {
    const capture = vi.fn();
    render(<ContextHarness onBranch={vi.fn()} onComment={vi.fn()} captureSelectionContext={capture} />);
    selectContextSource();
    const measure = vi.spyOn(Range.prototype, 'getBoundingClientRect');
    const subscribe = vi.spyOn(document, 'addEventListener');
    measure.mockClear();
    const selection = window.getSelection()!;
    act(() => {
      for (const end of [5, 7, 12]) {
        const range = document.createRange();
        range.setStart(screen.getByText('immutable source text').firstChild!, 0);
        range.setEnd(range.startContainer, end);
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      }
    });
    expect(measure).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(20); });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenLastCalledWith('immutable so', expect.any(Range));
    expect(subscribe.mock.calls.filter(([type]) => type === 'selectionchange')).toHaveLength(0);
    measure.mockClear();
    vi.mocked(Range.prototype.getBoundingClientRect).mockReturnValueOnce(rect(0, 0, 0, 0));
    act(() => {
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(20);
    });
    expect(screen.getByRole('group', { name: 'Selection actions' })).toBeTruthy();
    expect(capture).toHaveBeenCalledTimes(2);
    subscribe.mockRestore();
  });

  it.each([false, true])('still clips a selection with startOutside=%s', (startOutside) => {
    const capture = vi.fn();
    render(<>
      <span style={{ userSelect: 'none' }}>before pane</span>
      <ContextHarness onBranch={vi.fn()} onComment={vi.fn()} captureSelectionContext={capture} />
      <span style={{ userSelect: 'none' }}>after pane</span>
    </>);
    const source = screen.getByText('immutable source text').firstChild!;
    act(() => {
      const range = document.createRange();
      range.setStart(startOutside ? screen.getByText('before pane').firstChild! : source, 0);
      const end = startOutside ? source : screen.getByText('after pane').firstChild!;
      range.setEnd(end, end.textContent!.length);
      window.getSelection()!.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(80);
    });
    expect(screen.getByRole('group', { name: 'Selection actions' })).toBeTruthy();
    const savedRange = capture.mock.calls[0][1] as Range;
    expect(savedRange.toString()).toBe('immutable source text');
  });

  it('lets the lit passage stand for the quote while composing', () => {
    const onComment = vi.fn();
    render(<ContextHarness onBranch={vi.fn()} onComment={onComment}
      captureSelectionContext={() => ({ source: 'original.md' })}
      getSelectionSourceLabel={context => (context as { source: string }).source}
      renderSelectionContext={() => <span>Send to original thread</span>} />);
    selectContextSource();
    expect(screen.queryByLabelText('Selected passage')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(document.querySelector('.sel-actions-term-highlight-layer[data-tone="comment"]')).toBeTruthy();
    expect(screen.queryByLabelText('Selected passage')).toBeNull();
    const textarea = screen.getByRole('textbox', { name: 'Comment' });
    fireEvent.change(textarea, { target: { value: 'Comment on the original passage' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });
    expect(onComment).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(onComment).toHaveBeenCalledWith('immutable source text', 'Comment on the original passage', expect.any(Range), { source: 'original.md' });
  });

  it('lights a passage that spans blocks, whose selection text has a line break its range text lacks', () => {
    function TwoBlocks() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) ref.current.getBoundingClientRect = () => rect(0, 0, 400, 300);
      }, []);
      return <div ref={ref}><p>first block</p><p>second block</p>
        <SelectionActions containerRef={ref} onBranch={vi.fn()} onComment={vi.fn()} /></div>;
    }
    render(<TwoBlocks />);
    const selection = window.getSelection()!;
    // Chromium serializes a selection across blocks with a line break between
    // them; Range.toString() joins the text nodes with none (jsdom gives both
    // the latter, so the selection's is stubbed to the browser's).
    const toString = vi.spyOn(selection, 'toString').mockReturnValue('first block\nsecond block');
    act(() => {
      const range = document.createRange();
      range.setStart(screen.getByText('first block').firstChild!, 0);
      range.setEnd(screen.getByText('second block').firstChild!, 'second block'.length);
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(80);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(document.querySelector('.sel-actions-term-highlight-layer[data-tone="comment"]')).toBeTruthy();
    expect(screen.queryByLabelText('Selected passage')).toBeNull();
    toString.mockRestore();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  });

  it('shows the passage and its source when nothing on the page is lit for it', () => {
    const props = { onBranch: vi.fn(), onComment: vi.fn(),
      captureSelectionContext: () => ({ source: 'original.md' }),
      getSelectionSourceLabel: (context: unknown) => (context as { source: string }).source,
      selectionDraftKey: 'unlit/file' };
    const first = render(<ContextHarness {...props} />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'kept' } });
    first.unmount();
    // Restored without its range: nothing to light, so the composer quotes it.
    render(<ContextHarness {...props} />);
    expect(document.querySelector('.sel-actions-term-highlight-layer')).toBeNull();
    expect(screen.getByLabelText('Selected passage').textContent).toContain('immutable source text');
    expect(screen.getByLabelText('Selected passage').textContent).toContain('original.md');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  });

  it('words Branch as asking in a new chat where the conversation cannot branch', () => {
    const onBranch = vi.fn();
    render(<ContextHarness onBranch={onBranch} onComment={vi.fn()} branchAs="new-chat" />);
    selectContextSource();
    expect(screen.queryByRole('button', { name: 'Branch' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask in new chat' }));
    expect(screen.queryByText('Branch from selection')).toBeNull();
    // A pointer pick cross-fades: the bar stays as an inert, aria-hidden ghost while it fades out.
    const ghost = screen.getByText('Ask in new chat', { selector: 'button' }).closest('[aria-hidden="true"]');
    expect(ghost?.hasAttribute('inert')).toBe(true);
    const textarea = screen.getByRole('textbox', { name: 'Ask in new chat' });
    fireEvent.change(textarea, { target: { value: 'why this?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Start chat/ }));
    expect(onBranch).toHaveBeenCalledWith('immutable source text', 'why this?', undefined, expect.any(Range));
  });

  it('hands the keyboard to the pane composer when Esc closes its composer', () => {
    function PaneHarness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) ref.current.getBoundingClientRect = () => rect(0, 0, 400, 300);
      }, []);
      return (
        <div className="terminal-pane">
          <div ref={ref}><span>immutable source text</span><SelectionActions containerRef={ref} onBranch={vi.fn()} onComment={vi.fn()} /></div>
          <div className="terminal-composer"><div role="textbox" aria-label="Message" contentEditable suppressContentEditableWarning tabIndex={0} /></div>
        </div>
      );
    }
    render(<PaneHarness />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    const draft = document.querySelector('.sel-actions-popup textarea') as HTMLTextAreaElement;
    draft.focus();
    fireEvent.keyDown(draft, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
  });

  it('captures context once and submits it to the latest callback after props and focus change', () => {
    const token = { snapshot: 'v1', target: 'thread A' };
    const capture = vi.fn(() => token);
    const initialComment = vi.fn();
    const currentComment = vi.fn();
    const props = { onBranch: vi.fn(), onComment: initialComment, captureSelectionContext: capture };
    const { rerender } = render(<ContextHarness {...props} />);
    selectContextSource();
    const newerCapture = vi.fn(() => ({ snapshot: 'v2', target: 'thread B' }));
    rerender(<ContextHarness {...props} onComment={currentComment} captureSelectionContext={newerCapture} />);
    act(() => document.dispatchEvent(new Event('selectionchange')));
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'keep this reply' } });
    rerender(<ContextHarness {...props} onComment={currentComment} captureSelectionContext={newerCapture} />);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(newerCapture).not.toHaveBeenCalled();
    expect(currentComment).toHaveBeenCalledWith('immutable source text', 'keep this reply', expect.any(Range), token);
    expect(initialComment).not.toHaveBeenCalled();
  });

  it.each(['comment', 'branch'] as const)('keeps the %s draft and captured context after rejected submission, then permits explicit replacement', (mode) => {
    const token = { target: 'thread A' };
    const replacement = { target: 'thread C' };
    const callback = vi.fn((..._args: unknown[]) => false);
    const renderContext: SelectionActionsProps['renderSelectionContext'] = (context, replace) => (
      <button onClick={() => replace(replacement)}>Target: {(context as typeof token).target}</button>
    );
    render(<ContextHarness onComment={callback} onBranch={callback}
      captureSelectionContext={() => token} renderSelectionContext={renderContext} />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: mode === 'comment' ? 'Comment' : 'Branch' }));
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'preserve my draft' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('preserve my draft');
    expect(callback.mock.calls[0].at(-1)).toBe(token);
    fireEvent.click(screen.getByRole('button', { name: 'Target: thread A' }));
    expect(screen.getByRole('button', { name: 'Target: thread C' })).toBeTruthy();
    expect(textarea.value).toBe('preserve my draft');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(callback.mock.calls[1].at(-1)).toBe(replacement);
  });

  it('offers Branch and Comment only, and no Quote shortcut', () => {
    render(<ContextHarness onBranch={vi.fn()} onComment={vi.fn()} />);
    selectContextSource();
    const bar = screen.getByRole('group', { name: 'Selection actions' });
    expect([...bar.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual(['Branch', 'Comment']);
    fireEvent.keyDown(window, { key: "'", metaKey: true });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('group', { name: 'Selection actions' })).toBeTruthy();
  });

  it.each(['comment', 'branch'] as const)('restores an opted-in %s draft and its captured context after outside click and remount', async (mode) => {
    const key = `restore-${mode}`;
    const token = { snapshot: { text: 'version one' }, target: 'original thread' };
    const callback = vi.fn();
    const props = { onBranch: callback, onComment: callback,
      captureSelectionContext: vi.fn(() => token), selectionDraftKey: key };
    const first = render(<ContextHarness {...props} />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: mode === 'comment' ? 'Comment' : 'Branch' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'draft before navigation' } });
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: `Resume selection ${mode}` })).toBeTruthy();
    await finishExits();
    // While hidden, selecting another passage must not overwrite the saved draft.
    selectContextSource();
    expect(screen.getByRole('button', { name: `Resume selection ${mode}` })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Resume selection ${mode}` }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('draft before navigation');
    const saved = JSON.parse(sessionStorage.getItem('michi:selection-drafts:v1')!);
    expect(JSON.parse(saved.find(([savedKey]: [string, string]) => savedKey === key)[1])).toMatchObject({
      text: 'immutable source text', prompt: 'draft before navigation', context: token, mode,
    });
    first.unmount();
    const newerCapture = vi.fn(() => ({ snapshot: 'v2', target: 'new thread' }));
    render(<ContextHarness {...props} captureSelectionContext={newerCapture} />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('draft before navigation');
    expect(newerCapture).not.toHaveBeenCalled();
    expect(document.querySelector('.sel-actions-term-highlight-layer')).toBeNull();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    if (mode === 'comment') {
      expect(callback).toHaveBeenCalledWith('immutable source text', 'draft before navigation', undefined, token);
    } else {
      expect(callback).toHaveBeenCalledWith('immutable source text', 'draft before navigation', undefined, undefined, token);
    }
    expect(sessionStorage.getItem('michi:selection-drafts:v1')).not.toContain(key);
  });

  it('isolates persisted drafts by resource key and clears a restored draft on explicit cancel', () => {
    const props = { onBranch: vi.fn(), onComment: vi.fn(), captureSelectionContext: () => ({ target: 'A' }) };
    const initial = render(<ContextHarness {...props} selectionDraftKey="backend-A/file-one" />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'private draft A' } });
    initial.unmount();
    const other = render(<ContextHarness {...props} selectionDraftKey="backend-B/file-one" />);
    expect(screen.queryByRole('textbox')).toBeNull();
    other.unmount();
    const restored = render(<ContextHarness {...props} selectionDraftKey="backend-A/file-one" />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('private draft A');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    restored.unmount();
    render(<ContextHarness {...props} selectionDraftKey="backend-A/file-one" />);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])('keeps the comment draft on the Esc that ends an IME composition (%o)', (ime) => {
    // A key of its own: a draft left under a shared key comes back on the next render.
    render(<ContextHarness onBranch={vi.fn()} onComment={vi.fn()} selectionDraftKey={`ime/${JSON.stringify(ime)}`} />);
    selectContextSource();
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    const draft = screen.getByRole('textbox');
    fireEvent.change(draft, { target: { value: '这里要改' } });
    fireEvent.keyDown(draft, { key: 'Escape', ...ime });
    expect(screen.getByRole('textbox')).toHaveProperty('value', '这里要改');
  });

  it('holds what it stands on from the selection until its words are sent or dropped, a draft put aside included', () => {
    const onHoldChange = vi.fn();
    render(<ContextHarness onBranch={vi.fn()} onComment={vi.fn()} selectionDraftKey="hold/file" onHoldChange={onHoldChange} />);
    expect(onHoldChange.mock.calls).toEqual([[false]]);
    selectContextSource();
    expect(onHoldChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'kept' } });
    act(() => { pointerDown('mouse'); fireEvent.mouseDown(document.body); vi.advanceTimersByTime(400); });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(onHoldChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Resume selection comment' }));
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    act(() => { vi.advanceTimersByTime(400); });
    expect(onHoldChange.mock.calls).toEqual([[false], [true], [false]]);
  });

  it('plays the entrance for a new selection but shows a draft restored with its view settled', () => {
    const props = { onBranch: vi.fn(), onComment: vi.fn(), selectionDraftKey: 'entrance/file' };
    const first = render(<ContextHarness {...props} />);
    selectContextSource();
    const popup = () => document.body.querySelector('.sel-actions-popup') as HTMLElement;
    expect(popup().style.opacity).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'kept' } });
    first.unmount();
    render(<ContextHarness {...props} />);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('kept');
    expect(popup().style.opacity).toBe('1');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  });

  it('keeps the morphing surface round with the current Corner radius', async () => {
    const root = document.documentElement.style;
    root.setProperty('--ui-radius', '6px');
    try {
      render(<ContextHarness onBranch={vi.fn()} onComment={vi.fn()} />);
      selectContextSource();
      const popup = document.body.querySelector('.sel-actions-popup') as HTMLElement;
      expect(popup.style.borderRadius).toBe('6px');
      root.setProperty('--ui-radius', '10px');
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Comment' }), { pointerType: 'mouse' });
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
      expect(popup.querySelector(".sel-actions-term-content[inert][aria-hidden=true]")).toBeTruthy();
      // motion writes a changed style value on its next frame.
      vi.useRealTimers();
      await waitFor(() => expect(popup.style.borderRadius).toBe('10px'));
    } finally {
      root.removeProperty('--ui-radius');
    }
  });

  it('opens a comment composer when the Comment button is clicked and fires onComment on Enter', async () => {
    const onBranch = vi.fn();
    const onComment = vi.fn();

    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) {
          ref.current.getBoundingClientRect = () => rect(0, 0, 400, 300);
        }
      }, []);
      return (
        <div ref={ref}>
          selected source text
          <SelectionActions
            containerRef={ref}
            onBranch={onBranch}
            onComment={onComment}
          />
        </div>
      );
    }

    render(<Harness />);

    const textNode = screen.getByText('selected source text').firstChild!;
    act(() => {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 'selected source text'.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });

    // Advance past the 80ms content-stability debounce
    act(() => { vi.advanceTimersByTime(80); });

    const bar = document.body.querySelector('.sel-actions-popup');
    const commentButton = screen.getByRole('button', { name: /Comment/i });
    fireEvent.mouseDown(commentButton);
    fireEvent.click(commentButton);

    expect(screen.getByRole('textbox', { name: 'Comment' })).toBeTruthy();
    // The composer reshapes the bar's own surface instead of mounting a new
    // one, which would replay the entrance.
    const composer = document.body.querySelector('.sel-actions-popup');
    expect(composer).toBe(bar);
    expect(composer?.classList.contains('sel-actions-term-composer')).toBe(true);

    const textarea = screen.getByRole('textbox', { name: 'Comment' }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'my reply body' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(onComment).toHaveBeenCalledWith('selected source text', 'my reply body', expect.anything());
    expect(onBranch).not.toHaveBeenCalled();
    // It closes after submit: it fades out as a ghost that is no longer a
    // layer (no Esc routing, no focus, hidden from assistive tech), then goes.
    expect(screen.queryByRole('textbox')).toBeNull();
    const ghost = document.body.querySelector('.sel-actions-popup') as HTMLElement;
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(true);
    expect(ghost.hasAttribute('data-escape-layer')).toBe(false);
    await finishExits();
    expect(screen.queryByText('Comment')).toBeNull();
  });

  it('opens the comment composer via ⌘; global hotkey', () => {
    const onBranch = vi.fn();
    const onComment = vi.fn();

    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) {
          ref.current.getBoundingClientRect = () => rect(0, 0, 400, 300);
        }
      }, []);
      return (
        <div ref={ref}>
          hotkey target
          <SelectionActions
            containerRef={ref}
            onBranch={onBranch}
            onComment={onComment}
          />
        </div>
      );
    }

    render(<Harness />);

    const textNode = screen.getByText('hotkey target').firstChild!;
    act(() => {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 'hotkey target'.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });

    // Advance past the 80ms content-stability debounce
    act(() => { vi.advanceTimersByTime(80); });

    act(() => {
      // As a real key press: through document (which records keyboard input) to window.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ';', metaKey: true, bubbles: true }));
    });

    expect(screen.getByRole('textbox', { name: 'Comment' })).toBeTruthy();
  });

  it('fires onBranch when the footer Branch button is clicked in branch mode', async () => {
    const onBranch = vi.fn();
    const onComment = vi.fn();

    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) {
          ref.current.getBoundingClientRect = () => rect(0, 0, 400, 300);
        }
      }, []);
      return (
        <div ref={ref}>
          selected source text
          <SelectionActions
            containerRef={ref}
            onBranch={onBranch}
            onComment={onComment}
          />
        </div>
      );
    }

    render(<Harness />);

    const textNode = screen.getByText('selected source text').firstChild!;
    act(() => {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 'selected source text'.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });

    // Advance past the 80ms content-stability debounce
    act(() => { vi.advanceTimersByTime(80); });

    const branchOpenButton = screen.getByRole('button', { name: /Branch/i });
    fireEvent.mouseDown(branchOpenButton);
    fireEvent.click(branchOpenButton);

    const textarea = screen.getByRole('textbox', { name: 'Branch from selection' }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'why does this work?' } });

    const branchSubmitBtn = screen.getByRole('button', { name: /^Branch/ });
    fireEvent.mouseDown(branchSubmitBtn);
    fireEvent.click(branchSubmitBtn);

    expect(onBranch).toHaveBeenCalledWith('selected source text', 'why does this work?', undefined, expect.anything());
    expect(screen.queryByRole('button', { name: /^Branch/ })).toBeNull();
    await finishExits();
    expect(screen.queryByText('Branch from selection')).toBeNull();
  });

  it('does not re-measure the popup on scroll-driven anchor updates (no per-frame forced layout)', () => {
    // Regression: the popup-size useLayoutEffect used to run with no dep array,
    // so every scroll — which updates the anchor's bounds via a fresh object
    // reference each frame — re-ran getBoundingClientRect on the popup in the
    // commit (layout) phase. With a selection present, scrolling a chat pane
    // therefore forced a synchronous reflow every frame and dropped scrolling
    // off the compositor thread. The popup's *size* only changes with mode /
    // selected text / draft, so scroll must not trigger a remeasure.
    const onBranch = vi.fn();
    const onComment = vi.fn();

    let popupMeasures = 0;

    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) {
          ref.current.getBoundingClientRect = () => rect(0, 0, 400, 300);
        }
      }, []);
      return (
        <div ref={ref}>
          selected source text
          <SelectionActions
            containerRef={ref}
            onBranch={onBranch}
            onComment={onComment}
          />
        </div>
      );
    }

    render(<Harness />);

    const textNode = screen.getByText('selected source text').firstChild!;
    act(() => {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 'selected source text'.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });

    // Advance past the 80ms content-stability debounce
    act(() => { vi.advanceTimersByTime(80); });

    // The bar is now rendered. Instrument the popup's getBoundingClientRect so
    // we can count remeasures triggered purely by scroll.
    const bar = document.body.querySelector('.sel-actions-popup') as HTMLElement;
    expect(bar).toBeTruthy();
    bar.getBoundingClientRect = () => {
      popupMeasures += 1;
      return rect(40, 10, 280, 34);
    };

    // Scroll several times. Each scroll recomputes the anchor (new object), but
    // the popup size hasn't changed, so it must not be remeasured.
    act(() => {
      for (let i = 0; i < 5; i++) {
        window.dispatchEvent(new Event('scroll'));
      }
    });

    expect(popupMeasures).toBe(0);
  });

  it('holds the bar position when a selection edit barely moves it, and follows a real move', () => {
    const onBranch = vi.fn();
    const onComment = vi.fn();

    let lineRects = [rect(300, 200, 120, 18), rect(300, 222, 160, 18)];
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: vi.fn(() => lineRects as unknown as DOMRectList),
    });

    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) {
          ref.current.getBoundingClientRect = () => rect(0, 0, 1000, 600);
        }
      }, []);
      return (
        <div ref={ref}>
          hello world foobar
          <SelectionActions
            containerRef={ref}
            onBranch={onBranch}
            onComment={onComment}
          />
        </div>
      );
    }

    render(<Harness />);
    const textNode = screen.getByText('hello world foobar').firstChild!;

    const select = (end: number) => {
      act(() => {
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, end);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      });
    };

    select(5);
    act(() => { vi.advanceTimersByTime(80); });

    const bar = document.body.querySelector('.sel-actions-popup') as HTMLElement;
    expect(bar).toBeTruthy();
    const settled = { left: bar.style.left, top: bar.style.top };
    // Union 300..460 → centre 380 → left 240; firstVisible.top 200 − 16px gap − 36px bar → top 148.
    // Away from every viewport clamp, so the assertions below are meaningful.
    expect(settled.left).toBe('240px');
    expect(settled.top).toBe('148px');

    // Extending the selection by a short word nudges the union edges a few px
    // (and sub-pixel rect noise nudges the top). The bar must not budge.
    lineRects = [rect(301.4, 201.2, 124, 18), rect(300, 223.1, 165, 18)];
    select(11);
    act(() => { vi.advanceTimersByTime(20); });
    expect(bar.style.left).toBe(settled.left);
    expect(bar.style.top).toBe(settled.top);

    // A real extension — union centre jumps 90px — moves it.
    lineRects = [rect(300, 200, 300, 18), rect(300, 222, 340, 18)];
    select(18);
    act(() => { vi.advanceTimersByTime(20); });
    expect(bar.style.left).toBe('330px');
  });

  it('centres the bar on the selected paragraphs, not on a tool row the selection skips between them', () => {
    // A tool row between two paragraphs is user-select: none, and its
    // screen-reader sentence overflows its clipped box far to the right.
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: vi.fn(function (this: Range) {
        const text = this.startContainer.textContent ?? '';
        if (text.startsWith('Ran')) return [rect(320, 230, 600, 18)] as unknown as DOMRectList;
        return [rect(300, text.startsWith('first') ? 200 : 260, 160, 18)] as unknown as DOMRectList;
      }),
    });
    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) ref.current.getBoundingClientRect = () => rect(0, 0, 1000, 600);
      }, []);
      return (
        <div ref={ref}>
          <p>first paragraph</p>
          <div><span style={{ userSelect: 'none' }}>Ran 16 commands, read 3 files</span></div>
          <p>second paragraph</p>
          <SelectionActions containerRef={ref} onBranch={vi.fn()} onComment={vi.fn()} />
        </div>
      );
    }
    render(<Harness />);
    act(() => {
      const range = document.createRange();
      range.setStart(screen.getByText('first paragraph').firstChild!, 0);
      range.setEnd(screen.getByText('second paragraph').firstChild!, 'second paragraph'.length);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(80);
    });
    // Paragraphs span 300..460 → centre 380 → a 280px bar starts at 240.
    expect((document.body.querySelector('.sel-actions-popup') as HTMLElement).style.left).toBe('240px');
  });

  describe('after a double click', () => {
    let lineRects: DOMRect[];
    const bar = () => document.body.querySelector('.sel-actions-popup') as HTMLElement | null;
    function renderClickSelect() {
      lineRects = [rect(300, 200, 40, 18)];
      Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        value: vi.fn(() => lineRects as unknown as DOMRectList),
      });
      function Harness() {
        const ref = React.useRef<HTMLDivElement>(null);
        React.useEffect(() => {
          if (ref.current) ref.current.getBoundingClientRect = () => rect(0, 0, 1000, 600);
        }, []);
        return (
          <div ref={ref}>
            hello world foobar
            <SelectionActions containerRef={ref} onBranch={vi.fn()} onComment={vi.fn()} />
          </div>
        );
      }
      render(<Harness />);
      const textNode = screen.getByText('hello world foobar').firstChild!;
      return (clicks: number, start: number, end: number) => act(() => {
        mouseDown(clicks);
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, end);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
      });
    }

    it('waits out a third click, so a triple click shows the bar once, on the block', () => {
      const clickSelect = renderClickSelect();
      clickSelect(2, 6, 11);
      act(() => { vi.advanceTimersByTime(150); });
      expect(bar()).toBeNull();

      // Block 300..700 → centre 500 − half the 280px bar → left 360.
      lineRects = [rect(300, 200, 400, 18)];
      clickSelect(3, 0, 18);
      act(() => { vi.advanceTimersByTime(80); });
      expect(bar()?.style.left).toBe('360px');
    });

    it('shows the bar on the word once no third click came', () => {
      const clickSelect = renderClickSelect();
      clickSelect(2, 6, 11);
      act(() => { vi.advanceTimersByTime(299); });
      expect(bar()).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(bar()).not.toBeNull();
    });
  });

  it('follows scroll 1:1 even when the shift is inside the dead-zone', () => {
    // Regression guard: the selection-edit dead-zone must not apply to
    // scroll-driven repositioning, or the bar visibly lags a slow scroll and
    // then snaps once the accumulated delta crosses the threshold.
    const onBranch = vi.fn();
    const onComment = vi.fn();

    let lineRects = [rect(300, 200, 120, 18), rect(300, 222, 160, 18)];
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: vi.fn(() => lineRects as unknown as DOMRectList),
    });

    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) {
          ref.current.getBoundingClientRect = () => rect(0, 0, 1000, 600);
        }
      }, []);
      return (
        <div ref={ref}>
          hello world foobar
          <SelectionActions
            containerRef={ref}
            onBranch={onBranch}
            onComment={onComment}
          />
        </div>
      );
    }

    render(<Harness />);
    const textNode = screen.getByText('hello world foobar').firstChild!;
    act(() => {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 5);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    act(() => { vi.advanceTimersByTime(80); });

    const bar = document.body.querySelector('.sel-actions-popup') as HTMLElement;
    expect(bar.style.top).toBe('148px');

    // Scroll by 3px — under the dead-zone, but the bar is glued to the text.
    lineRects = [rect(300, 197, 120, 18), rect(300, 219, 160, 18)];
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(20);
    });

    expect(bar.style.top).toBe('145px');
  });

  it('docks the bar of a touch selection to the pane edge, clear of the platform edit menu', () => {
    let lineRects = [rect(300, 200, 120, 18), rect(300, 222, 160, 18)];
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: vi.fn(() => lineRects as unknown as DOMRectList),
    });

    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (ref.current) ref.current.getBoundingClientRect = () => rect(0, 0, 1000, 600);
      }, []);
      return (
        <div ref={ref}>
          hello world foobar
          <SelectionActions containerRef={ref} onBranch={vi.fn()} onComment={vi.fn()} />
        </div>
      );
    }

    render(<Harness />);
    const textNode = screen.getByText('hello world foobar').firstChild!;
    const select = (end: number, pointerType: string) => {
      act(() => {
        pointerDown(pointerType);
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, end);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        vi.advanceTimersByTime(80);
      });
    };
    const bar = () => document.body.querySelector('.sel-actions-popup') as HTMLElement;

    // Pane 0..1000 × 0..600, fallback bar 280 × 36, selection 300..460 ×
    // 200..240. The platform menu may open on either side, even with room
    // above, so the bar goes below, beyond the menu's lower slot: 240 + 64.
    select(5, 'touch');
    expect(bar().style.left).toBe('240px');
    expect(bar().style.top).toBe('304px');

    // Near the composer there is no room below: above the selection, beyond
    // the platform menu's slot: 500 − 64 − 36.
    lineRects = [rect(300, 500, 120, 18), rect(300, 522, 160, 18)];
    select(11, 'touch');
    expect(bar().style.top).toBe('400px');

    // Near the top the same rule holds: 70 + 64.
    lineRects = [rect(300, 30, 120, 18), rect(300, 52, 160, 18)];
    select(5, 'touch');
    expect(bar().style.top).toBe('134px');

    // A mouse selection floats above it as before.
    lineRects = [rect(300, 500, 120, 18), rect(300, 522, 160, 18)];
    act(() => { window.getSelection()?.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); });
    expect(bar().getAttribute('aria-hidden')).toBe('true');
    // A selection made while the bar is still leaving brings the same surface back.
    select(11, 'mouse');
    expect(bar().style.top).toBe('448px');
    expect(bar().hasAttribute('aria-hidden')).toBe(false);
    expect(bar().getAttribute('data-escape-layer')).toBe('over');
    expect(document.body.querySelectorAll('.sel-actions-popup')).toHaveLength(1);
  });

  it('bridges a mouse selection to its bar, letting a held button through and the wheel scroll the text', () => {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: vi.fn(() => [rect(300, 200, 120, 18), rect(300, 222, 160, 18)] as unknown as DOMRectList),
    });
    const scrollBy = vi.fn();
    function Harness() {
      const ref = React.useRef<HTMLDivElement>(null);
      React.useEffect(() => {
        if (!ref.current) return;
        ref.current.getBoundingClientRect = () => rect(0, 0, 1000, 600);
        ref.current.scrollBy = scrollBy;
      }, []);
      return (
        <div ref={ref}>
          hello world foobar
          <SelectionActions containerRef={ref} onBranch={vi.fn()} onComment={vi.fn()} />
        </div>
      );
    }
    render(<Harness />);
    const textNode = screen.getByText('hello world foobar').firstChild!;
    const select = (pointerType: string) => act(() => {
      pointerDown(pointerType);
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 11);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(80);
    });
    const bridge = () => document.body.querySelector<HTMLElement>('.sel-actions-term-bridge');

    // Bar 240..520 × 148..184 over a selection 300..460 from y 200.
    select('mouse');
    expect(bridge()?.style.left).toBe('240px');
    expect(bridge()?.style.top).toBe('148px');
    expect(bridge()?.style.height).toBe('52px');
    // The drag that made the selection is still on.
    expect(bridge()?.style.pointerEvents).toBe('none');
    act(() => { document.body.dispatchEvent(new Event('pointerup', { bubbles: true })); });
    expect(bridge()?.style.pointerEvents).toBe('');

    fireEvent.wheel(bridge()!, { deltaY: 120 });
    expect(scrollBy).toHaveBeenCalledWith({ left: 0, top: 120 });
    fireEvent.wheel(document.querySelector('.sel-actions-term-bar')!, { deltaY: -2, deltaMode: 1 });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 0, top: -32 });

    select('touch');
    expect(bridge()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    fireEvent.wheel(document.querySelector('.sel-actions-term-composer')!, { deltaY: 80 });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 0, top: 80 });
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    Object.defineProperties(textarea, { scrollHeight: { value: 200 }, clientHeight: { value: 40 } });
    textarea.style.overflowY = 'auto';
    scrollBy.mockClear();
    fireEvent.wheel(textarea, { deltaY: 80 });
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

describe('selectionBridge', () => {
  const popup = { left: 100, top: 100, right: 380, bottom: 136 };

  it('spans from the popup to a wider selection edge, past the popup’s near corners', () => {
    const points = selectionBridge(popup, [rect(50, 152, 600, 18), rect(50, 174, 300, 18)], true);
    expect(points).toHaveLength(4);
    expect(points).toEqual(expect.arrayContaining([
      { x: 100, y: 100 }, { x: 380, y: 100 }, { x: 650, y: 152 }, { x: 50, y: 152 },
    ]));
  });

  it('narrows from the popup to a shorter selection below it', () => {
    const points = selectionBridge({ left: 100, top: 196, right: 380, bottom: 232 }, [rect(200, 162, 60, 18)], false);
    expect(points).toHaveLength(6);
    expect(points).toEqual(expect.arrayContaining([
      { x: 100, y: 232 }, { x: 380, y: 232 }, { x: 380, y: 196 }, { x: 260, y: 180 }, { x: 200, y: 180 }, { x: 100, y: 196 },
    ]));
  });

  it('has nothing to bridge when the popup meets the selection', () => {
    expect(selectionBridge(popup, [rect(50, 130, 600, 18)], true)).toBeNull();
    expect(selectionBridge(popup, [], true)).toBeNull();
  });
});

describe('SelectionActions on a phone', () => {
  const originalWidth = window.innerWidth;
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;
  const originalGetClientRects = Range.prototype.getClientRects;
  let line = rect(50, 200, 290, 20);
  beforeEach(() => {
    vi.useFakeTimers();
    line = rect(50, 200, 290, 20);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: vi.fn(() => [line] as unknown as DOMRectList),
    });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: vi.fn(() => line),
    });
  });
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: originalGetBoundingClientRect });
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: originalGetClientRects });
    window.getSelection()?.removeAllRanges();
    vi.useRealTimers();
  });

  function Harness({ onBranch = vi.fn(), scrollBy }: { onBranch?: () => void; scrollBy?: (options: ScrollToOptions) => void }) {
    const ref = React.useRef<HTMLDivElement>(null);
    const composerRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
      if (ref.current) ref.current.getBoundingClientRect = () => rect(0, 90, 390, 600);
      if (ref.current && scrollBy) {
        // Scrolled to the end: 400 + 600 = 1000.
        Object.defineProperty(ref.current, 'scrollHeight', { configurable: true, value: 1000 });
        Object.defineProperty(ref.current, 'clientHeight', { configurable: true, value: 600 });
        ref.current.scrollTop = 400;
        ref.current.scrollBy = scrollBy as HTMLElement['scrollBy'];
      }
      if (composerRef.current) composerRef.current.getBoundingClientRect = () => rect(12, 712, 366, 50);
    }, [scrollBy]);
    return (
      <div className="terminal-pane">
        <div ref={ref}>
          hello world foobar
          <SelectionActions containerRef={ref} onBranch={onBranch} onComment={vi.fn()} />
        </div>
        <div ref={composerRef} className="terminal-composer">
          <div role="textbox" aria-label="Message" contentEditable suppressContentEditableWarning tabIndex={0} />
        </div>
      </div>
    );
  }

  const select = (pointerType: string) => {
    const textNode = screen.getByText(/hello world foobar/).firstChild!;
    act(() => {
      pointerDown(pointerType);
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 5);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      vi.advanceTimersByTime(80);
    });
  };
  const bar = () => document.body.querySelector('.sel-actions-popup:not([inert])') as HTMLElement | null;

  it('docks the bar of a touch selection over the composer', async () => {
    render(<Harness />);
    select('touch');
    expect(bar()!.classList.contains('is-dock')).toBe(true);
    expect(bar()!.style.left).toBe('12px');
    expect(bar()!.style.top).toBe('712px');
    expect(bar()!.style.width).toBe('366px');

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull();
    expect(window.getSelection()?.isCollapsed).toBe(true);
    await finishExits();
    expect(bar()).toBeNull();
  });

  it('opens the Branch sheet from the docked bar and branches from its composer row', () => {
    const onBranch = vi.fn();
    document.documentElement.style.setProperty('--ui-radius', '6px');
    try {
      render(<Harness onBranch={onBranch} />);
      select('touch');
      fireEvent.click(screen.getByRole('button', { name: 'Branch' }));
      expect(document.querySelector('.sel-actions-popup.is-dock[inert]')).toBeTruthy();
      expect(bar()!.classList.contains('is-sheet')).toBe(true);
      expect(bar()!.classList.contains('is-dock')).toBe(false);
      // The sheet swaps in place; its corners come from CSS.
      expect(bar()!.style.borderRadius).toBe('');
      // No dialog footer: × closes, and the composer's Send button branches.
      expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeNull();
      const send = screen.getByRole('button', { name: 'Branch' }) as HTMLButtonElement;
      expect(send.classList.contains('t-action-btn')).toBe(true);
      expect(send.disabled).toBe(true);
      fireEvent.change(document.querySelector('.sel-actions-popup textarea')!, { target: { value: 'why did it time out?' } });
      fireEvent.click(send);
      expect(onBranch).toHaveBeenCalledWith('hello', 'why did it time out?', undefined, expect.any(Range));
    } finally {
      document.documentElement.style.removeProperty('--ui-radius');
    }
  });

  // iOS raises the keyboard only for a focus made while it handles the tap,
  // so neither waits a frame.
  it('focuses the Comment sheet\'s input in the tap that opens it', () => {
    render(<Harness />);
    select('touch');
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(document.activeElement).toBe(document.querySelector('.sel-actions-popup textarea'));
  });

  describe('saving a comment', () => {
    afterEach(() => { delete (window as { visualViewport?: unknown }).visualViewport; });
    const saveComment = (submit: 'tap' | 'enter' = 'tap') => {
      render(<Harness />);
      select('touch');
      fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
      fireEvent.change(document.querySelector('.sel-actions-popup textarea')!, { target: { value: 'a note' } });
      if (submit === 'enter') fireEvent.keyDown(screen.getByRole('textbox', { name: 'Comment' }), { key: 'Enter' });
      else fireEvent.click(screen.getByRole('button', { name: 'Save comment' }));
    };

    it('lowers the on-screen keyboard instead of moving it to the composer', () => {
      const viewport = Object.assign(new EventTarget(), { height: window.innerHeight - 300, offsetTop: 0, scale: 1 });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
      saveComment();
      expect(document.activeElement).toBe(document.body);
    });

    it.each(['tap', 'enter'] as const)('ends typing on %s even when the viewport does not report a keyboard', (submit) => {
      const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
      saveComment(submit);
      expect(document.activeElement).toBe(document.body);
    });

    it('ends typing when visualViewport is unavailable', () => {
      saveComment();
      expect(document.activeElement).toBe(document.body);
    });
  });

  it('keeps a mouse selection beside the text', () => {
    render(<Harness />);
    select('mouse');
    expect(bar()!.classList.contains('is-dock')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Clear selection' })).toBeNull();
  });

  it('scrolls a selection on the last lines up clear of the docked bar, adding room at the end', () => {
    // Last line ends at 690; the platform menu below it needs up to 754,
    // the docked bar starts at 712: 42px.
    line = rect(50, 670, 290, 20);
    const scrollBy = vi.fn();
    const { container } = render(<Harness scrollBy={scrollBy} />);
    const scroller = container.firstElementChild!.firstElementChild as HTMLElement;
    select('touch');
    expect(scrollBy).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(350); });
    expect(scrollBy).toHaveBeenCalledWith({ top: 42, behavior: 'smooth' });
    expect(scroller.style.getPropertyValue(DOCK_ROOM_VAR)).toBe('42px');

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(scroller.style.getPropertyValue(DOCK_ROOM_VAR)).toBe('');
  });

  it('jumps instead of smooth-scrolling for the docked bar when motion is reduced', () => {
    line = rect(50, 670, 290, 20);
    const scrollBy = vi.fn();
    document.documentElement.dataset.reduceMotion = 'on';
    try {
      render(<Harness scrollBy={scrollBy} />);
      select('touch');
      act(() => { vi.advanceTimersByTime(350); });
      expect(scrollBy).toHaveBeenCalledWith({ top: 42, behavior: 'auto' });
    } finally {
      delete document.documentElement.dataset.reduceMotion;
    }
  });

  it('does not scroll a selection already clear of the docked bar', () => {
    const scrollBy = vi.fn();
    render(<Harness scrollBy={scrollBy} />);
    select('touch');
    act(() => { vi.advanceTimersByTime(350); });
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

describe('dockClearance', () => {
  it('leaves a selection alone when lifting it would push its first line out of view', () => {
    expect(dockClearance([rect(50, 100, 290, 20), rect(50, 670, 290, 20)], 712, 90)).toBe(0);
  });
});

describe('placeDock', () => {
  it('fills one composer row along its bottom edge', () => {
    expect(placeDock({ left: 12, bottom: 762, width: 366, height: 50 }))
      .toEqual({ left: 12, top: 712, width: 366, height: 50 });
    // A tall composer keeps the top of its draft visible.
    expect(placeDock({ left: 12, bottom: 762, width: 366, height: 140 }).top).toBe(706);
    // A short one still gets a touch-sized bar.
    expect(placeDock({ left: 12, bottom: 762, width: 366, height: 30 }).height).toBe(44);
  });
});

function mouseDown(clicks: number) {
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: clicks }));
}

function pointerDown(pointerType: string) {
  const event = new Event('pointerdown', { bubbles: true });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  document.body.dispatchEvent(event);
}

/**
 * A closed popup fades out as a ghost first; let that exit finish. motion
 * drives exits from the real animation frame, which fake timers don't reach.
 */
async function finishExits() {
  vi.useRealTimers();
  await waitFor(() => expect(document.body.querySelector('.sel-actions-popup[aria-hidden]')).toBeNull());
  vi.useFakeTimers();
}

describe('placeTouchPopup', () => {
  // Bar 280 × 40, composer top at 700, so the bar's bottom stays ≤ 692.
  const pane = { left: 0, top: 100, right: 390, bottom: 800, width: 390, height: 700 };
  const line = (top: number) => rect(50, top, 290, 20);

  it('docks above the composer when the selection fills the pane', () => {
    expect(placeTouchPopup(pane, [line(130), line(640)], 700, 280, 40))
      .toEqual({ left: 55, top: 652, above: false });
  });

  it('stays inside the pane horizontally', () => {
    expect(placeTouchPopup(pane, [rect(300, 300, 80, 20)], 700, 280, 40).left).toBe(102);
  });
});

describe('findMessageIdForRange', () => {
  it('returns innermost data-msg-id when nested', () => {
    const outer = document.createElement('div');
    outer.dataset.msgId = 'outer';
    const inner = document.createElement('div');
    inner.dataset.msgId = 'inner';
    const text = document.createTextNode('x');
    inner.appendChild(text);
    outer.appendChild(inner);
    document.body.appendChild(outer);

    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    expect(findMessageIdForRange(range)).toBe('inner');

    document.body.removeChild(outer);
  });
});

describe('stickyPlacement', () => {
  const at = (left: number, top: number, above = true) => ({ left, top, above });

  it('always honours an above/below flip regardless of distance', () => {
    const prev = at(300, 350, true);
    const flipped = at(302, 351, false);
    expect(stickyPlacement(flipped, prev)).toEqual(flipped);
  });
});
