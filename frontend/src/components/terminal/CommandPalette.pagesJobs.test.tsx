/**
 * ⌘K finds pages and scheduled jobs once something is typed (owner 2026-12-23):
 * two groups after Chats, capped like Chats, with the workspace at the row's end.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommandPalette from './CommandPalette';

const data = vi.hoisted(() => ({
  ws: { id: 'ws-a', name: 'Tokyo trip', chatIds: [], edges: [], createdAt: 1, activeTreeId: null, trees: [] },
  other: { id: 'ws-b', name: 'Michi', chatIds: [], edges: [], createdAt: 2, activeTreeId: null, trees: [] },
  openPagePane: vi.fn(),
  directoryAsked: [] as boolean[],
  entries: [] as unknown[],
  jobs: [] as unknown[],
  openJob: vi.fn(),
}));

vi.mock('../../state/chatStore', () => ({
  useChatStore: () => ({
    activeProject: data.ws, projects: [data.ws, data.other], selection: new Set<string>(),
    clearSelection: vi.fn(), openPane: vi.fn(), openPaneInTree: vi.fn(), createDigest: vi.fn(), createMergedChat: vi.fn(),
    createThread: vi.fn(), activateTree: vi.fn(), archiveTree: vi.fn(), unarchiveTree: vi.fn(), selectProject: vi.fn(),
    setFocusedNodeId: vi.fn(), openPagePane: data.openPagePane,
  }),
  useChatNodesSnapshot: () => ({}),
  selectAllChats: () => [],
}));
// The two sets a conversation row's state reads, as the sidebar's rows do: none here.
vi.mock('../../state/runningWork', () => ({ useRunningWorkNodeIds: () => new Set<string>() }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => new Set<string>() }));
vi.mock('../../state/prefs', () => ({ usePrefsContext: () => null, usePrefs: () => ({ prefs: { bypassPermissions: false }, setPref: vi.fn() }) }));
vi.mock('../../state/navigateToNode', () => ({ navigateToNode: vi.fn() }));
vi.mock('../../lib/digestPrompt', () => ({ requestDigest: vi.fn() }));
vi.mock('../../state/useNodeSearch', () => ({ useNodeSearch: () => ({ nodes: [], totalNodes: 0, status: 'ready' }) }));
vi.mock('../../state/pages/pageDirectory', async (original) => ({
  ...(await original<typeof import('../../state/pages/pageDirectory')>()),
  usePageDirectory: ({ enabled }: { enabled?: boolean }) => {
    data.directoryAsked.push(enabled !== false);
    return { entries: enabled === false ? null : data.entries, status: 'ready', error: null, refresh: vi.fn() };
  },
}));
vi.mock('./scheduled/useScheduledJobs', () => ({ useScheduledJobs: () => ({ jobs: data.jobs }) }));
vi.mock('./scheduled/scheduledNav', async (original) => ({
  ...(await original<typeof import('./scheduled/scheduledNav')>()),
  requestScheduledJobDetail: data.openJob,
}));

const page = (id: string, title: string, updatedAt: number, extra: Record<string, unknown> = {}) =>
  ({ id, workspaceId: 'ws-a', title, kind: 'page', collection: null, aliases: [], notesCount: 0, updatedAt, ...extra });
const job = (id: string, name: string, workspaceId = 'ws-b') => ({ id, name, workspaceId, prompt: `Summarize the launch for ${name}`, schedule: { kind: 'every', everySeconds: 3600 } });

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  data.openPagePane.mockReset();
  data.openJob.mockReset();
  data.directoryAsked = [];
  data.entries = [
    page('p1', 'Launch plan', 10), page('p2', 'Launch risks', 30), page('p3', 'Design notes', 20),
    page('p4', 'Old name', 5, { aliases: ['launch-checklist'] }),
    ...[1, 2, 3, 4].map((n) => page(`m${n}`, `Launch memo ${n}`, n)),
  ];
  data.jobs = [job('j1', 'Launch digest'), job('j2', 'Paper watch'), ...[1, 2, 3, 4, 5].map((n) => job(`k${n}`, `Launch check ${n}`, 'ws-a'))];
});

const input = () => screen.getByPlaceholderText('Find or do anything');
const groupNames = () => [...document.querySelectorAll('[data-menu="palette"] > ul')].map((ul) => ul.getAttribute('aria-label'));
const rowsOf = (group: string) => [...screen.getByRole('list', { name: group }).querySelectorAll('.ui-menu-item')];
const labelsOf = (group: string) => rowsOf(group).map((row) => row.querySelector('.michi-menu-label')?.textContent);

describe('CommandPalette: pages and scheduled jobs', () => {
  it('lists neither, and reads no page directory, while the box is empty', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    expect(groupNames()).not.toContain('Pages');
    expect(groupNames()).not.toContain('Scheduled');
    expect(data.directoryAsked.every((asked) => !asked)).toBe(true);
  });

  it('lists the pages and jobs a typed word finds, after Chats, five at most, what each is at the row\'s end', () => {
    render(<CommandPalette activePage="home" setPage={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: 'launch' } });
    const names = groupNames();
    expect(names.indexOf('Pages')).toBeGreaterThan(-1);
    expect(names.indexOf('Scheduled')).toBe(names.indexOf('Pages') + 1);
    if (names.includes('Chats')) expect(names.indexOf('Pages')).toBeGreaterThan(names.indexOf('Chats'));
    // Pages: matched as the page picker matches (title or an old @name), newest first, capped.
    expect(labelsOf('Pages')).toEqual(['Launch risks', 'Launch plan', 'Old name', 'Launch memo 4', 'Launch memo 3']);
    // A page's row ends with what it is, not with its workspace: they are the open workspace's.
    expect(rowsOf('Pages')[0].querySelector('.palette-state')?.textContent).toBe('Page');
    expect(rowsOf('Pages')[0].querySelector('.michi-menu-where')).toBeNull();
    // Jobs: by name, capped; a job's prompt is not searched.
    expect(rowsOf('Scheduled')).toHaveLength(5);
    expect(labelsOf('Scheduled')).toContain('Launch digest');
    expect(labelsOf('Scheduled')).not.toContain('Paper watch');
    // A job's row ends with how often it runs.
    const digest = rowsOf('Scheduled').find((row) => row.textContent?.includes('Launch digest'))!;
    expect(digest.querySelector('.palette-state')?.textContent).toBe('Every hour');
    expect(digest.querySelector('.michi-menu-where')).toBeNull();
  });

  it('opens the page picked, and the job picked on the Scheduled page', () => {
    const setPage = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette activePage="home" setPage={setPage} onClose={onClose} />);
    fireEvent.change(input(), { target: { value: 'design' } });
    fireEvent.click(rowsOf('Pages')[0]);
    expect(data.openPagePane).toHaveBeenCalledWith({ pageId: 'p3', workspaceId: 'ws-a', backendConnectionId: 'local', title: 'Design notes' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.change(input(), { target: { value: 'paper' } });
    expect(groupNames()).not.toContain('Pages');
    fireEvent.click(rowsOf('Scheduled')[0]);
    expect(data.openJob).toHaveBeenCalledWith('j2');
    expect(setPage).toHaveBeenCalledWith('scheduled');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
