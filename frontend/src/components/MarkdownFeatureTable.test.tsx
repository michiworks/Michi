import type { ReactNode } from 'react';
import { act, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkdownFeatureTable, { MarkdownTableLiveContext } from './MarkdownFeatureTable';

afterEach(() => vi.useRealTimers());

const live = (isLive: boolean, children: ReactNode) => (
  <MarkdownTableLiveContext.Provider value={isLive}><MarkdownFeatureTable>{children}</MarkdownFeatureTable></MarkdownTableLiveContext.Provider>
);

const rows = (
  <>
    <thead><tr><th>Ticket</th><th>Owner</th></tr></thead>
    <tbody><tr><td>B-1</td><td>alex</td></tr><tr><td>A-2</td><td>sam</td></tr></tbody>
  </>
);

describe('MarkdownFeatureTable settling', () => {
  it('mounts a complete message’s table settled, so its columns never move on open', () => {
    vi.useFakeTimers();
    const { container } = render(<MarkdownFeatureTable>{rows}</MarkdownFeatureTable>);
    const table = container.querySelector('table')!;
    expect(table.className).toBe('michi-table-settled');
    expect(table.hasAttribute('data-cards')).toBe(true);
  });

  it('keeps a streaming table fixed through a pause in the stream and more rows, until its message finishes', () => {
    vi.useFakeTimers();
    const { container, rerender } = render(live(true, rows));
    const table = container.querySelector('table')!;
    expect(table.className).toBe('');
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(table.className).toBe('');
    expect(table.hasAttribute('data-cards')).toBe(false);
    rerender(live(true, <>{rows}<tbody><tr><td>C-3</td><td>kim</td></tr></tbody></>));
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(table.className).toBe('');
    rerender(live(false, <>{rows}<tbody><tr><td>C-3</td><td>kim</td></tr></tbody></>));
    expect(table.className).toBe('michi-table-settled');
    expect(table.hasAttribute('data-cards')).toBe(true);
  });

  it('a table remounted live while the next block streams stays fixed too', () => {
    vi.useFakeTimers();
    const first = render(live(true, rows));
    act(() => { vi.advanceTimersByTime(1_000); });
    first.unmount();
    const { container } = render(live(true, rows));
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(container.querySelector('table')!.className).toBe('');
  });

  it('settles in one commit, with no animation of its own (the final parse swaps in without motion, MO-18)', () => {
    const animate = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    try {
      const { container, rerender } = render(live(true, rows));
      rerender(live(false, rows));
      expect(container.querySelector('table')!.className).toBe('michi-table-settled');
      expect(animate).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'animate');
    }
  });
});

describe('MarkdownFeatureTable cards', () => {
  it('labels each cell with its column once the table settles', () => {
    const { container, rerender } = render(live(true, rows));
    const table = container.querySelector('table')!;
    expect(table.hasAttribute('data-cards')).toBe(false);
    rerender(live(false, rows));
    expect(table.hasAttribute('data-cards')).toBe(true);
    expect(Array.from(table.querySelectorAll('td'), (cell) => cell.dataset.label)).toEqual(['Ticket', 'Owner', 'Ticket', 'Owner']);
  });

  it('leaves a table without a header row as a table', () => {
    vi.useFakeTimers();
    const { container } = render(<MarkdownFeatureTable><tbody><tr><td>a</td><td>b</td></tr></tbody></MarkdownFeatureTable>);
    act(() => { vi.advanceTimersByTime(500); });
    expect(container.querySelector('table')!.hasAttribute('data-cards')).toBe(false);
  });
});

describe('MarkdownFeatureTable copy', () => {
  it('keeps a refused copy from escaping as an unhandled rejection', async () => {
    type Listener = (reason: unknown) => void;
    const node = (globalThis as unknown as { process: { on(event: string, listener: Listener): void; off(event: string, listener: Listener): void } }).process;
    const unhandled = vi.fn();
    node.on('unhandledRejection', unhandled);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    try {
      const { getByRole } = render(<MarkdownFeatureTable><tbody><tr><td>a</td></tr></tbody></MarkdownFeatureTable>);
      fireEvent.click(getByRole('button', { name: 'Table actions' }));
      await act(async () => { fireEvent.click(getByRole('button', { name: 'Copy table' })); });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getByRole('button', { name: 'Copy table' }).textContent).toContain('Couldn’t copy');
      expect(getByRole('status').textContent).toContain('Couldn’t copy');
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      node.off('unhandledRejection', unhandled);
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

it('keeps the disclosure with its own header when its cells change', () => {
  const table = (labels: string[]) => (
    <MarkdownFeatureTable>
      <thead><tr>{labels.map((label, i) => <th key={i}>{label}</th>)}</tr></thead>
      <tbody><tr><td>One</td></tr></tbody>
    </MarkdownFeatureTable>
  );
  const { getByRole, rerender, container } = render(table(['First']));
  fireEvent.click(getByRole('button', { name: 'Table actions' }));
  const toggle = getByRole('button', { name: 'Table actions' });
  rerender(table(['First', 'New header']));
  expect(toggle.closest('th')?.textContent).toBe('New header');
  expect(container.querySelector('tr[data-michi-table-ui] td')?.getAttribute('colspan')).toBe('2');
  rerender(table(['First', 'Updated header']));
  expect(toggle.closest('th')?.textContent).toBe('Updated header');
  expect(getByRole('button', { name: 'Copy table' })).toBeTruthy();
});

it('confirms a successful fullscreen copy inside the dialog and excludes the controls from the Markdown', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const { getByRole } = render(<MarkdownFeatureTable>{rows}</MarkdownFeatureTable>);
    fireEvent.click(getByRole('button', { name: 'Table actions' }));
    fireEvent.click(getByRole('button', { name: 'View table fullscreen' }));
    const dialog = within(getByRole('dialog', { name: 'Table fullscreen' }));
    const button = dialog.getByRole('button', { name: 'Copy table' });
    await act(async () => { fireEvent.click(button); });
    expect(writeText).toHaveBeenCalledWith('| Ticket | Owner |\n| --- | --- |\n| B-1 | alex |\n| A-2 | sam |');
    expect(dialog.getByRole('status').textContent).toBe('Copied');
  } finally { Reflect.deleteProperty(navigator, 'clipboard'); }
});
