/**
 * ⌘K finds settings (UX-SE-03): by name or by the words Settings' own search
 * knows, each once, and picking one opens Settings at it.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from './CommandPalette';
import { OPEN_SETTINGS_SECTION_EVENT } from './scheduled/metaAgent/metaAgentNav';
import { paletteRow } from '../../test/paletteRow';

vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({
    activeProject: { id: 'ws-a', name: 'Workspace A', trees: [], chatIds: [], activeTreeId: null },
    projects: [{ id: 'ws-a', name: 'Workspace A', trees: [], chatIds: [] }],
    selection: new Set<string>(),
    clearSelection: vi.fn(), openPane: vi.fn(), createMergedChat: vi.fn(), createThread: vi.fn(),
    activateTree: vi.fn(), archiveTree: vi.fn(), unarchiveTree: vi.fn(), selectProject: vi.fn(), revealNode: vi.fn(),
  }),
  useChatNodesSnapshot: () => ({}),
  selectAllChats: () => [],
}));
// The two sets a conversation row's state reads, as the sidebar's rows do: none here.
vi.mock('../../state/runningWork', () => ({ useRunningWorkNodeIds: () => new Set<string>() }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => new Set<string>() }));
const prefs = vi.hoisted(() => ({ enableAgentRuns: false }));
vi.mock('../../state/prefs', () => ({
  usePrefsContext: () => null, usePrefs: () => ({ prefs, setPref: vi.fn() }) }));
vi.mock('../../state/useNodeSearch', () => ({ useNodeSearch: () => ({ nodes: [], totalNodes: 0, status: 'ready' }) }));

const requests: unknown[] = [];
const onRequest = (event: Event) => requests.push((event as CustomEvent).detail);

beforeEach(() => {
  prefs.enableAgentRuns = false;
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  requests.length = 0;
  window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, onRequest);
});
afterEach(() => window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, onRequest));

const input = () => screen.getByPlaceholderText('Find or do anything');
const settingRows = () => [...(screen.queryByRole('list', { name: 'Settings' })?.querySelectorAll('.ui-menu-item') ?? [])];
const rowText = (row: Element) => [row.querySelector('.michi-menu-label')!.textContent, row.querySelector('.michi-menu-where')?.textContent];

describe('CommandPalette — settings', () => {
  it('does not offer internal usage reporting in a public build', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'telemetry' } });
    expect(settingRows()).toEqual([]);
  });

  it('finds a setting by a word its search knows, with where it is, and opens Settings at it', () => {
    const onClose = vi.fn();
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={onClose} />);
    fireEvent.change(input(), { target: { value: 'gruvbox' } });
    expect(settingRows().map(rowText)).toEqual([['Palette', 'Appearance › Theme']]);
    // The only match: Enter runs it.
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(requests).toEqual([{ section: 'appearance', setting: 'Palette' }]);
    expect(onClose).toHaveBeenCalled();
  });

  it('always finds the switch for agents, and what it turns on only while it is on', () => {
    const find = (words: string) => {
      const { unmount } = render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
      fireEvent.change(input(), { target: { value: words } });
      const rows = settingRows().map(rowText);
      unmount();
      return rows;
    };
    expect(find('agent runs')).toContainEqual(['Use agents', 'Agents']);
    expect(find('trust')).not.toContainEqual(['Workflows', 'Skills']);
    prefs.enableAgentRuns = true;
    expect(find('trust')).toContainEqual(['Workflows', 'Skills']);
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'revoke' } });
    fireEvent.click(settingRows()[0]);
    expect(requests).toEqual([{ section: 'skills', setting: 'Workflows' }]);
  });

  it('lists a few, names first, after Workspaces and before Chats', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'dim' } });
    expect(settingRows().map(rowText).slice(0, 2)).toEqual([['Dim unfocused panes', 'Appearance › Panes'], ['Dim strength', 'Appearance › Panes']]);
    expect(settingRows().length).toBeLessThanOrEqual(5);
    const groups = [...document.querySelectorAll('[data-menu="palette"] > ul')].map((ul) => ul.getAttribute('aria-label'));
    expect(groups.indexOf('Settings')).toBe(groups.length - 1);
  });

  it('picks one on click', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'trash retention' } });
    fireEvent.click(settingRows()[0]);
    expect(requests).toEqual([{ section: 'trash', setting: 'Delete automatically' }]);
  });

  it('shows none for an empty or one-letter query', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    expect(settingRows()).toEqual([]);
    fireEvent.change(input(), { target: { value: 'e' } });
    expect(settingRows()).toEqual([]);
  });

  it('lists no Keyboard shortcuts entry: the command’s own row shows its keys', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'new thread' } });
    expect(screen.getAllByText(paletteRow('New thread'))).toHaveLength(1);
    expect(settingRows().map(rowText).filter(([, where]) => where?.startsWith('Keyboard shortcuts'))).toEqual([]);
  });

  it('wants each word to start a word, as every row does, and a letter alone to start one of the name', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    // Settings' own search would take "b" from anywhere ("Keep workspace overviews up to date").
    fireEvent.change(input(), { target: { value: 'workspace b' } });
    expect(settingRows().map(rowText)).toEqual([['Backup & restore', undefined]]);
  });
});
