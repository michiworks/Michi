import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PaneTabStrip from './PaneTabStrip';
import { usePublishFilePaneBar } from './filePaneBar';
import { fileBar } from '../../test/fileBar';

const actions = vi.hoisted(() => ({
  focusPane: vi.fn(), title: 'Alpha', status: 'idle',
  tabPanes: ['a', 'b', 'c'] as string[] | undefined, focusedPane: 'a' as string | null,
  paneItems: {} as Record<string, unknown>,
}));
vi.mock('../../state/chatStore', () => ({
  chatLabel: () => 'Untitled',
  shallowArrayEqual: (a: unknown[], b: unknown[]) => a.length === b.length && a.every((value, i) => value === b[i]),
  useChatActions: () => ({ focusPane: actions.focusPane, closePane: () => {}, reorderPane: () => {} }),
  useChatPanes: () => ({ tabPanes: actions.tabPanes, focusedPane: actions.focusedPane, paneItems: actions.paneItems }),
  useStructuralSelector: (select: (nodes: Record<string, unknown>) => unknown) => select({
    a: { nodeId: 'a', title: actions.title, status: actions.status },
    b: { nodeId: 'b', title: 'Beta' },
    c: { nodeId: 'c', title: 'Gamma' },
  }),
}));
vi.mock('../../state/closeOtherPanes', () => ({
  useCloseOtherPanes: () => ({ closeOtherPanes: () => {}, canCloseOtherPanes: () => true }),
}));
vi.mock('./PaneLauncher', () => ({ default: () => null }));

beforeEach(() => {
  actions.focusPane.mockClear();
  actions.title = 'Alpha';
  actions.status = 'idle';
  actions.tabPanes = ['a', 'b', 'c'];
  actions.focusedPane = 'a';
  actions.paneItems = {};
  Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView;
});

describe('PaneTabStrip', () => {
  it('is one Tab stop whose arrows, Home and End select a pane and keep the focus on its tab', () => {
    render(<PaneTabStrip leftInset={0} />);
    const [alpha, beta, gamma] = screen.getAllByRole('tab');
    expect([alpha.tabIndex, beta.tabIndex, gamma.tabIndex]).toEqual([0, -1, -1]);

    alpha.focus();
    fireEvent.keyDown(alpha, { key: 'ArrowRight' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('b');
    expect(document.activeElement).toBe(beta);
    fireEvent.keyDown(beta, { key: 'End' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('c');
    expect(document.activeElement).toBe(gamma);
    fireEvent.keyDown(gamma, { key: 'ArrowRight' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('a');
    fireEvent.keyDown(alpha, { key: 'ArrowLeft' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(gamma, { key: 'Home' });
    expect(actions.focusPane).toHaveBeenLastCalledWith('a');
    expect(document.activeElement).toBe(alpha);
  });

  it('shows a zoomed strip\'s panes as tabs, its zoomed pane selected, and ends the zoom from a double-click, its ⤡ or the menu', async () => {
    // Split mode: the store has no tabs, and focus is on a browser item.
    actions.tabPanes = undefined;
    actions.focusedPane = 'browser';
    const onExit = vi.fn();
    render(<PaneTabStrip leftInset={0} zoom={{ pane: 'b', panes: ['a', 'b', 'c'], onExit }} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);

    fireEvent.click(tabs[2]);
    expect(actions.focusPane).toHaveBeenLastCalledWith('c');
    // The × of a tab is not its title: double-clicking it closes, nothing more.
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Close Gamma' }));
    expect(onExit).not.toHaveBeenCalled();
    fireEvent.doubleClick(tabs[2]);
    expect(onExit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Exit zoom' }));
    expect(onExit).toHaveBeenCalledTimes(2);

    fireEvent.contextMenu(tabs[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: /Exit zoom/ }));
    // The menu runs its item after its confirm blink.
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(3));
  });

  it("gives a File pane's tab its Source while it is selected, and its actions in the menu", () => {
    actions.tabPanes = ['a', 'file'];
    actions.paneItems = { file: { id: 'file', kind: 'file', title: 'plan.md', filePath: 'docs/design/plan.md' } };
    const bar = fileBar({ notice: 'removed' });
    const Publish = () => { usePublishFilePaneBar('file', bar); return null; };
    const view = render(<><Publish /><PaneTabStrip leftInset={0} /></>);
    const tab = () => screen.getAllByRole('tab')[1];
    expect(tab().title).toBe('docs/design/plan.md');
    expect(tab().textContent).toContain('Deleted');
    expect(tab().hasAttribute('data-removed')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
    fireEvent.contextMenu(tab());
    expect(screen.getByRole('menuitem', { name: /Copy path/ })).toBeTruthy();
    expect(document.querySelector('.michi-menu-foot')!.textContent).toBe('docs/design12 lines');
    actions.focusedPane = 'file';
    view.rerender(<><Publish /><PaneTabStrip leftInset={0} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(bar.source!.toggle).toHaveBeenCalledTimes(1);
  });

  it('has no zoom to end in single-page mode', () => {
    render(<PaneTabStrip leftInset={0} />);
    fireEvent.doubleClick(screen.getAllByRole('tab')[1]);
    expect(screen.queryByRole('button', { name: 'Exit zoom' })).toBeNull();
    fireEvent.contextMenu(screen.getAllByRole('tab')[1]);
    expect(screen.queryByRole('menuitem', { name: /Exit zoom/ })).toBeNull();
  });
});

it('cross-fades the first title and keeps the live title layer for a rename', () => {
  actions.title = '';
  const view = <PaneTabStrip leftInset={0} />;
  const { rerender } = render(view);
  actions.title = 'Named';
  rerender(<PaneTabStrip leftInset={0} />);
  expect(screen.getByText('Untitled').closest('[aria-hidden="true"]')).toBeTruthy();
  const named = screen.getByText('Named');
  actions.title = 'Renamed';
  rerender(<PaneTabStrip leftInset={0} />);
  expect(screen.getByText('Renamed')).toBe(named);
});

it('keeps the outgoing chat glyph hidden from assistive technology while the running dot arrives', () => {
  const { rerender } = render(<PaneTabStrip leftInset={0} />);
  const tab = screen.getAllByRole('tab')[0];
  const glyph = tab.querySelector('svg');
  actions.status = 'streaming';
  rerender(<PaneTabStrip leftInset={0} />);
  expect(tab.querySelector('.term-dot-i--run')).toBeTruthy();
  expect(glyph?.isConnected).toBe(true);
  expect(glyph?.parentElement?.getAttribute('aria-hidden')).toBe('true');
});
