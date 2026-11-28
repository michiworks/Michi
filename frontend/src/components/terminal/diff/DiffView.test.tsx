import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDiffLine, ReviewFileDiff } from 'michi-shared';
import { PrefsProvider, useDiffViewPrefs } from '../../../state/prefs';
import { DiffView, LARGE_DIFF_CHANGED_LINES, type DiffLineSelection } from './DiffView';
import { DiffViewControls } from './DiffViewControls';

// Tokens arrive a tick after the plain first paint, one token per word or run of other characters.
vi.mock('../../shikiCodePlugin', () => ({
  createCodePlugin: () => ({ highlight: () => null }),
  cachedHighlight: () => undefined,
  highlightInSlices: (code: string, _language: string, _themes: unknown, onLines: (lines: unknown[]) => void) => {
    const timer = setTimeout(() => onLines(code.split('\n').map((line) => (line.match(/\w+|\W+/g) ?? []).map((content) => ({ content, htmlStyle: { color: 'var(--term-accent-text)' } })))), 0);
    return () => clearTimeout(timer);
  },
}));
const api = vi.hoisted(() => ({ fetchPrefs: vi.fn(), savePrefs: vi.fn(async () => true) }));
vi.mock('../../../services/api', () => api);

beforeEach(() => {
  localStorage.clear();
  api.fetchPrefs.mockResolvedValue(null);
});
afterEach(cleanup);

/** A whole 20-line file where line 10 changed. */
function file(path = 'src/timeout.ts'): ReviewFileDiff {
  const lines: ReviewDiffLine[] = [];
  for (let i = 1; i <= 20; i++) {
    if (i === 10) {
      lines.push({ t: '-', o: 10, s: 'const timeout = 30000;' });
      lines.push({ t: '+', n: 10, s: 'const timeout = 15000;' });
    } else lines.push({ t: ' ', o: i, n: i, s: i === 2 ? 'export function start() {' : `  line ${i}` });
  }
  return { path, lines, fullContext: true };
}

const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.diff-view__row')];
const text = (row: HTMLElement) => row.querySelector('.diff-view__code')?.textContent?.trim();

