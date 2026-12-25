import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_UI_FENCE_LANGUAGE, type AnswerUiNode } from 'michi-shared';
import type { AnswerUiProgramSnapshot } from '../../lib/answerUi/sandboxBridge';
import MarkdownContent from '../MarkdownContent';
import StreamingMarkdownContent from '../terminal/StreamingMarkdownContent';
import { ANSWER_UI_FENCE, AnswerUiScopeContext } from './answerUiScope';

type Fake = {
  key: string;
  runs: string[];
  state: AnswerUiProgramSnapshot;
  listeners: Set<() => void>;
  set(state: Partial<AnswerUiProgramSnapshot>): void;
};

const fakes = vi.hoisted(() => new Map<string, Fake>());

vi.mock('../../lib/answerUi/sandboxBridge', () => ({
  answerUiProgram(key: string) {
    let fake = fakes.get(key);
    if (!fake) {
      const created: Fake = {
        key, runs: [], listeners: new Set(), state: { status: 'idle', nodes: null, rev: 0, settled: true },
        set(next) { created.state = { ...created.state, ...next }; for (const l of created.listeners) l(); },
      };
      fake = created;
      fakes.set(key, fake);
    }
    const f = fake;
    return {
      arrivals: new Map(), arriving: false,
      run: (code: string) => { f.runs.push(code); },
      event: vi.fn(),
      snapshot: () => f.state,
      subscribe: (l: () => void) => { f.listeners.add(l); return () => f.listeners.delete(l); },
      release: vi.fn(),
    };
  },
}));

const features = { answerUi: true };
const text = (body: string) => `Here it is.\n\n\`\`\`ui\n${body}\n\`\`\`\n\nDone.`;
const tree: AnswerUiNode[] = [{ t: 'Text', p: {}, c: ['Drawn'] }];

describe('a ```ui fence in an answer', () => {
  afterEach(() => fakes.clear());

  it('uses the fence language the shared contract names', () => {
    expect(ANSWER_UI_FENCE).toBe(ANSWER_UI_FENCE_LANGUAGE);
  });

  it('shows the outline it will draw into, never its code, until its program draws', async () => {
    render(<AnswerUiScopeContext.Provider value="m1:r1:0"><MarkdownContent features={features} text={text('<script>const [n, setN] = useState(3)</script>\n<Text>Drawn</Text>')} /></AnswerUiScopeContext.Provider>);
    // First while its module loads, then while the program has drawn nothing.
    expect(screen.getByRole('status', { name: 'Drawing interface' })).toBeTruthy();
    expect(document.querySelector('[data-michi-code-block]')).toBeNull();
    const fake = await waitFor(() => { const [f] = fakes.values(); expect(f?.runs.length ?? 0).toBeGreaterThan(0); return f!; }, { timeout: 8000 });
    expect(screen.getByRole('status', { name: 'Drawing interface' })).toBeTruthy();
    expect(document.querySelector('[data-michi-code-block]')).toBeNull();
    act(() => fake.set({ status: 'ready', nodes: tree, rev: 1 }));
    expect(screen.queryByRole('status', { name: 'Drawing interface' })).toBeNull();
    expect(screen.getByText('Drawn')).toBeTruthy();
  });

  it('runs its compiled program and draws the tree, with its code a click away', async () => {
    render(<AnswerUiScopeContext.Provider value="m1:r1:0"><MarkdownContent features={features} text={text('<Text>Drawn</Text>')} /></AnswerUiScopeContext.Provider>);
    const fake = await waitFor(() => { const [f] = fakes.values(); expect(f?.runs.length ?? 0).toBeGreaterThan(0); return f!; }, { timeout: 8000 });
    expect(fake.runs.at(-1)).toContain('h("Text"');
    act(() => fake.set({ status: 'ready', nodes: tree, rev: 1 }));
    expect(screen.getByText('Drawn').closest('[data-michi-answer-ui]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show code' }));
    expect(document.querySelector('[data-michi-code-block]')?.textContent).toContain('<Text>Drawn</Text>');
  });

  it('stays its code block when the program cannot draw', async () => {
    render(<MarkdownContent features={features} text={text('<Text>Broken</Text>')} />);
    const fake = await waitFor(() => { const [f] = fakes.values(); expect(f).toBeTruthy(); return f!; });
    act(() => fake.set({ status: 'error', nodes: null, error: 'Unknown component Foo' }));
    expect(document.querySelector('[data-michi-answer-ui]')).toBeNull();
    expect(document.querySelector('[data-michi-code-block]')?.textContent).toContain('<Text>Broken</Text>');
  });

  it('names the same program while streaming and once finished, so its state carries over', async () => {
    const body = '<script>const [n, setN] = useState(3)</script>\n<Slider value={n} onChange={setN} />';
    const lead = 'A paragraph before the block.\n\n';
    const { unmount } = render(
      <AnswerUiScopeContext.Provider value="m1:r1:0">
        <StreamingMarkdownContent features={features} text={lead + text(body)} reinterpretStrategy={{ mode: 'fixed', hz: 0 }} />
      </AnswerUiScopeContext.Provider>,
    );
    await waitFor(() => expect(fakes.size).toBe(1));
    const [streamingKey] = fakes.keys();
    unmount();
    render(
      <AnswerUiScopeContext.Provider value="m1:r1:0">
        <MarkdownContent features={features} text={lead + text(body)} />
      </AnswerUiScopeContext.Provider>,
    );
    await waitFor(() => expect([...fakes.values()].some((f) => f.runs.length > 0)).toBe(true));
    expect([...fakes.keys()]).toEqual([streamingKey]);
    expect(streamingKey).toMatch(/^m1:r1:0@\d+$/);
  });
});
