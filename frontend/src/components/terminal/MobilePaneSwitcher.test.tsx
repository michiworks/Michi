import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { TerminalListResponse } from 'michi-shared';
import type { ChatNodeState, Project } from '../../state/chatTypes';
import type { PaneItem } from '../../state/paneItems';
import { MobilePaneSwitcher } from './MobilePaneSwitcher';
import { usePublishFilePaneBar } from './filePaneBar';
import { fileBar } from '../../test/fileBar';
import { usePhonePaneLifecycle } from '../../state/usePhonePaneLifecycle';

const state = vi.hoisted(() => ({
  work: null as { total: number; restrictedCount: number; nodeId: string } | null,
  project: null as Project | null, nodes: {} as Record<string, ChatNodeState>,
  panes: [] as string[], items: {} as Record<string, PaneItem>, focused: 'root', open: vi.fn(), focus: vi.fn(), close: vi.fn(),
  launcher: vi.fn(), activate: vi.fn(), list: vi.fn(), review: vi.fn(), terminal: vi.fn(), branch: vi.fn(),
  electron: null as { listDirectory?: () => void } | null, tabs: undefined as string[] | undefined,
  questions: new Set<string>(),
  rename: vi.fn(), pin: vi.fn(), unpin: vi.fn(), archive: vi.fn(), deleteNode: vi.fn(), trim: vi.fn(), extract: vi.fn(),
}));
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => state.electron }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('../../services/api/terminals', () => ({ listTerminals: state.list }));
vi.mock('../../state/attention/waitingNodes', () => ({ useWaitingOnYouNodeIds: () => state.questions }));
vi.mock('../../state/chatStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../../state/chatStore')>();
  return { ...actual, useChatProjects: () => ({ activeProject: state.project, focusedNodeId: state.items[state.focused] ? null : state.focused }),
    useChatPanes: () => ({ openPanes: state.panes, tabPanes: state.tabs, focusedPane: state.focused, paneItems: state.items }),
    useChatActions: () => ({ openPane: state.open, focusPane: state.focus, closePane: state.close,
      openLauncherPane: state.launcher, activateLauncherPane: state.activate,
      openReviewPane: state.review, openTerminalPane: state.terminal, createBlankChild: state.branch,
      renameNode: state.rename, pinNode: state.pin, unpinNode: state.unpin, archiveNode: state.archive,
      deleteNode: state.deleteNode, trimNode: state.trim, extractNodeTree: state.extract }),
    useChatNodeReader: () => (id: string) => state.nodes[id],
    useStructuralSelector: (selector: (nodes: typeof state.nodes) => unknown) => selector(state.nodes),
  };
});
const menuProps = { title: 'root', titlePaneId: 'root', page: 'dashboard' as const, onNav: vi.fn(), workspaceControls: true,
  artifactsAsPages: false, toggleArtifacts: vi.fn() };
vi.mock('./backgroundWork/BackgroundWorkButton', () => ({ useBackgroundWorkIndicator: () => state.work }));
beforeEach(() => {
  state.work = null;
  state.questions = new Set();
  for (const action of [state.rename, state.pin, state.unpin, state.archive, state.deleteNode, state.trim, state.extract]) action.mockReset();
  state.open.mockReset(); state.focus.mockReset(); state.close.mockReset(); state.focused = 'root'; state.items = {};
  state.launcher.mockReset().mockReturnValue('pane:launcher:1');
  state.activate.mockReset().mockImplementation(async (id: string) => id);
  state.review.mockReset().mockReturnValue('pane:review:1'); state.terminal.mockReset().mockReturnValue('pane:terminal:1');
  state.branch.mockReset().mockResolvedValue('new-branch'); state.electron = null; state.tabs = undefined;
  state.list.mockReset().mockResolvedValue({ available: true, terminals: [] } satisfies TerminalListResponse);
  vi.mocked(toast.error).mockReset();
  state.panes = ['root', 'child'];
  state.nodes = Object.fromEntries(['root', 'child', 'closed', 'other', 'deleted'].map(id => [id, {
    nodeId: id, title: id, projectId: 'p', kind: 'chat', chatId: null, messages: [], followUps: [], status: 'idle',
    ...(id === 'deleted' ? { deletedAt: 1 } : {}),
  }])) as typeof state.nodes;
  state.project = { id: 'p', name: 'Test', chatIds: Object.keys(state.nodes), createdAt: 1, activeTreeId: 't',
    trees: [{ id: 't', rootNodeId: 'root', createdAt: 1, lastActiveAt: 1 }, { id: 'other-tree', rootNodeId: 'other', createdAt: 1, lastActiveAt: 1 }],
    edges: [{ source: 'root', target: 'child' }, { source: 'child', target: 'closed' }, { source: 'root', target: 'deleted' }, { source: 'root', target: 'other', kind: 'link' }],
  };
});

