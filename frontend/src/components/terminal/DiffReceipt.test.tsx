import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DiffReceipt } from './DiffReceipt';
import type { ChatMessage, ToolCallState } from '../../state/chatTypes';
import { ReviewChatContext } from './review/reviewChat';
import { ToolPathRootsContext } from './AgentLineBlocks';

const actions = vi.hoisted(() => ({ openBoundReview: vi.fn() }));
vi.mock('../../state/chatStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../state/chatStore')>(),
  useOptionalChatActions: () => actions,
}));

function tool(title: string, input: unknown, overrides: Partial<ToolCallState> = {}): ToolCallState {
  return {
    id: `t-${Math.random().toString(36).slice(2)}`,
    title,
    status: 'completed',
    inputJson: JSON.stringify(input),
    ...overrides,
  };
}

function msg(toolCalls: ToolCallState[]): ChatMessage {
  return { id: 'a1', role: 'assistant', text: 'done', toolCalls };
}

describe('DiffReceipt', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ diff: 'diff --git a/x b/x\n+added line\n-removed line', truncated: false }),
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names each changed file from its workspace folder, the whole path in its tooltip', () => {
    const path = '/home/me/work/Michi/frontend/src/components/terminal/MessageBlock.tsx';
    render(
      <ToolPathRootsContext.Provider value={['/home/me/work/Michi']}>
        <DiffReceipt message={msg([tool('Write', {}, { inputJson: undefined, detail: `Write: ${path}` })])} workspaceId="ws1" />
      </ToolPathRootsContext.Provider>,
    );
    fireEvent.click(screen.getByTestId('diff-receipt-header'));
    const row = screen.getByTestId('diff-receipt-file');
    expect(row.textContent).toContain('Michi/…/terminal/MessageBlock.tsx');
    expect(row.textContent).not.toContain('/home/me');
    expect(row.title).toBe(`show diff for ${path}`);
  });

  it('says the whole path of files whose short names are the same', () => {
    const [a, b] = ['/home/me/work/Michi/src/a/b/x.ts', '/home/me/tree/Michi/src/a/b/x.ts'];
    render(
      <ToolPathRootsContext.Provider value={['/home/me/work/Michi', '/home/me/tree/Michi']}>
        <DiffReceipt message={msg([a, b, '/home/me/work/Michi/src/a/b/y.ts'].map((path) => tool('Write', {}, { inputJson: undefined, detail: `Write: ${path}` })))} workspaceId="ws1" />
      </ToolPathRootsContext.Provider>,
    );
    fireEvent.click(screen.getByTestId('diff-receipt-header'));
    const names = screen.getAllByTestId('diff-receipt-file').map((row) => row.textContent);
    expect(names).toEqual([a, b, 'Michi/…/b/y.ts']);
  });

  it('renders nothing when the message has no file mutations', () => {
    const { container } = render(
      <DiffReceipt message={msg([tool('bash', { command: 'ls' })])} workspaceId="ws1" />,
    );
    expect(container.querySelector('[data-testid="diff-receipt"]')).toBeNull();
  });

  it('hides +/- counts when they are not locally derivable (subagent-relayed edits)', () => {
    // Subagent-relayed write/edit calls recover the path (detail/output) but
    // carry no inputJson, so line deltas can't be computed. The receipt must
    // NOT render a misleading "+0 −0" — just the file count. The click-through
    // diff still shows the real delta.
    const m = msg([
      tool('Write', {}, { inputJson: undefined, detail: 'Write: /repo/src/a.ts' }),
      tool('Edit', {}, { inputJson: undefined, detail: 'Edit: /repo/src/b.ts' }),
    ]);
    render(<DiffReceipt message={m} workspaceId="ws1" />);
    const header = screen.getByTestId('diff-receipt-header');
    expect(header.textContent).toContain('2 files changed');
    expect(header.textContent).not.toContain('+0');
    expect(header.textContent).not.toContain('−0');

    // Expanded rows list paths but no count spans.
    fireEvent.click(header);
    const rows = screen.getAllByTestId('diff-receipt-file');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('/repo/src/a.ts');
    expect(rows.every((r) => !r.textContent?.includes('+0') && !r.textContent?.includes('−0'))).toBe(true);
  });

  it('opened, stands on one ground, each file with its lines and their share in five squares', async () => {
    const lines = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${i}`).join('\n');
    const edit = (path: string, added: number, removed: number) => tool('Edit', { file_path: path, old_string: lines(removed, 'old'), new_string: lines(added, 'new') });
    render(<DiffReceipt workspaceId="ws1" message={msg([
      edit('a.ts', 6, 2), edit('b.ts', 5, 5), edit('c.ts', 200, 1), tool('Write', { path: 'd.ts', content: 'x' }),
      tool('Edit', {}, { inputJson: undefined, detail: 'Edit: e.ts' }),
    ])} />);
    const receipt = screen.getByTestId('diff-receipt');
    const header = screen.getByTestId('diff-receipt-header');
    expect(receipt.className).not.toContain('chat-ground');
    fireEvent.click(header);
    expect(receipt.className).toContain('chat-ground');
    const rows = screen.getAllByTestId('diff-receipt-file');
    expect(rows.map((row) => row.textContent)).toEqual(['a.ts+6 −2', 'b.ts+5 −5', 'c.ts+200 −1', 'd.ts+1 −0', 'e.ts']);
    expect(rows.map((row) => Array.from(row.querySelectorAll<HTMLElement>('i'), (square) => square.dataset.kind![0]).join(''))).toEqual(['aaadr', 'aaddr', 'aaaad', 'aaaaa', '']);
    fireEvent.click(header);
    expect(receipt.className).not.toContain('chat-ground');
    await waitFor(() => expect(screen.queryByTestId('diff-receipt-file')).toBeNull());
  });

  it('lists six files, then the rest in place, with the focus on the first of them', async () => {
    const m = msg(Array.from({ length: 9 }, (_, i) => tool('write', { path: `f${i}.ts`, content: 'x' })));
    render(<DiffReceipt message={m} workspaceId="ws1" />);
    fireEvent.click(screen.getByTestId('diff-receipt-header'));
    expect(screen.getAllByTestId('diff-receipt-file')).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: '3 more' }));
    const rows = screen.getAllByTestId('diff-receipt-file');
    expect(rows.map((row) => row.querySelector('.diff-receipt__name')!.textContent)).toEqual(Array.from({ length: 9 }, (_, i) => `f${i}.ts`));
    expect(document.activeElement).toBe(rows[6]);
    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
    fireEvent.click(rows[8]);
    expect(await screen.findByRole('dialog', { name: 'Diff: f8.ts' })).toBeTruthy();
  });

  it('clicking a file opens the diff modal and fetches the diff', async () => {
    const m = msg([tool('write', { path: 'src/a.ts', content: 'x' })]);
    render(<DiffReceipt message={m} workspaceId="ws-42" />);
    fireEvent.click(screen.getByTestId('diff-receipt-header'));
    fireEvent.click(screen.getByTestId('diff-receipt-file'));

    // Modal is portaled to body with the file path as its accessible name.
    const dialog = screen.getByRole('dialog', { name: 'Diff: src/a.ts' });
    await waitFor(() => {
      expect(dialog.querySelector('.diff-view__row[data-kind="add"]')?.textContent).toContain('+added line');
    });
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('/workspaces/ws-42/diff?path=src%2Fa.ts');
  });

  it('in a chat on the strip, a file opens the chat’s Review on this turn, not the dialog', () => {
    actions.openBoundReview.mockReturnValue('pane:review:chat:n1');
    const m = msg([tool('write', { path: '/repo/src/a.ts', content: 'x' })]);
    render(<ReviewChatContext.Provider value="n1"><DiffReceipt message={m} workspaceId="ws-42" /></ReviewChatContext.Provider>);
    fireEvent.click(screen.getByTestId('diff-receipt-header'));
    fireEvent.click(screen.getByTestId('diff-receipt-file'));
    expect(actions.openBoundReview).toHaveBeenCalledWith(
      'n1', { kind: 'turn', workspaceId: 'ws-42', nodeId: 'n1', turnId: 'a1' }, { file: '/repo/src/a.ts' },
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('consumes Escape exclusively — other window keydown listeners must not fire', async () => {
    // TerminalShell's global Escape handler clears selection / leaves
    // fullscreen pages. The modal's capture-phase handler must suppress it.
    const shellSpy = vi.fn();
    const shellListener = (e: KeyboardEvent) => {
      if (e.key === 'Escape') shellSpy();
    };
    window.addEventListener('keydown', shellListener);
    try {
      const m = msg([tool('write', { path: 'src/a.ts', content: 'x' })]);
      render(<DiffReceipt message={m} workspaceId="ws1" />);
      fireEvent.click(screen.getByTestId('diff-receipt-header'));
      fireEvent.click(screen.getByTestId('diff-receipt-file'));
      expect(screen.getByRole('dialog')).toBeTruthy();
      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(shellSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', shellListener);
    }
  });

  it('renders settled when the transcript opens, and grows in when the turn ends on screen', () => {
    const m = msg([tool('write', { path: 'src/a.ts', content: 'x' })]);
    const { container, unmount } = render(<DiffReceipt message={m} workspaceId="ws1" />);
    expect(container.firstElementChild?.getAttribute('data-testid')).toBe('diff-receipt');
    unmount();

    const fresh = render(<DiffReceipt message={m} workspaceId="ws1" enter />);
    const grow = fresh.container.firstElementChild as HTMLElement;
    expect(grow.style.display).toBe('flow-root');
    expect(grow.firstElementChild?.getAttribute('data-testid')).toBe('diff-receipt');
  });

  it('opens and closes the file list as a disclosure; a closing list is out of reach', async () => {
    const m = msg([tool('write', { path: 'src/a.ts', content: 'x' })]);
    render(<DiffReceipt message={m} workspaceId="ws1" />);
    const header = screen.getByTestId('diff-receipt-header');
    fireEvent.click(header);
    const row = screen.getByTestId('diff-receipt-file');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('false');
    if (row.isConnected) expect(row.closest('[aria-hidden="true"]')).not.toBeNull();
    await waitFor(() => expect(screen.queryByTestId('diff-receipt-file')).toBeNull());
  });

  it('shows an error, not endless loading, when the read is cut off by something other than closing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => { throw new DOMException('Remote connection changed while reading data', 'AbortError'); },
    }));
    const m = msg([tool('write', { path: 'src/a.ts', content: 'x' })]);
    render(<DiffReceipt message={m} workspaceId="ws1" />);
    fireEvent.click(screen.getByTestId('diff-receipt-header'));
    fireEvent.click(screen.getByTestId('diff-receipt-file'));
    await waitFor(() => expect(screen.getByText(/failed to fetch diff/)).toBeTruthy());
    expect(screen.queryByText('Loading diff…')).toBeNull();
  });

  it('shows an error message when the diff endpoint 404s', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    const m = msg([tool('write', { path: 'src/a.ts', content: 'x' })]);
    render(<DiffReceipt message={m} workspaceId="ws1" />);
    fireEvent.click(screen.getByTestId('diff-receipt-header'));
    fireEvent.click(screen.getByTestId('diff-receipt-file'));
    await waitFor(() => {
      expect(screen.getByText(/no diff available/)).toBeTruthy();
    });
  });
});