describe('DiffView', () => {
  it('marks the first row of each change run, in either layout', () => {
    const diff = file();
    diff.lines.splice(15, 1, { t: '+', n: 16, s: 'added' });
    const { container, rerender } = render(<DiffView diff={diff} layout="unified" wrap={false} ignoreWhitespace={false} />);
    const starts = () => rows(container).filter((row) => row.dataset.changeStart !== undefined).map(text);
    expect(starts()).toEqual(['const timeout = 30000;', 'added']);
    rerender(<DiffView diff={diff} layout="split" wrap={false} ignoreWhitespace={false} />);
    expect(rows(container).filter((row) => row.dataset.changeStart !== undefined)).toHaveLength(2);
  });

  it('shows changes with three lines of context, plain first and then coloured', async () => {
    const { container } = render(<DiffView diff={file()} layout="unified" wrap={false} ignoreWhitespace={false} />);
    const shown = rows(container);
    expect(shown.map(text)).toEqual(['line 7', 'line 8', 'line 9', 'const timeout = 30000;', 'const timeout = 15000;', 'line 11', 'line 12', 'line 13']);
    expect(shown[3].dataset.kind).toBe('del');
    expect(shown[3].querySelector('.diff-view__sign')?.textContent).toBe('−');
    expect(shown[4].querySelector('.diff-view__sign')?.textContent).toBe('+');
    expect([...shown[4].querySelectorAll('.diff-view__ln')].map((cell) => cell.textContent)).toEqual(['', '10']);
    expect(container.querySelector('.michi-code-token')).toBeNull();
    await waitFor(() => expect(container.querySelector('.michi-code-token')).not.toBeNull());
    // The text is unchanged by the colours.
    expect(rows(container).map(text)[3]).toBe('const timeout = 30000;');
  });

  it('marks the changed words of a paired line over their syntax colours', async () => {
    const { container } = render(<DiffView diff={file()} layout="unified" />);
    const marks = () => [...container.querySelectorAll('.diff-view__mark')].map((mark) => mark.textContent);
    expect(marks()).toEqual(['30000', '15000']);
    await waitFor(() => expect(container.querySelector('.diff-view__mark .michi-code-token')).not.toBeNull());
    expect(marks()).toEqual(['30000', '15000']);
  });

  it('folds unchanged stretches behind gaps named by their scope, which open on a click', () => {
    const { container } = render(<DiffView diff={file()} layout="unified" />);
    const gaps = [...container.querySelectorAll<HTMLElement>('.diff-view__gap')];
    expect(gaps.map((gap) => gap.dataset.position)).toEqual(['top', 'bottom']);
    expect(gaps[0].querySelector('.diff-view__scope')?.textContent).toBe('export function start() {');
    fireEvent.click(screen.getByRole('button', { name: 'Show 6 lines' }));
    expect(rows(container).map(text).slice(0, 3)).toEqual(['line 1', 'export function start() {', 'line 3']);
    expect(container.querySelectorAll('.diff-view__gap')).toHaveLength(1);
  });

  it('lays the sides out in split, a paired line opposite the line it became', () => {
    const { container } = render(<DiffView diff={file()} layout="split" />);
    const changedRow = rows(container).find((row) => row.dataset.kind === 'chg')!;
    const halves = [...changedRow.querySelectorAll('.diff-view__half')].map((half) => half.textContent);
    expect(halves).toEqual(['const timeout = 30000;', 'const timeout = 15000;']);
    const context = rows(container).find((row) => row.dataset.kind === 'ctx')!;
    expect(context.dataset.anchors).toBe('o7 n7');
  });

  it('reports a line clicked by its number and a range shift-clicked from it, on that line’s side', () => {
    const onSelectLines = vi.fn<(selection: DiffLineSelection) => void>();
    const { container } = render(<DiffView diff={file()} layout="unified" onSelectLines={onSelectLines} />);
    fireEvent.click(screen.getByRole('button', { name: 'Line 11' }));
    fireEvent.click(screen.getByRole('button', { name: 'Line 13' }), { shiftKey: true });
    expect(onSelectLines.mock.calls.map(([selection]) => selection)).toEqual([
      { side: 'new', from: 11, to: 11 },
      { side: 'new', from: 11, to: 13 },
    ]);
    expect(rows(container).filter((row) => row.dataset.selected !== undefined).map(text)).toEqual(['line 11', 'line 12', 'line 13']);
    // A removed line is picked on the old side; a shift-click from another side starts again.
    fireEvent.click(screen.getByRole('button', { name: 'Old line 10' }), { shiftKey: true });
    expect(onSelectLines).toHaveBeenLastCalledWith({ side: 'old', from: 10, to: 10 });
  });

  it('places a thread under its line and keeps that line out of any fold', () => {
    const renderAfterLine = (key: string) => (key === 'n2' ? <div>thread on line 2</div> : null);
    const { container } = render(<DiffView diff={file()} layout="unified" anchors={['n2']} renderAfterLine={renderAfterLine} />);
    const slot = container.querySelector<HTMLElement>('.diff-view__slot')!;
    expect(slot.textContent).toBe('thread on line 2');
    expect(slot.dataset.anchor).toBe('n2');
    expect(slot.previousElementSibling?.getAttribute('data-anchors')).toBe('o2 n2');
    expect(container.querySelectorAll('.diff-view__slot')).toHaveLength(1);
  });

  it('holds a large diff and a generated file behind Load diff, unless a thread is on them', () => {
    const big: ReviewFileDiff = {
      path: 'package-lock.json',
      fullContext: false,
      lines: Array.from({ length: LARGE_DIFF_CHANGED_LINES + 1 }, (_, i): ReviewDiffLine => ({ t: '+', n: i + 1, s: `"line": ${i}` })),
    };
    const { container, rerender } = render(<DiffView diff={big} />);
    expect(rows(container)).toHaveLength(0);
    expect(container.querySelector('.diff-view__stat')?.textContent).toBe(`+${LARGE_DIFF_CHANGED_LINES + 1} −0`);
    fireEvent.click(screen.getByRole('button', { name: 'Load diff' }));
    expect(rows(container).length).toBeGreaterThan(0);

    const small = file('dist/bundle.js');
    rerender(<DiffView diff={small} generated />);
    expect(screen.getByText('Generated')).toBeTruthy();
    expect(rows(container)).toHaveLength(0);
    rerender(<DiffView diff={small} generated anchors={['n10']} />);
    expect(rows(container).length).toBeGreaterThan(0);
  });

  it('renders only the rows near the viewport of a long diff, and every pinned one', () => {
    const lines = Array.from({ length: 2000 }, (_, i): ReviewDiffLine => ({ t: '-', o: i + 1, s: `old ${i + 1}` }));
    // The anchor also lets the diff past Load diff.
    const { container } = render(<DiffView diff={{ path: 'big.txt', lines, fullContext: false }} anchors={['o1990']} />);
    const chunks = [...container.querySelectorAll<HTMLElement>('[data-diff-chunk]')];
    expect(chunks).toHaveLength(20);
    expect(chunks.filter((chunk) => chunk.dataset.rendered !== undefined).map((chunk) => chunk.dataset.diffChunk)).toEqual(['0', '1', '19']);
    expect(rows(container)).toHaveLength(300);
    expect(chunks[5].style.height).not.toBe('');
  });

  it('renders file text as text, never as markup', () => {
    const diff: ReviewFileDiff = { path: 'x.html', fullContext: true, lines: [{ t: '+', n: 1, s: '<img src=x onerror="alert(1)"><script>alert(2)</script>' }] };
    const { container } = render(<DiffView diff={diff} />);
    expect(container.querySelector('img, script')).toBeNull();
    expect(rows(container).map(text)).toEqual(['<img src=x onerror="alert(1)"><script>alert(2)</script>']);
  });

  it('folds whitespace-only pairs when ignoring whitespace', () => {
    const diff: ReviewFileDiff = { path: 'a.ts', fullContext: true, lines: [{ t: '-', o: 1, s: 'go( );' }, { t: '+', n: 1, s: 'go();' }] };
    const { container, rerender } = render(<DiffView diff={diff} ignoreWhitespace={false} />);
    expect(rows(container).map((row) => row.dataset.kind)).toEqual(['del', 'add']);
    rerender(<DiffView diff={diff} ignoreWhitespace />);
    expect(rows(container).map((row) => row.dataset.kind)).toEqual(['ctx']);
    expect(container.querySelector('.diff-view__sign')?.textContent).toBe('≈');
  });
});