it('lists indented titles from the active tree, ignores links and deleted branches, and reopens a closed pane', () => {
  render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  expect(Array.from(list.querySelectorAll('.mobile-pane-row')).map(row => row.textContent)).toEqual(['root', 'child', 'closed']);
  expect(within(list).getByRole('button', { name: 'closed' }).style.getPropertyValue('--pane-depth')).toBe('2');
  expect(within(list).getByRole('button', { name: 'root' }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(within(list).getByRole('button', { name: 'closed' }));
  expect(state.open).toHaveBeenCalledWith('closed');
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Switch pane or view, root' }));
});

it('keeps blank branches reachable after their panes close', () => {
  const blank = (nodeId: string) => ({ nodeId, projectId: 'p', kind: 'chat', chatId: null, parentNodeId: 'root', messages: [], followUps: [], status: 'idle' }) as ChatNodeState;
  state.nodes = { ...state.nodes, blank: blank('blank'), shown: blank('shown') };
  state.project = { ...state.project!, chatIds: [...state.project!.chatIds, 'blank', 'shown'],
    edges: [...state.project!.edges, { source: 'root', target: 'blank' }, { source: 'root', target: 'shown' }] };
  state.panes = ['root', 'child', 'shown'];
  render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  expect(Array.from(list.querySelectorAll('.mobile-pane-row')).map(row => row.textContent)).toEqual(['root', 'child', 'closed', 'New branch', 'New branch']);
  expect(within(list).getAllByRole('button', { name: 'New branch' }).map(row => row.style.getPropertyValue('--pane-depth'))).toEqual(['1', '1']);
});

it('lists a Bot’s conversation only while its pane is open (owner 2026-12-18)', () => {
  const bot = (nodeId: string) => ({ ...state.nodes.child, nodeId, title: nodeId, botId: 'bot-1' }) as ChatNodeState;
  state.nodes = { ...state.nodes, 'bot-closed': bot('bot-closed'), 'bot-open': bot('bot-open') };
  state.project = { ...state.project!, chatIds: [...state.project!.chatIds, 'bot-closed', 'bot-open'],
    edges: [...state.project!.edges, { source: 'root', target: 'bot-closed' }, { source: 'root', target: 'bot-open' }] };
  state.panes = ['root', 'child', 'bot-open'];
  render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  expect(Array.from(list.querySelectorAll('.mobile-pane-row')).map(row => row.textContent)).toEqual(['root', 'child', 'closed', 'bot-open']);
});

it('opens with a single pane and shows the count when another chat opens', () => {
  state.project = { ...state.project!, edges: [] };
  state.panes = ['root'];
  const view = render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  expect(trigger.textContent).toBe('root');
  fireEvent.click(trigger);
  expect(screen.queryByRole('button', { name: 'Close root' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }));
  expect(menuProps.toggleArtifacts).toHaveBeenCalled();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  state.panes = ['root', 'child'];
  view.rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(trigger.textContent).toBe('root2');
});

it('opens background work for the counted chat and shows its restricted count', () => {
  state.work = { total: 3, restrictedCount: 2, nodeId: 'child' };
  const onWork = vi.fn();
  window.addEventListener('michi:open-background-work', onWork, { once: true });
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: /Background work.*3.*Restricted 2/ }));
  expect(onWork.mock.calls[0][0].detail).toEqual({ nodeId: 'child' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

it('keeps a working dot on the trigger while a pane other than the focused one streams', () => {
  const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  expect(trigger.dataset.working).toBeUndefined();
  state.nodes = { ...state.nodes, child: { ...state.nodes.child, status: 'streaming' } };
  rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(trigger.dataset.working).toBe('true');
  // The focused pane streaming is already on screen: no dot for it.
  state.nodes = { ...state.nodes, child: { ...state.nodes.child, status: 'idle' }, root: { ...state.nodes.root, status: 'streaming' } };
  rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(trigger.dataset.working).toBeUndefined();
});

it('focuses existing panes, supports keyboard navigation and dismisses outside', () => {
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.click(trigger);
  expect(document.activeElement?.textContent).toBe('root');
  fireEvent.keyDown(document, { key: 'ArrowDown' });
  expect(document.activeElement?.textContent).toBe('child');
  fireEvent.click(document.activeElement!);
  expect(state.focus).toHaveBeenCalledWith('child');
  fireEvent.click(trigger); fireEvent.keyDown(document, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole('navigation')).toBeNull();
  fireEvent.click(trigger); fireEvent.pointerDown(document.body);
  expect(screen.queryByRole('navigation')).toBeNull();
});

it('fades the closed list out as an inert ghost and returns focus at once', async () => {
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.click(trigger);
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  fireEvent.keyDown(document, { key: 'Escape' });
  // Not a layer any more (no role for escapeLayers, no taps, no focus), but
  // still on screen for its 110ms exit.
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(list.isConnected).toBe(true);
  expect(list.getAttribute('role')).toBeNull();
  expect(list.getAttribute('aria-hidden')).toBe('true');
  expect(list.hasAttribute('inert')).toBe(true);
  await waitFor(() => expect(list.isConnected).toBe(false));
});

it('keeps non-chat panes reachable and closes the list when the active tree changes', () => {
  state.panes.push('terminal');
  state.items.terminal = { id: 'terminal', kind: 'terminal', title: 'Build shell' } as PaneItem;
  const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  fireEvent.click(screen.getByRole('button', { name: 'Build shell' }));
  expect(state.focus).toHaveBeenCalledWith('terminal');
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, root' }));
  state.project = { ...state.project!, activeTreeId: 'other-tree' }; state.panes = ['other'];
  rerender(<MobilePaneSwitcher {...menuProps} />);
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.getByRole('button', { name: 'Switch pane or view, root' }).getAttribute('aria-expanded')).toBe('false');
});

it("carries the File pane on screen: Source in the bar, its actions and facts first in the menu", () => {
  state.panes.push('file'); state.focused = 'file';
  state.items.file = { id: 'file', kind: 'file', title: 'plan.md' } as PaneItem;
  const bar = fileBar();
  const Publish = () => { usePublishFilePaneBar('file', bar); return null; };
  render(<><Publish /><MobilePaneSwitcher {...menuProps} title="plan.md" titlePaneId="file" /></>);
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  expect(bar.source!.toggle).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Switch pane or view, plan.md' }));
  const file = screen.getByRole('group', { name: 'File' });
  expect(file.textContent).toBe('Copy pathdocs/design12 lines');
  expect(file.parentElement!.firstElementChild).toBe(file);
  fireEvent.click(within(file).getByRole('button', { name: 'Copy path' }));
  expect(bar.actions[0].run).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('group', { name: 'File' })).toBeNull();
});

describe('new branch motion', () => {
  const animate = vi.fn();
  const flights = () => document.body.querySelectorAll('.mobile-branch-flight');
  const addBranch = (id: string, createdAt?: number) => {
    state.nodes = { ...state.nodes, [id]: { ...state.nodes.child, nodeId: id, title: id } };
    state.project = { ...state.project!, chatIds: [...state.project!.chatIds, id], edges: [...state.project!.edges, { source: 'root', target: id, createdAt }] };
  };
  beforeEach(() => {
    animate.mockReset();
    animate.mockImplementation(() => ({ cancel: vi.fn(), onfinish: null }));
    Element.prototype.animate = animate;
  });
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).animate;
    delete document.documentElement.dataset.reduceMotion;
  });

  it('flies a background branch from the last tap to the switcher, which then pulses', () => {
    const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
    const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
    // jsdom has no PointerEvent, so fireEvent.pointerDown would drop the coordinates.
    fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 700 }));
    addBranch('tangent', Date.now());
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(flights()).toHaveLength(1);
    const flight = animate.mock.results[0].value as { onfinish: (() => void) | null };
    expect(animate.mock.contexts[0]).toBe(flights()[0]);
    expect((animate.mock.calls[0][0] as Keyframe[])[0].transform).toContain('translate(120px, 700px)');
    act(() => flight.onfinish?.());
    expect(flights()).toHaveLength(0);
    expect(animate.mock.contexts[1]).toBe(trigger.querySelector('.mobile-pane-icon'));
  });

  it('leaves foreground branches and reopened panes to the dashboard', () => {
    const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
    addBranch('opened', Date.now());
    state.focused = 'opened';
    rerender(<MobilePaneSwitcher {...menuProps} />);
    addBranch('restored');
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(flights()).toHaveLength(0);
    expect(animate).not.toHaveBeenCalled();
  });

  it('plays nothing under reduced motion: no flight, no tint on the switcher', () => {
    document.documentElement.dataset.reduceMotion = 'on';
    const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
    addBranch('tangent', Date.now());
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(flights()).toHaveLength(0);
    expect(animate).not.toHaveBeenCalled();
  });
});

