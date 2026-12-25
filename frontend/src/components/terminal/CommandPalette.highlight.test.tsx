import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from './CommandPalette';

const store = vi.hoisted(() => ({ activeProject: null as null | { id: string; name: string; trees: never[]; activeTreeId: null; chatIds: never[] } }));
vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({ activeProject: store.activeProject, projects: store.activeProject ? [store.activeProject] : [], selection: new Set(), clearSelection: vi.fn(), openPane: vi.fn(), openPaneInTree: vi.fn(), createDigest: vi.fn(), createMergedChat: vi.fn(), createThread: vi.fn(), activateTree: vi.fn(), archiveTree: vi.fn(), unarchiveTree: vi.fn(), selectProject: vi.fn(), setFocusedNodeId: vi.fn() }),
  useChatNodesSnapshot: () => ({}),
  selectAllChats: () => [],
}));
// The two sets a conversation row's state reads, as the sidebar's rows do: none here.
vi.mock('../../state/runningWork', () => ({ useRunningWorkNodeIds: () => new Set<string>() }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => new Set<string>() }));
vi.mock('../../state/prefs', () => ({
  usePrefsContext: () => null, usePrefs: () => ({ prefs: { bypassPermissions: false }, setPref: vi.fn() }) }));
vi.mock('../../lib/digestPrompt', () => ({ requestDigest: vi.fn() }));

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  store.activeProject = null;
});

const rows = () => [...document.querySelectorAll<HTMLElement>('.ui-menu-item')];
const label = (row: HTMLElement | undefined) => row?.querySelector('.michi-menu-label')?.textContent ?? null;
const activeLabel = () => label(rows().find((row) => row.dataset.active === 'true'));

describe('CommandPalette highlight', () => {
  it('leaves an empty query\'s number shortcuts unbound', () => {
    const setPage = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={vi.fn()} />);
    fireEvent.keyDown(screen.getByPlaceholderText('Find or do anything'), { key: '1', metaKey: true });
    expect(setPage).not.toHaveBeenCalled();
  });

  it('moves the highlight, numbers rows and runs them in the order they show, sections and all', () => {
    store.activeProject = { id: 'workspace-1', name: 'Workspace A', trees: [], activeTreeId: null, chatIds: [] };
    const setPage = vi.fn();
    render(<CommandPalette activePage="dashboard" setPage={setPage} onClose={vi.fn()} />);
    const input = screen.getByPlaceholderText('Find or do anything');
    const shown = rows().map(label);
    expect(shown[0]).toBe('Home');
    const opening = shown.indexOf('Ask Michi');
    expect(opening).toBeGreaterThan(0);
    // An empty palette opens on Ask Michi, not on the first row.
    expect(activeLabel()).toBe('Ask Michi');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeLabel()).toBe(shown[opening + 1]);

    fireEvent.change(input, { target: { value: 'settings' } });
    const filtered = rows();
    expect(label(filtered[0])).toBe('Settings');
    expect(filtered.length).toBeGreaterThan(1);
    expect(filtered[0].dataset.active).toBe('true');
    // Its number shows while the modifier is held, not at rest (owner 2026-12-23).
    expect(filtered[0].querySelector('.michi-menu-keys')?.textContent ?? '').not.toMatch(/1$/);
    fireEvent.keyDown(input, { key: 'Meta', metaKey: true });
    expect(rows()[0].querySelector('.michi-menu-keys')?.textContent).toMatch(/1$/);
    fireEvent.keyUp(input, { key: 'Meta' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeLabel()).toBe(label(filtered[1]));
    fireEvent.keyDown(input, { key: '1', metaKey: true });
    expect(setPage).toHaveBeenCalledWith('settings');
  });
});