describe('DiffViewControls', () => {
  function Host({ diff }: { diff: ReviewFileDiff }) {
    const prefs = useDiffViewPrefs();
    return (
      <>
        <DiffViewControls prefs={prefs} onChange={prefs.set} />
        <DiffView diff={diff} layout={prefs.layout} wrap={prefs.wrap} ignoreWhitespace={prefs.ignoreWhitespace} />
      </>
    );
  }

  it('switches the diff it is given, with no PrefsProvider', () => {
    const { container } = render(<Host diff={file()} />);
    const view = container.querySelector<HTMLElement>('.diff-view')!;
    expect(view.dataset.layout).toBe('unified');
    fireEvent.click(screen.getByRole('radio', { name: 'Split' }));
    expect(container.querySelector<HTMLElement>('.diff-view')!.dataset.layout).toBe('split');
    fireEvent.click(screen.getByRole('button', { name: 'Wrap lines' }));
    expect(container.querySelector<HTMLElement>('.diff-view')!.dataset.wrap).toBe('on');
    expect(screen.getByRole('button', { name: 'Wrap lines' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps one choice for every diff and stores it with the prefs', async () => {
    const { container } = render(
      <PrefsProvider>
        <Host diff={file()} />
        <section data-testid="elsewhere"><DiffView diff={file('src/other.ts')} /></section>
      </PrefsProvider>,
    );
    // The provider's read of the backend's prefs settles first.
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Split' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ignore whitespace' }));
    const elsewhere = screen.getByTestId('elsewhere').querySelector<HTMLElement>('.diff-view')!;
    expect(elsewhere.dataset.layout).toBe('split');
    expect(container.querySelectorAll('.diff-view[data-layout="split"]')).toHaveLength(2);
    await waitFor(() => expect(JSON.parse(localStorage.getItem('michi:v1:prefs') ?? '{}')).toMatchObject({ diffLayout: 'split', diffIgnoreWhitespace: true }), { timeout: 2000 });
  });
});