it('keeps tree rows and their title free of close actions, with a separator before other panes', () => {
  state.panes.push('other', 'review');
  state.items.review = { id: 'review', kind: 'review', title: 'Review' } as PaneItem;
  render(<MobilePaneSwitcher {...menuProps} />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.contextMenu(trigger, { clientX: 10, clientY: 10 });
  expect(document.querySelector('[data-menu-item="close"]')).toBeNull();
  fireEvent.click(trigger);
  const list = screen.getByRole('dialog', { name: 'Branches and panes' });
  for (const name of ['root', 'child', 'closed']) {
    expect(within(list).queryByRole('button', { name: `Close ${name}` })).toBeNull();
    fireEvent.contextMenu(within(list).getByRole('button', { name }), { clientX: 10, clientY: 10 });
    expect(document.querySelector('[data-menu-item="close"]')).toBeNull();
  }
  expect(within(list).getByRole('separator').nextElementSibling?.textContent).toBe('other');
  fireEvent.click(within(list).getByRole('button', { name: 'Close other' }));
  expect(state.close).toHaveBeenCalledWith('other');
  expect(document.activeElement).toBe(within(list).getByRole('button', { name: 'closed' }));
  expect(screen.getByRole('navigation', { name: 'Branches and panes' })).toBeTruthy();
});

it('closes the last outside pane and lets the shell lifecycle restore the tree root', () => {
  state.panes = ['review']; state.focused = 'review';
  state.items.review = { id: 'review', kind: 'review', title: 'Review' } as PaneItem;
  function Shell() {
    usePhonePaneLifecycle(true);
    return <MobilePaneSwitcher {...menuProps} titlePaneId="review" />;
  }
  const view = render(<Shell />);
  const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
  fireEvent.contextMenu(trigger);
  expect(screen.getByRole('menuitem', { name: 'Close others' }).getAttribute('aria-disabled')).toBe('true');
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Close Review' }));
  expect(state.close).toHaveBeenCalledWith('review');
  state.panes = [];
  view.rerender(<Shell />);
  expect(state.open).toHaveBeenCalledWith('root');
});

describe('views and new panes', () => {
  const openMenu = async (props: Partial<typeof menuProps> = {}) => {
    const { unmount } = render(<MobilePaneSwitcher {...menuProps} {...props} />);
    const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
    fireEvent.click(trigger);
    // The Terminal tile's answer from the backend.
    await act(async () => {});
    return { trigger, unmount, list: screen.getByRole('dialog', { name: 'Branches and panes' }) };
  };
  const tiles = (list: HTMLElement) => Array.from(list.querySelectorAll('.mobile-pane-tiles button')).map(tile => tile.getAttribute('aria-label') ?? tile.textContent);

  it.each([
    [{}, ['Review', 'Terminal', 'Artifacts']],
    [{ artifactsAsPages: true }, ['Review', 'Terminal', 'Pages']],
  ])('offers Review, Terminal and Pages or Artifacts, and no Map (%o)', async (props, expected) => {
    const { list } = await openMenu(props);
    expect(tiles(list)).toEqual(expected);
    expect(within(list).queryByRole('button', { name: 'Map' })).toBeNull();
    expect(within(list).queryByRole('button', { name: 'New pane' })).toBeNull();
  });

  it.each([
    ['Review', () => state.review],
    ['Terminal', () => state.terminal],
  ] as const)('%s opens its pane directly, with no chooser, and closes the menu', async (label, action) => {
    const { trigger, list } = await openMenu();
    fireEvent.click(within(list).getByRole('button', { name: label }));
    expect(action()).toHaveBeenCalledTimes(1);
    expect(state.launcher).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('branches off the focused chat at its last message, as ⇧⌘T does, with no chooser', async () => {
    state.nodes.root = { ...state.nodes.root, messages: [{ id: 'm1', role: 'user', text: 'q', toolCalls: [], createdAt: 1 }, { id: 'm2', role: 'assistant', text: 'a', toolCalls: [], createdAt: 2 }] } as ChatNodeState;
    const { trigger, list } = await openMenu();
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Blank branch' })); });
    expect(state.branch).toHaveBeenCalledWith('root', { anchorMessageId: 'm2' });
    expect(state.launcher).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('branches off the tree root when the focused pane is not a chat', async () => {
    state.focused = 'pane:review:x'; state.items['pane:review:x'] = { id: 'pane:review:x', kind: 'review', title: 'Review' } as PaneItem;
    state.panes = ['root', 'pane:review:x'];
    const { list } = await openMenu();
    await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Blank branch' })); });
    expect(state.branch).toHaveBeenCalledWith('root', undefined);
  });

  it('says why a choice failed to open', async () => {
    state.branch.mockRejectedValue(new Error('No chat is available to branch from'));
    state.review.mockImplementation(() => { throw new Error('No active project'); });
    const first = await openMenu();
    await act(async () => { fireEvent.click(within(first.list).getByRole('button', { name: 'Blank branch' })); });
    expect(toast.error).toHaveBeenCalledWith('No chat is available to branch from');
    first.unmount();
    const again = await openMenu();
    fireEvent.click(within(again.list).getByRole('button', { name: 'Review' }));
    expect(toast.error).toHaveBeenCalledWith('No active project');
  });

  it('offers Files only where the app can list a local workspace\'s folders, through the chooser', async () => {
    const hidden = await openMenu();
    expect(within(hidden.list).queryByRole('button', { name: 'Files' })).toBeNull();
    hidden.unmount();
    state.electron = { listDirectory: vi.fn() };
    const { list, unmount } = await openMenu();
    expect(tiles(list)).toEqual(['Review', 'Terminal', 'Files', 'Artifacts']);
    fireEvent.click(within(list).getByRole('button', { name: 'Files' }));
    expect(state.launcher).toHaveBeenCalledTimes(1);
    expect(state.activate).toHaveBeenCalledWith('pane:launcher:1', 'files');
    unmount();
    state.project = { ...state.project!, backendConnectionId: 'remote' } as Project;
    const remote = await openMenu();
    expect(within(remote.list).queryByRole('button', { name: 'Files' })).toBeNull();
  });

  it.each([
    ['a terminal pane this window closed', () => { state.items['pane:terminal:old'] = { id: 'pane:terminal:old', kind: 'terminal', surfaceId: 's1', title: 'Terminal' } as PaneItem; }],
    ['a terminal the backend runs for another window', () => {
      state.list.mockResolvedValue({ available: true, terminals: [{ terminalId: 'other', instance: 'r', cwd: '/w', createdAt: 1, lastActiveAt: 1,
        exited: false, cols: 80, rows: 24, clients: { phone: 0, desktop: 1 } }] } satisfies TerminalListResponse);
    }],
  ])('opens the chooser from Terminal when there is %s to resume', async (_name, arrange) => {
    arrange();
    const { trigger, list } = await openMenu();
    fireEvent.click(within(list).getByRole('button', { name: 'Terminal' }));
    expect(state.launcher).toHaveBeenCalledTimes(1);
    expect(state.activate).not.toHaveBeenCalled();
    expect(state.terminal).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('does not offer a terminal open as another tab to resume, in single-page mode', async () => {
    state.items['pane:terminal:tab'] = { id: 'pane:terminal:tab', kind: 'terminal', surfaceId: 's2', title: 'Terminal' } as PaneItem;
    state.tabs = ['root', 'child', 'pane:terminal:tab'];
    const { list } = await openMenu();
    // The tab's own row is also named Terminal; this is the tile.
    fireEvent.click(list.querySelector<HTMLButtonElement>('.mobile-pane-tiles button[aria-label="Terminal"]')!);
    expect(state.terminal).toHaveBeenCalledTimes(1);
    expect(state.launcher).not.toHaveBeenCalled();
  });

  it('opens the chooser from Terminal before the backend answers, which may say it is off or list terminals', async () => {
    state.list.mockReturnValue(new Promise<TerminalListResponse>(() => {}));
    const { trigger, list } = await openMenu();
    const terminal = within(list).getByRole('button', { name: 'Terminal' });
    expect(terminal.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(terminal);
    expect(state.launcher).toHaveBeenCalledTimes(1);
    expect(state.activate).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    { reason: 'phone-off', response: { available: false, reason: 'phone-off', terminals: [] }, copy: /Settings › Phone access › Terminal/ },
    { reason: 'unsupported', response: { available: false, reason: 'unsupported', message: 'Terminals could not start on this machine.', terminals: [] },
      copy: /^Terminals could not start on this machine\.$/ },
  ] satisfies Array<{ reason: string; response: TerminalListResponse; copy: RegExp }>)('keeps Terminal off and says why under the tiles ($reason)', async ({ response, copy }) => {
    state.list.mockResolvedValue(response);
    const { trigger, list } = await openMenu();
    const terminal = within(list).getByRole('button', { name: 'Terminal' });
    expect(terminal.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(terminal.getAttribute('aria-describedby')!)?.textContent).toBe('Off');
    expect(terminal.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(terminal);
    expect(within(list).getByRole('note').textContent).toMatch(copy);
    expect(terminal.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(state.launcher).not.toHaveBeenCalled();
    fireEvent.click(terminal);
    expect(within(list).queryByRole('note')).toBeNull();
  });

  it('leaves the assistant with Pages or Artifacts only, and asks no backend about terminals', async () => {
    const { list } = await openMenu({ workspaceControls: false });
    expect(tiles(list)).toEqual(['Artifacts']);
    expect(within(list).queryByRole('button', { name: 'Blank branch' })).toBeNull();
    expect(state.list).not.toHaveBeenCalled();
  });
});


describe('row state', () => {
  const patch = (id: string, fields: Partial<ChatNodeState>) => {
    state.nodes = { ...state.nodes, [id]: { ...state.nodes[id], ...fields } };
  };
  const openList = async () => {
    const view = render(<MobilePaneSwitcher {...menuProps} />);
    fireEvent.click(screen.getByRole('button', { name: /^Switch pane or view, root/ }));
    await act(async () => {});
    return { ...view, list: screen.getByRole('dialog', { name: 'Branches and panes' }) };
  };
  const rowOf = (list: HTMLElement, title: string) => within(list).getByRole('button', { name: new RegExp(`^${title}(,|$)`) });
  const marks = (row: HTMLElement) => ({
    name: row.getAttribute('aria-label'),
    unread: row.querySelector('.sb-unread-dot')?.getAttribute('data-unread') ?? null,
    word: row.querySelector('.sb-attn')?.textContent ?? null,
    running: !!row.querySelector('.mobile-pane-status'),
  });

  it('marks only the unread conversation, before its heavier title, at any depth', async () => {
    patch('closed', { completionSeq: 2, seenCompletionSeq: 1 });
    const { list } = await openList();
    const row = rowOf(list, 'closed');
    expect(marks(row)).toEqual({ name: 'closed, unread', unread: 'self', word: null, running: false });
    const dot = row.querySelector('.sb-unread-dot')!;
    const title = row.querySelector<HTMLElement>('.mobile-pane-row-title')!;
    expect(dot.nextElementSibling).toBe(title);
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    expect(title.style.fontWeight).toBe('500');
    expect(title.style.color).toBe('var(--term-fg)');
    expect(row.style.getPropertyValue('--pane-depth')).toBe('2');
    expect(marks(rowOf(list, 'child'))).toEqual({ name: 'child', unread: 'none', word: null, running: false });
    expect(marks(rowOf(list, 'root'))).toEqual({ name: 'root', unread: 'none', word: null, running: false });
  });

  it('never marks the focused conversation unread, even with unseen completion facts', async () => {
    patch('root', { completionSeq: 2, seenCompletionSeq: 1 });
    const row = rowOf((await openList()).list, 'root');
    expect(marks(row)).toEqual({ name: 'root', unread: 'none', word: null, running: false });
    expect(row.querySelector<HTMLElement>('.mobile-pane-row-title')!.style.fontWeight).toBe('');
  });

  it.each([
    ['a permission', { pendingPermission: { requestId: 1, title: 'Run command?', options: [] } }],
    ['a turn question', { pendingUserInput: { requestId: 2, questions: [], answers: [] } }],
  ])('says Needs you instead of running for %s', async (_name, pending) => {
    patch('child', { status: 'streaming', ...pending });
    const { list } = await openList();
    const row = rowOf(list, 'child');
    expect(marks(row)).toEqual({ name: 'child, needs you', unread: 'none', word: 'Needs you', running: false });
    expect(row.querySelector('.sb-attn')!.getAttribute('aria-hidden')).toBe('true');
    expect((row.querySelector('.sb-attn') as HTMLElement).style.getPropertyValue('--sb-attn-fg')).toBe('var(--term-waiting-text)');
    expect(marks(rowOf(list, 'root')).word).toBeNull();
  });

  it('marks a question held open after the turn, and clears it when answered', async () => {
    state.questions = new Set(['closed']);
    const { list, rerender } = await openList();
    expect(marks(rowOf(list, 'closed'))).toEqual({ name: 'closed, needs you', unread: 'none', word: 'Needs you', running: false });
    state.questions = new Set();
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(marks(rowOf(list, 'closed'))).toEqual({ name: 'closed', unread: 'none', word: null, running: false });
  });

  it('uses the sidebar Failed word for an unseen failure alongside its unread mark', async () => {
    const now = Date.now();
    patch('child', { status: 'error', errorCompletedAt: now - 1000, viewedAt: now - 2000, lastAssistantAt: now - 1500 });
    const row = rowOf((await openList()).list, 'child');
    expect(marks(row)).toEqual({ name: 'child, unread, last turn failed', unread: 'self', word: 'Failed', running: false });
    expect(row.querySelector('[data-status]')).toBeNull();
    expect((row.querySelector('.sb-attn') as HTMLElement).style.getPropertyValue('--sb-attn-fg')).toBe('var(--term-danger-text)');
  });

  it.each([
    ['already seen', 'child', (now: number) => ({ errorCompletedAt: now - 1000, viewedAt: now - 1000 })],
    ['older than seven days', 'child', (now: number) => ({ errorCompletedAt: now - 7 * 24 * 60 * 60 * 1000 - 1000 })],
    ['an interruption', 'child', (now: number) => ({ errorCompletedAt: now - 1000, errorKind: 'auth' })],
    ['on the focused row', 'root', (now: number) => ({ errorCompletedAt: now - 1000 })],
  ])('shows no failure mark when %s', async (_name, id, facts) => {
    patch(id, { status: 'error', ...facts(Date.now()) });
    expect(marks(rowOf((await openList()).list, id))).toEqual({ name: id, unread: 'none', word: null, running: false });
  });

  it('says Paused for a turn that will resume after sign-in', async () => {
    patch('child', { status: 'error', errorPlan: { reason: 'auth', at: Date.now(), n: 1, of: 3 } });
    const row = rowOf((await openList()).list, 'child');
    expect(marks(row)).toEqual({ name: 'child, paused until signed in', unread: 'none', word: 'Paused', running: false });
    expect((row.querySelector('.sb-attn') as HTMLElement).style.getPropertyValue('--sb-attn-fg')).toBe('var(--term-waiting-text)');
  });

  it('keeps the running dot after the title with a spoken working state', async () => {
    patch('child', { status: 'streaming' });
    const row = rowOf((await openList()).list, 'child');
    expect(marks(row)).toEqual({ name: 'child, working', unread: 'none', word: null, running: true });
    const dot = row.querySelector('.mobile-pane-status')!;
    expect(dot.previousElementSibling).toBe(row.querySelector('.mobile-pane-row-title'));
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    expect(dot.classList.contains('term-dot-i--run')).toBe(true);
  });

  it.each(['review', 'terminal'] as const)('keeps a non-chat %s pane free of conversation marks', async kind => {
    state.panes = [...state.panes, 'extra'];
    state.items.extra = { id: 'extra', kind, title: 'Extra pane' } as PaneItem;
    patch('extra', { ...state.nodes.child, nodeId: 'extra', completionSeq: 2, seenCompletionSeq: 1 });
    state.questions = new Set(['extra']);
    const row = rowOf((await openList()).list, 'Extra pane');
    expect(marks(row)).toEqual({ name: 'Extra pane', unread: null, word: null, running: false });
    expect(row.children).toHaveLength(1);
  });

  it('keeps browser panes out of the list even when a question shares their id', async () => {
    state.panes = [...state.panes, 'browser'];
    state.items.browser = { id: 'browser', kind: 'browser', title: 'Browser' } as PaneItem;
    state.questions = new Set(['browser']);
    const { list } = await openList();
    expect(within(list).queryByRole('button', { name: 'Browser' })).toBeNull();
    expect(marks(rowOf(list, 'root')).name).toBe('root');
  });

  it('tints the existing closed chevron for another waiting row even with one open pane', async () => {
    state.panes = ['root'];
    state.questions = new Set(['closed']);
    const { rerender } = render(<MobilePaneSwitcher {...menuProps} />);
    const trigger = screen.getByRole('button', { name: 'Switch pane or view, root, another conversation needs you' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.dataset.waiting).toBe('true');
    expect(trigger.querySelector('.mobile-pane-chevron')?.getAttribute('aria-hidden')).toBe('true');
    expect(trigger.querySelector('.mobile-pane-icon')).toBeNull();
    // Only another listed conversation counts; the focused one is already visible.
    state.questions = new Set(['root', 'other']);
    rerender(<MobilePaneSwitcher {...menuProps} />);
    expect(trigger.dataset.waiting).toBeUndefined();
    expect(trigger.getAttribute('aria-label')).toBe('Switch pane or view, root');
  });

  it('keeps the live line while a different row needs you', () => {
    patch('child', { status: 'streaming' });
    state.questions = new Set(['closed']);
    render(<MobilePaneSwitcher {...menuProps} />);
    const trigger = screen.getByRole('button', { name: 'Switch pane or view, root, another conversation needs you' });
    expect(trigger.dataset.working).toBe('true');
    expect(trigger.dataset.waiting).toBe('true');
    expect(trigger.querySelector('.mobile-pane-trigger__live')).not.toBeNull();
  });
});


describe('conversation menus', () => {
  beforeEach(() => { document.documentElement.dataset.reduceMotion = 'on'; });
  afterEach(() => { delete document.documentElement.dataset.reduceMotion; });

  /** An item by its label; a mouse window's menu puts the shortcut after it. */
  const labelled = (label: string) => (name: string) => name.startsWith(label);
  const item = (label: string) => screen.getByRole('menuitem', { name: labelled(label) });

  const openRowMenu = async (name: string, props: Partial<Parameters<typeof MobilePaneSwitcher>[0]> = {}) => {
    render(<MobilePaneSwitcher {...menuProps} {...props} />);
    const trigger = screen.getByRole('button', { name: 'Switch pane or view, root' });
    fireEvent.click(trigger);
    await act(async () => {});
    const list = screen.getByRole('dialog', { name: 'Branches and panes' });
    const row = within(within(list).getByRole('navigation', { name: 'Branches and panes' })).getByRole('button', { name });
    fireEvent.contextMenu(row, { clientX: 20, clientY: 80 });
    return { trigger, list, row };
  };

  it('offers the branch menu on a closed in-tree chat, without selection or close actions', async () => {
    const { trigger, row } = await openRowMenu('closed');
    expect(row.parentElement!.getAttribute('data-context-target')).toBe('');
    for (const name of ['Rename…', 'Pin', 'Branch new chat', 'Extract as new thread', 'Trim chat', 'Archive', 'Delete subtree']) {
      expect(item(name)).toBeTruthy();
    }
    expect(screen.queryByRole('menuitem', { name: labelled('Select') })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /^Close/ })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(state.open).not.toHaveBeenCalled();
    fireEvent.click(item('Pin'));
    expect(state.pin).toHaveBeenCalledWith('closed');
  });

  it('gives the root the builder’s protected menu', async () => {
    await openRowMenu('root');
    expect(item('Rename…')).toBeTruthy();
    expect(item('Delete subtree (root protected)').getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('menuitem', { name: labelled('Pin') })).toBeNull();
  });

  it.each(['child', 'closed'])('opens %s from its menu and returns to the conversation', async name => {
    const onNav = vi.fn();
    const { trigger } = await openRowMenu(name, { page: 'map', onNav });
    fireEvent.click(item('Open in pane'));
    expect(name === 'child' ? state.focus : state.open).toHaveBeenCalledWith(name);
    expect(onNav).toHaveBeenCalledWith('dashboard');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('renames once through the existing field, keeping the title menu open', async () => {
    const { trigger, list } = await openRowMenu('child');
    fireEvent.click(item('Rename…'));
    const input = within(list).getByRole('textbox', { name: 'Conversation title' });
    expect(document.activeElement).toBe(input);
    expect(document.querySelector('[role="menu"], [data-phone-menu]')).toBeNull();
    // Focusing a portalled row menu or its field must not dismiss the list.
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.pointerDown(input);
    fireEvent.click(input);
    expect(state.open).not.toHaveBeenCalled();
    expect(state.focus).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '  Better plan  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(state.rename).toHaveBeenCalledExactlyOnceWith('child', 'Better plan');
    expect(within(list).queryByRole('textbox')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(within(list).getByRole('button', { name: 'child' }));
  });

  it('Escape cancels only rename and returns focus to its row', async () => {
    const { trigger, list } = await openRowMenu('closed');
    fireEvent.click(item('Rename…'));
    const input = within(list).getByRole('textbox', { name: 'Conversation title' });
    fireEvent.change(input, { target: { value: 'Discarded name' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(state.rename).not.toHaveBeenCalled();
    expect(within(list).queryByRole('textbox')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(within(list).getByRole('button', { name: 'closed' }));
  });

  it('leaves IME and text navigation keys to the rename field', async () => {
    const { trigger, list } = await openRowMenu('child');
    fireEvent.click(item('Rename…'));
    const input = within(list).getByRole('textbox', { name: 'Conversation title' });
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Home' });
    expect(document.activeElement).toBe(input);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(state.rename).not.toHaveBeenCalled();
  });

  it.each(['body', 'button'])('saves before an outside tap on a %s dismisses the title menu', async target => {
    const { trigger, list } = await openRowMenu('child');
    fireEvent.click(item('Rename…'));
    const input = within(list).getByRole('textbox', { name: 'Conversation title' });
    fireEvent.change(input, { target: { value: 'Saved on blur' } });
    const outside = target === 'body' ? document.body : document.body.appendChild(document.createElement('button'));
    try {
      fireEvent.pointerDown(outside);
      if (outside !== document.body) outside.focus();
      expect(state.rename).toHaveBeenCalledExactlyOnceWith('child', 'Saved on blur');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      if (outside !== document.body) expect(document.activeElement).toBe(outside);
    } finally {
      if (outside !== document.body) outside.remove();
    }
  });

  it('keeps Close and Close others for a pane outside the tree', async () => {
    state.panes = [...state.panes, 'review'];
    state.items.review = { id: 'review', kind: 'review', title: 'Review' } as PaneItem;
    const { row } = await openRowMenu('Review');
    expect(row.parentElement!.getAttribute('data-context-target')).toBe('');
    expect(screen.getByRole('menuitem', { name: 'Close' })).toBeTruthy();
    expect(item('Close others')).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: labelled('Rename…') })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close' }));
    expect(state.close).toHaveBeenCalledWith('review');
  });
});
