import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import TerminalShell from './TerminalShell';
import { PrefsProvider } from '../../state/prefs';
import { AgentDomainProvider } from '../../state/agentDomain';
import { clearRemoteRecoveryIssue, getRemoteRecoveryIssues, reportRemoteRecoveryFailure, REMOTE_RECOVERY_GRACE_MS } from '../../state/remoteRecovery';
import { closeRemoteAuthentication, completeRemoteAuthentication, requestRemoteAuthentication } from '../../state/remoteAuthentication';
import { remoteSignInLabel } from 'michi-shared';
import { openBackgroundWork } from './backgroundWork/backgroundWorkEvents';
import { leaveOverlaysEvent } from '../../state/appEvents';

function renderShell() {
  return render(<PrefsProvider><AgentDomainProvider><TerminalShell /></AgentDomainProvider></PrefsProvider>);
}

// The panel is W2-F1a's (DESIGN-v2 §1.3): the shell only asks it to toggle or
// close. A fake stands in for its API and its host, so these tests are about
// what the shell's keys ask for.
const panelFake = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const fake = {
    open: false,
    toggles: [] as string[],
    closes: 0,
    sources: new Map<string, (target: { kind: string; id: string; messageId?: string }) => boolean>(),
    notify: () => { for (const listener of [...listeners]) listener(); },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    reset: () => { fake.open = false; fake.toggles = []; fake.closes = 0; fake.sources.clear(); },
  };
  return fake;
});
vi.mock('../../state/companion/companionPanel', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../state/companion/companionPanel');
  return {
    ...actual,
    toggleCompanionPanel: (tab: string) => { panelFake.toggles.push(tab); panelFake.open = !panelFake.open; panelFake.notify(); },
    closeCompanionPanel: () => { panelFake.closes += 1; panelFake.open = false; panelFake.notify(); },
    registerCompanionOpenSource: (area: string, open: (target: { kind: string; id: string }) => boolean) => {
      panelFake.sources.set(area, open);
      return () => { if (panelFake.sources.get(area) === open) panelFake.sources.delete(area); };
    },
  };
});
vi.mock('./companion/CompanionPanel', () => ({
  CompanionPanelHost: function FakePanelHost() {
    const open = React.useSyncExternalStore(panelFake.subscribe, () => panelFake.open);
    return open ? <aside aria-label="Michi" data-assistant-panel="" data-companion-panel=""><button type="button">Send</button></aside> : null;
  },
}));

vi.mock('../RemoteAuthenticationTerminal', () => ({ default: () => <div>Authentication terminal</div> }));
// Panes render as stand-ins: these tests are about the shell's keys.
vi.mock('./TPane', () => ({ default: ({ nodeId }: { nodeId: string }) => <div data-testid={`tpane-${nodeId}`} /> }));
vi.mock('./pages/Map', () => ({ default: () => <div data-testid="map-page" /> }));

const closePaneSpy = vi.hoisted(() => vi.fn());
const createBlankChildSpy = vi.hoisted(() => vi.fn());
const openLauncherPaneSpy = vi.hoisted(() => vi.fn(() => 'pane:launcher:l1'));
const openTerminalPaneSpy = vi.hoisted(() => vi.fn(() => 'pane:terminal:t1'));
const cancelStreamSpy = vi.hoisted(() => vi.fn());
const clearSelectionSpy = vi.hoisted(() => vi.fn());
const clearTreeSelectionSpy = vi.hoisted(() => vi.fn());
const platformState = vi.hoisted(() => ({ isMac: true }));
const shortcutPrefs = vi.hoisted(() => ({ overrides: {} as Record<string, string | null>, setPref: vi.fn() }));
vi.mock('../../state/keymap', async () => {
  const actual = await vi.importActual<typeof import('../../state/keymap')>('../../state/keymap');
  return { ...actual, useKeymap: () => actual.resolveKeymap(shortcutPrefs.overrides) };
});
const storeState = vi.hoisted(() => ({
  nodes: {} as Record<string, { nodeId: string; title: string; status: string }>,
  projectId: 'p1',
  chatIds: ['n1', 'n2'] as string[],
  activeTreeId: null as string | null,
  focusedPane: null as string | null,
  openPanes: [] as string[],
  selection: new Set<string>(),
  treeSelection: new Set<string>(),
}));

vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<any>('../../state/chatStore');
  return {
    ...actual,
    useChatStore: () => ({
      activeProject: { id: storeState.projectId, name: 'P', artifacts: [], trees: [], chatIds: storeState.chatIds, edges: [], activeTreeId: storeState.activeTreeId, createdAt: 0 },
      activeProjectId: storeState.projectId,
      projects: [],
      openPanes: storeState.openPanes, focusedPane: storeState.focusedPane, focusedNodeId: null,
      selection: storeState.selection,
      nodes: {},
      hydrated: true,
      treeSelection: storeState.treeSelection,
      cancelStream: cancelStreamSpy,
      clearSelection: clearSelectionSpy,
      clearTreeSelection: clearTreeSelectionSpy, selectAllTrees: () => {},
      restoreLastDeletion: () => null, openPane: () => {}, closePane: closePaneSpy,
      createThread: () => {}, createBlankChild: createBlankChildSpy,
      focusPane: () => {}, selectProject: () => {}, createProject: () => {},
      // Home's composer (rendered by TerminalShell) reads these at render time.
      availableModes: [], agentStatus: null, refreshAgentStatus: () => {},
      sendMessage: () => {}, createContext: () => {},
    }),
    useChatProjects: () => ({
      activeProject: { id: storeState.projectId, name: 'P', artifacts: [], trees: [], chatIds: storeState.chatIds, edges: [], activeTreeId: storeState.activeTreeId, createdAt: 0 },
      activeProjectId: storeState.projectId,
      projects: [],
      order: [],
      edges: [],
      theme: 'light',
      availableModes: [],
      agentStatus: null,
      warmFailedError: null,
      focusedNodeId: null,
      selection: storeState.selection,
      hydrated: true,
      treeSelection: storeState.treeSelection,
    }),
    useChatPanes: () => ({
      openPanes: storeState.openPanes,
      focusedPane: storeState.focusedPane,
      focusNonce: 0,
      paneItems: {},
      viewMode: 'single' as const,
    }),
    useChatActions: () => ({
      createProject: () => Promise.resolve('p1'),
      enterChatsWorkspace: () => Promise.resolve('chats-default'),
      focusPane: () => {},
      closePane: closePaneSpy,
      openPane: () => {},
      createBlankChild: createBlankChildSpy,
      openLauncherPane: openLauncherPaneSpy,
      openTerminalPane: openTerminalPaneSpy,
      restoreLastDeletion: () => null,
      cancelStream: cancelStreamSpy,
      clearSelection: clearSelectionSpy,
      clearTreeSelection: clearTreeSelectionSpy,
      selectAllTrees: () => {},
    }),
    useChatNodesSnapshot: () => ({}),
    useNodesSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({}),
    useStructuralSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({}),
    useChatNode: () => null,
    useChatNodeReader: () => (id: string) => storeState.nodes[id],
    chatLabel: () => '',
  };
});

vi.mock('./backgroundWork/BackgroundWorkDrawer', () => ({
  default: ({ open, request, requestSeq, onClose }: { open: boolean; request: { nodeId: string; focus?: unknown }; requestSeq: number; onClose: () => void }) => open
    ? <div role="dialog" aria-label="Background work">{`${request.nodeId} ${JSON.stringify(request.focus ?? null)} #${requestSeq}`}<button onClick={onClose}>close drawer</button></div>
    : null,
}));

// The useNodesSelector mock above answers {} to every selector; the button has its own tests.
vi.mock('./backgroundWork/BackgroundWorkButton', () => ({ default: () => null, useBackgroundWorkIndicator: () => null }));

const artifactRequests = vi.hoisted(() => [] as string[]);
vi.mock('./ArtifactsDrawer', () => ({
  default: function ArtifactsDrawerStub({ open, openArtifactId, onOpenArtifactHandled, onClose }: {
    open: boolean; openArtifactId?: string | null; onOpenArtifactHandled?: () => void; onClose: () => void;
  }) {
    React.useEffect(() => {
      if (!openArtifactId) return;
      artifactRequests.push(openArtifactId);
      onOpenArtifactHandled?.();
    }, [openArtifactId, onOpenArtifactHandled]);
    return open ? <div role="dialog" aria-label="Artifacts"><button onClick={onClose}>close artifacts</button></div> : null;
  },
}));

// The page picker stands in for the drawer where the workspace's backend has unified pages.
const unifiedPagesState = vi.hoisted(() => ({ supported: false, asked: [] as Array<string | null | undefined> }));
vi.mock('../../state/unifiedPages', () => ({
  useUnifiedPages: (connectionId: string | null | undefined) => { unifiedPagesState.asked.push(connectionId); return unifiedPagesState.supported; },
}));
vi.mock('./pageview/PagePicker', () => ({
  default: ({ onClose, closeAtOnce }: { onClose: () => void; closeAtOnce: () => void }) => (
    <div role="dialog" aria-label="Pages"><button onClick={onClose}>close pages</button><button onClick={closeAtOnce}>open a page</button></div>
  ),
}));

vi.mock('./useTerminalColors', () => ({
  useTerminalColors: () => ({}),
}));

// The ⌘J assistant never answers here: the panel stays on its skeleton.
vi.mock('../../services/api/assistant', async () => {
  const actual = await vi.importActual<typeof import('../../services/api/assistant')>('../../services/api/assistant');
  return { ...actual, fetchAssistant: () => new Promise(() => {}) };
});

vi.mock('../../lib/platform', async () => {
  const actual = await vi.importActual<typeof import('../../lib/platform')>('../../lib/platform');
  return {
    ...actual,
    get IS_MAC() { return platformState.isMac; },
  };
});

vi.mock('../../state/prefs', async () => {
  const actual = await vi.importActual<any>('../../state/prefs');
  return {
    ...actual,
    usePrefs: () => ({
      prefs: actual.DEFAULT_PREFS,
      setPref: shortcutPrefs.setPref,
    }),
  };
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  panelFake.reset();
  closePaneSpy.mockReset();
  createBlankChildSpy.mockReset();
  openTerminalPaneSpy.mockClear();
  openLauncherPaneSpy.mockClear();
  createBlankChildSpy.mockResolvedValue('child');
  clearSelectionSpy.mockReset();
  clearTreeSelectionSpy.mockReset();
  platformState.isMac = true;
  shortcutPrefs.overrides = {};
  cancelStreamSpy.mockReset();
  storeState.nodes = {};
  shortcutPrefs.setPref.mockClear();
  storeState.projectId = 'p1';
  storeState.chatIds = ['n1', 'n2'];
  storeState.activeTreeId = null;
  storeState.focusedPane = null;
  storeState.openPanes = [];
  storeState.selection = new Set();
  storeState.treeSelection = new Set();
});
afterEach(() => {
  act(() => { for (const issue of getRemoteRecoveryIssues()) clearRemoteRecoveryIssue(issue.connectionId); });
  vi.useRealTimers();
});

describe('TerminalShell background work drawer', () => {
  it('opens only on request, with the requested scope and focus, and hides native surfaces', async () => {
    renderShell();
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull();
    act(() => openBackgroundWork({ nodeId: 'n1', focus: { kind: 'subagent', sessionId: 's1' } }));
    const dialog = await screen.findByRole('dialog', { name: 'Background work' });
    expect(dialog.textContent).toContain('n1 {"kind":"subagent","sessionId":"s1"} #1');
    expect(document.documentElement.dataset.nativeSurfacesVisible).toBe('false');
    act(() => openBackgroundWork({ nodeId: 'n2' }));
    expect(screen.getByRole('dialog', { name: 'Background work' }).textContent).toContain('n2 null #2');
    fireEvent.click(screen.getByText('close drawer'));
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull();
  });

  it('closes when the active workspace no longer owns the conversation', async () => {
    const { rerender } = renderShell();
    act(() => openBackgroundWork({ nodeId: 'n1' }));
    expect(await screen.findByRole('dialog', { name: 'Background work' })).toBeTruthy();
    // Another workspace becomes active (keyboard switch while the modal is open).
    storeState.projectId = 'p2';
    storeState.chatIds = ['n9'];
    rerender(<PrefsProvider><AgentDomainProvider><TerminalShell /></AgentDomainProvider></PrefsProvider>);
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull();
    // Coming back does not reopen the old request.
    storeState.projectId = 'p1';
    storeState.chatIds = ['n1', 'n2'];
    rerender(<PrefsProvider><AgentDomainProvider><TerminalShell /></AgentDomainProvider></PrefsProvider>);
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull();
    // A request for a conversation this workspace does not own never opens.
    act(() => openBackgroundWork({ nodeId: 'n9' }));
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull();
  });

  it('closes, with Artifacts, when a notification opens its target', async () => {
    renderShell();
    act(() => openBackgroundWork({ nodeId: 'n1', focus: { kind: 'workflow', runKey: 'r1' } }));
    act(() => { window.dispatchEvent(new CustomEvent('michi:toggle-artifacts', { detail: null })); });
    expect(await screen.findByRole('dialog', { name: 'Background work' })).toBeTruthy();
    expect(await screen.findByRole('dialog', { name: 'Artifacts' })).toBeTruthy();
    act(() => leaveOverlaysEvent.dispatch({}));
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Artifacts' })).toBeNull();
  });

  it('ignores malformed requests', () => {
    renderShell();
    act(() => { window.dispatchEvent(new CustomEvent('michi:open-background-work', { detail: { focus: { kind: 'subagent', sessionId: 's1' } } })); });
    expect(screen.queryByRole('dialog', { name: 'Background work' })).toBeNull();
  });
});

describe('TerminalShell artifacts drawer', () => {
  it('opens on an artifact another surface asks for, once', async () => {
    artifactRequests.length = 0;
    renderShell();
    act(() => { window.dispatchEvent(new CustomEvent('michi:toggle-artifacts', { detail: { artifactId: 'a1' } })); });
    expect(await screen.findByRole('dialog', { name: 'Artifacts' })).toBeTruthy();
    await waitFor(() => expect(artifactRequests).toEqual(['a1']));
    act(() => { window.dispatchEvent(new CustomEvent('michi:toggle-artifacts', { detail: { artifactId: 'a1' } })); });
    expect(screen.getByRole('dialog', { name: 'Artifacts' })).toBeTruthy();
    await waitFor(() => expect(artifactRequests).toEqual(['a1', 'a1']));

    fireEvent.click(screen.getByText('close artifacts'));
    expect(screen.queryByRole('dialog', { name: 'Artifacts' })).toBeNull();
    act(() => { window.dispatchEvent(new CustomEvent('michi:toggle-artifacts')); });
    expect(await screen.findByRole('dialog', { name: 'Artifacts' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(artifactRequests).toEqual(['a1', 'a1']);
  });
});

describe('TerminalShell page picker', () => {
  afterEach(() => { unifiedPagesState.supported = false; });

  it('opens the page picker for the Artifacts toggle where the backend keeps Artifacts as pages', async () => {
    unifiedPagesState.supported = true;
    renderShell();
    expect(unifiedPagesState.asked).toContain('local');
    fireEvent.keyDown(window, { key: 'A', metaKey: true, shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Pages' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Artifacts' })).toBeNull();
    // The same toggle closes it; so does a pick, at once.
    fireEvent.keyDown(window, { key: 'A', metaKey: true, shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Pages' })).toBeNull();
    act(() => { window.dispatchEvent(new CustomEvent('michi:toggle-artifacts')); });
    fireEvent.click(await screen.findByText('open a page'));
    expect(screen.queryByRole('dialog', { name: 'Pages' })).toBeNull();
  });

  it('still opens the drawer on one artifact another surface asks for', async () => {
    unifiedPagesState.supported = true;
    artifactRequests.length = 0;
    renderShell();
    act(() => { window.dispatchEvent(new CustomEvent('michi:toggle-artifacts', { detail: { artifactId: 'a7' } })); });
    expect(await screen.findByRole('dialog', { name: 'Artifacts' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Pages' })).toBeNull();
    await waitFor(() => expect(artifactRequests).toEqual(['a7']));
  });

  it('keeps the drawer for a backend without unified pages', async () => {
    renderShell();
    fireEvent.keyDown(window, { key: 'A', metaKey: true, shiftKey: true });
    expect(await screen.findByRole('dialog', { name: 'Artifacts' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Pages' })).toBeNull();
  });
});

describe('TerminalShell pane cycling', () => {
  // jsdom has no CSS.escape.
  if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value });

  it.each([false, true])('moves the caret with the pane (backwards=%s)', async (backwards) => {
    storeState.openPanes = ['n1', 'n2'];
    storeState.focusedPane = 'n1';
    renderShell();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const grid = document.createElement('div');
    grid.className = 'terminal-dashboard';
    grid.innerHTML = '<div data-node-id="n2"><div class="terminal-pane"><div class="terminal-pane__transcript"></div><div class="terminal-composer"><div role="textbox" contenteditable="true"></div></div></div></div>';
    document.body.append(grid);
    try {
      fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: backwards });
      await act(async () => { await vi.advanceTimersByTimeAsync(40); });
      expect(document.activeElement).toBe(grid.querySelector('[contenteditable]'));
    } finally { grid.remove(); }
  });
});

describe('TerminalShell shortcuts', () => {
  it('hides native browser surfaces and blocks workspace shortcuts while remote sign-in is open', async () => {
    storeState.focusedPane = 'L';
    storeState.selection = new Set(['node-1']);
    const view = renderShell();
    try {
      fireEvent.keyDown(window, { key: '1', metaKey: true });
      expect(document.documentElement.dataset.nativeSurfacesVisible).toBe('true');
      act(() => requestRemoteAuthentication({ key: 'shell-auth', target: { scope: 'local', host: 'box' } }, true));
      await screen.findByRole('dialog', { name: remoteSignInLabel() });
      expect(document.documentElement.dataset.nativeSurfacesVisible).toBe('false');
      fireEvent.keyDown(window, { key: 'w', metaKey: true });
      expect(closePaneSpy).not.toHaveBeenCalled();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: remoteSignInLabel() })).toBeNull();
      expect(document.documentElement.dataset.nativeSurfacesVisible).toBe('true');
      expect(clearSelectionSpy).not.toHaveBeenCalled();
      fireEvent.keyDown(window, { key: 'w', metaKey: true });
      expect(closePaneSpy).toHaveBeenCalledWith('L');
    } finally { view.unmount(); closeRemoteAuthentication(); completeRemoteAuthentication('shell-auth'); }
  });

  it('keeps pane shortcuts and Escape from changing the workspace behind remote connection details', () => {
    storeState.focusedPane = 'L';
    storeState.selection = new Set(['node-1']);
    storeState.treeSelection = new Set(['tree-1']);
    reportRemoteRecoveryFailure({ id: 'remote-c', name: 'build+', sshHost: 'build+', transport: 'ssh', hasToken: true, createdAt: 1, updatedAt: 1 }, new Error('offline'));
    vi.setSystemTime(Date.now() + REMOTE_RECOVERY_GRACE_MS);
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: /Remote connection details:/ }));
    expect(screen.getByRole('dialog', { name: 'Remote connections' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    expect(closePaneSpy).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Remote connections' })).toBeNull();
    expect(clearSelectionSpy).not.toHaveBeenCalled();
    expect(clearTreeSelectionSpy).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(clearSelectionSpy).toHaveBeenCalledOnce();
    expect(clearTreeSelectionSpy).toHaveBeenCalledOnce();
  });

  it('Cmd+; no longer dispatches michi:toggle-artifacts', () => {
    renderShell();
    const spy = vi.fn();
    window.addEventListener('michi:toggle-artifacts', spy);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: ';', metaKey: true, bubbles: true,
      }));
    } finally {
      window.removeEventListener('michi:toggle-artifacts', spy);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  // Like the chords a Browser pane passes on: ⌘ or Ctrl, not both, so
  // macOS keeps ⌃⌘F (Toggle Full Screen) and the other ⌃⌘ system chords.
  it('leaves Ctrl+Cmd chords such as Ctrl+Cmd+F to the system', () => {
    storeState.focusedPane = 'L';
    storeState.openPanes = ['L', 'R'];
    renderShell();
    const find = vi.fn();
    window.addEventListener('michi:open-pane-find', find);
    try {
      const both = new KeyboardEvent('keydown', { key: 'f', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(both);
      expect(both.defaultPrevented).toBe(false);
      expect(find).not.toHaveBeenCalled();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true }));
      expect(find).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('michi:open-pane-find', find);
    }
  });

  it('uses Home as the chrome background fallback when Dashboard has no presented panes', () => {
    storeState.activeTreeId = 'tree-1';
    const { container } = renderShell();

    fireEvent.keyDown(window, {
      key: '1', metaKey: true, bubbles: true,
    });

    expect(container.querySelector('.home-page')).toBeTruthy();
    const topbar = container.querySelector<HTMLElement>('.terminal-topbar');
    expect(topbar).toBeTruthy();
    expect(topbar?.style.background).toBe('var(--term-chrome-bg, var(--term-bg))');
  });

  it('Shift+Cmd+A dispatches michi:toggle-artifacts', () => {
    renderShell();
    const spy = vi.fn();
    window.addEventListener('michi:toggle-artifacts', spy);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'a', metaKey: true, shiftKey: true, bubbles: true,
      }));
    } finally {
      window.removeEventListener('michi:toggle-artifacts', spy);
    }
    expect(spy).toHaveBeenCalledTimes(1);
  });

  // Regression: TPane auto-focuses its composer textarea when becoming
  // focused, so before this fix ⌘W was being swallowed by the isEditable
  // gate as soon as the user click-switched into a pane.
  it('Cmd+W closes the focused pane even when a textarea has focus', () => {
    storeState.focusedPane = 'L';
    storeState.openPanes = ['L', 'R'];
    renderShell();
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    ta.focus();
    expect(document.activeElement).toBe(ta);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'w', metaKey: true, bubbles: true,
      }));
    } finally {
      ta.remove();
    }
    expect(closePaneSpy).toHaveBeenCalledTimes(1);
    expect(closePaneSpy).toHaveBeenCalledWith('L');
  });

  // Regression: TPane refocuses its composer when a reply finishes, so the
  // branch chord was swallowed by the isEditable gate at the moment users want to branch.
  it('Cmd+Shift+T branches from the focused pane even when a textarea has focus', () => {
    storeState.focusedPane = 'L';
    renderShell();
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    ta.focus();
    let notPrevented: boolean;
    try {
      notPrevented = fireEvent.keyDown(window, { key: 'T', metaKey: true, shiftKey: true });
      // Focus must leave the parent's composer: the new pane mounts already
      // focused, so nothing else moves typing focus out of it.
      expect(document.activeElement).not.toBe(ta);
    } finally {
      ta.remove();
    }
    expect(notPrevented).toBe(false);
    expect(createBlankChildSpy).toHaveBeenCalledTimes(1);
    expect(createBlankChildSpy.mock.calls[0][0]).toBe('L');
  });

  // One command, one shortcut: the old ⌘⌥T no longer branches.
  it('Cmd+Option+T no longer branches', () => {
    storeState.focusedPane = 'L';
    renderShell();
    // macOS reports ⌥T as '†'.
    const notPrevented = fireEvent.keyDown(window, { key: '†', metaKey: true, altKey: true });
    expect(notPrevented).toBe(true);
    expect(createBlankChildSpy).not.toHaveBeenCalled();
  });

  it('Cmd+N opens Home even when a textarea has focus', () => {
    const { container } = renderShell();
    const topbar = () => container.querySelector<HTMLElement>('.terminal-topbar');
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    expect(topbar()?.dataset.page).toBe('dashboard');
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    ta.focus();
    let notPrevented: boolean;
    try {
      notPrevented = fireEvent.keyDown(window, { key: 'n', metaKey: true });
    } finally {
      ta.remove();
    }
    expect(notPrevented).toBe(false);
    expect(topbar()?.dataset.page).toBe('home');
    expect(openLauncherPaneSpy).not.toHaveBeenCalled();
  });

  it('Cmd+T opens a New pane on the Dashboard, from Home and from a focused textarea', () => {
    const { container } = renderShell();
    const topbar = () => container.querySelector<HTMLElement>('.terminal-topbar');
    fireEvent.keyDown(window, { key: 'n', metaKey: true });
    expect(topbar()?.dataset.page).toBe('home');
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    ta.focus();
    let notPrevented: boolean;
    try {
      notPrevented = fireEvent.keyDown(window, { key: 't', metaKey: true });
      // The launcher pane takes focus: typing must not stay in the old composer.
      expect(document.activeElement).not.toBe(ta);
    } finally {
      ta.remove();
    }
    expect(notPrevented).toBe(false);
    expect(openLauncherPaneSpy).toHaveBeenCalledTimes(1);
    expect(topbar()?.dataset.page).toBe('dashboard');
  });

  // On macOS, Ctrl+T in a text field is the system "transpose characters"
  // binding. Moving ⌘T/⇧⌘T above the isEditable gate must not steal it.
  it('leaves macOS Ctrl+N, Ctrl+T and Ctrl+Shift+T to a focused text field', () => {
    platformState.isMac = true;
    // focusedPane alone arms ⇧⌘T; leaving openPanes empty keeps a real TPane
    // (which needs CSS.highlights) out of the dashboard.
    storeState.focusedPane = 'L';
    const { container } = renderShell();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    ta.focus();
    let ctrlN: boolean;
    let ctrlT: boolean;
    let ctrlShiftT: boolean;
    try {
      ctrlN = fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
      ctrlT = fireEvent.keyDown(window, { key: 't', ctrlKey: true });
      ctrlShiftT = fireEvent.keyDown(window, { key: 'T', ctrlKey: true, shiftKey: true });
      expect(document.activeElement).toBe(ta);
    } finally {
      ta.remove();
    }
    expect(ctrlN).toBe(true);
    expect(ctrlT).toBe(true);
    expect(ctrlShiftT).toBe(true);
    expect(openLauncherPaneSpy).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLElement>('.terminal-topbar')?.dataset.page).toBe('dashboard');
    expect(createBlankChildSpy).not.toHaveBeenCalled();
  });

  it('Ctrl+` opens the workspace’s terminal, on macOS too and from a text field', () => {
    platformState.isMac = true;
    renderShell();
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    ta.focus();
    let notPrevented: boolean;
    try {
      notPrevented = fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true });
    } finally {
      ta.remove();
    }
    expect(notPrevented).toBe(false);
    expect(openTerminalPaneSpy).toHaveBeenCalledOnce();
  });

  it('leaves Ctrl+` to a focused terminal, and ⌘` to the system', () => {
    platformState.isMac = true;
    renderShell();
    const xterm = document.createElement('div');
    xterm.className = 'xterm';
    const input = document.createElement('textarea');
    xterm.appendChild(input);
    document.body.appendChild(xterm);
    input.focus();
    let inTerminal: boolean;
    try {
      inTerminal = fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true });
    } finally {
      xterm.remove();
    }
    const cmdBacktick = fireEvent.keyDown(window, { key: '`', code: 'Backquote', metaKey: true });
    expect(inTerminal).toBe(true);
    expect(cmdBacktick).toBe(true);
    expect(openTerminalPaneSpy).not.toHaveBeenCalled();
  });

  const navTo = (page: string) => act(() => { window.dispatchEvent(new CustomEvent('michi:nav-page', { detail: { page } })); });
  const topbarPage = (container: HTMLElement) => container.querySelector<HTMLElement>('.terminal-topbar')?.dataset.page;

  it('redirects legacy All threads navigation to Home', () => {
    const { container } = renderShell();
    navTo('threads');
    expect(topbarPage(container)).toBe('home');
  });

  it('opens Map for the retired Overview page', () => {
    const { container } = renderShell();
    navTo('branches');
    expect(topbarPage(container)).toBe('map');
    // A second request keeps Map open (it switches to Doc) instead of toggling it shut.
    navTo('branches');
    expect(topbarPage(container)).toBe('map');
  });

  it('stays on the Map for an Esc pressed in the panel, whatever it closes there', () => {
    const { container } = renderShell();
    navTo('map');
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    const panel = screen.getByRole('complementary', { name: 'Michi' });
    const send = within(panel).getByRole('button', { name: 'Send' });
    send.focus();
    fireEvent.keyDown(send, { key: 'Escape' });
    // The panel's own Esc is the panel's (the fake leaves it open): the page stays.
    expect(topbarPage(container)).toBe('map');
    expect(panelFake.closes).toBe(0);
  });

  it('leaves the Map only for an Esc nothing else took', async () => {
    const { container } = renderShell();
    for (const page of ['map'] as const) {
      navTo(page);
      expect(topbarPage(container)).toBe(page);
      (document.activeElement as HTMLElement | null)?.blur();
      // A layer that handled the Esc itself (a modal drawer closing).
      const handled = (event: KeyboardEvent) => event.preventDefault();
      window.addEventListener('keydown', handled, true);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      window.removeEventListener('keydown', handled, true);
      expect(topbarPage(container)).toBe(page);
      // A menu still open over the page, whose listener hasn't run yet.
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      document.body.appendChild(menu);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      menu.remove();
      expect(topbarPage(container)).toBe(page);
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(topbarPage(container)).not.toBe(page);
    }
  });

  it('⌘J asks the panel for Chat and ⇧⌘J for Today, from inside a text field too', () => {
    renderShell();
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    try {
      fireEvent.keyDown(field, { key: 'j', metaKey: true });
      fireEvent.keyDown(field, { key: 'J', metaKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'J', metaKey: true });
      expect(panelFake.toggles).toEqual(['chat', 'today', 'chat']);
      // ⌥⌘J is not the panel's.
      fireEvent.keyDown(window, { key: 'j', metaKey: true, altKey: true });
      expect(panelFake.toggles).toHaveLength(3);
    } finally {
      field.remove();
    }
  });

  it('⌘J, ⌘K and ⌘, reach the shell from a field that keeps its keys from the page', () => {
    renderShell();
    // On Dashboard the native surfaces hide while the palette or Settings is over it.
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    const overlaid = () => document.documentElement.dataset.nativeSurfacesVisible === 'false';
    const field = document.createElement('input');
    // As a cell editor or a rename field does (stopPropagation on every key).
    field.addEventListener('keydown', (event) => event.stopPropagation());
    document.body.appendChild(field);
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => {};
    try {
      const press = (key: string) => { field.focus(); fireEvent.keyDown(field, { key, metaKey: true }); };
      press('j');
      expect(panelFake.toggles).toEqual(['chat']);
      expect(overlaid()).toBe(false);
      press('k');
      expect(overlaid()).toBe(true);
      press('k');
      expect(overlaid()).toBe(false);
      press(',');
      expect(overlaid()).toBe(true);
    } finally {
      Element.prototype.scrollIntoView = scroll;
      field.remove();
    }
  });

  it('replays the chords the desktop app passes on from an iframe', () => {
    let pass: ((chord: { key: string; meta: boolean; control: boolean; shift: boolean; alt: boolean }) => void) | undefined;
    const unsubscribe = vi.fn();
    window.electron = { onShellShortcut: (handler: typeof pass) => { pass = handler; return unsubscribe; } } as never;
    try {
      const { unmount } = renderShell();
      act(() => pass!({ key: 'j', meta: true, control: false, shift: false, alt: false }));
      act(() => pass!({ key: 'J', meta: true, control: false, shift: true, alt: false }));
      expect(panelFake.toggles).toEqual(['chat', 'today']);
      unmount();
      expect(unsubscribe).toHaveBeenCalled();
    } finally {
      delete window.electron;
    }
  });

  it('⌘W in the panel closes the panel, not the focused pane', () => {
    storeState.focusedPane = 'L';
    renderShell();
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    const send = within(screen.getByRole('complementary', { name: 'Michi' })).getByRole('button', { name: 'Send' });
    send.focus();
    fireEvent.keyDown(send, { key: 'w', metaKey: true });
    expect(panelFake.closes).toBe(1);
    expect(screen.queryByRole('complementary', { name: 'Michi' })).toBeNull();
    expect(closePaneSpy).not.toHaveBeenCalled();
    // Outside the panel ⌘W is the pane's again.
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    expect(closePaneSpy).toHaveBeenCalledWith('L');
  });

  it('docked beside the page, the panel stays open on the page’s Esc and the page gets the key', () => {
    const { container } = renderShell();
    navTo('map');
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('complementary', { name: 'Michi' })).toBeTruthy();
    expect(panelFake.closes).toBe(0);
    expect(topbarPage(container)).toBe('dashboard');
  });

  describe('in a narrow window, with the panel over the page', () => {
    const wideWidth = window.innerWidth;
    beforeEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 }); });
    afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: wideWidth }); });

    it('the page’s Esc closes the panel first, then leaves the page', () => {
      const { container } = renderShell();
      navTo('map');
      fireEvent.keyDown(window, { key: 'j', metaKey: true });
      (document.activeElement as HTMLElement | null)?.blur();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(panelFake.closes).toBe(1);
      expect(screen.queryByRole('complementary', { name: 'Michi' })).toBeNull();
      expect(topbarPage(container)).toBe('map');
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(topbarPage(container)).toBe('dashboard');
    });

    it('an open menu, dialog or Esc layer keeps the key, not the panel', () => {
      renderShell();
      fireEvent.keyDown(window, { key: 'j', metaKey: true });
      (document.activeElement as HTMLElement | null)?.blur();
      const layer = document.createElement('div');
      document.body.appendChild(layer);
      try {
        for (const [name, value] of [['role', 'menu'], ['role', 'dialog'], ['data-escape-layer', 'pane'], ['data-escape-layer', 'shell']]) {
          layer.setAttribute(name, value);
          fireEvent.keyDown(document.body, { key: 'Escape' });
          expect(screen.getByRole('complementary', { name: 'Michi' })).toBeTruthy();
          layer.removeAttribute(name);
        }
        // A drawer that is sliding out (aria-hidden) is no longer a layer.
        layer.setAttribute('role', 'dialog');
        layer.setAttribute('aria-hidden', 'true');
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(screen.queryByRole('complementary', { name: 'Michi' })).toBeNull();
      } finally {
        layer.remove();
      }
    });
  });
});


describe('custom shell keymap', () => {
  it('opens Map from the composer with the rebound key and leaves the old key unused', async () => {
    shortcutPrefs.overrides = { 'nav.map': 'Mod+G' };
    renderShell();
    const field = document.createElement('textarea');
    document.body.append(field);
    try {
      field.focus();
      expect(fireEvent.keyDown(field, { key: 'm', metaKey: true })).toBe(true);
      expect(screen.queryByTestId('map-page')).toBeNull();
      fireEvent.keyDown(field, { key: 'g', metaKey: true });
      expect(await screen.findByTestId('map-page')).toBeTruthy();
    } finally { field.remove(); }
  });

  it('opens Map while typing, keeps bold in the field, and leaves Mac Control+K to editing', async () => {
    renderShell();
    const field = document.createElement('textarea');
    document.body.append(field);
    try {
      field.focus();
      expect(fireEvent.keyDown(field, { key: 'b', metaKey: true })).toBe(true);
      expect(shortcutPrefs.setPref).not.toHaveBeenCalled();
      expect(fireEvent.keyDown(field, { key: 'k', ctrlKey: true })).toBe(true);
      fireEvent.keyDown(field, { key: 'm', metaKey: true });
      expect(await screen.findByTestId('map-page')).toBeTruthy();
    } finally { field.remove(); }
  });

  it('in a terminal keeps navigation keys and the Mac ⌃ keys for the shell, and still opens the palette with ⌘K', () => {
    renderShell();
    const terminal = document.createElement('div');
    terminal.className = 'xterm';
    const field = document.createElement('textarea');
    terminal.append(field);
    document.body.append(terminal);
    try {
      field.focus();
      expect(fireEvent.keyDown(field, { key: 'm', metaKey: true })).toBe(true);
      expect(screen.queryByTestId('map-page')).toBeNull();
      expect(fireEvent.keyDown(field, { key: 'k', ctrlKey: true })).toBe(true);
      expect(fireEvent.keyDown(field, { key: 'k', metaKey: true })).toBe(false);
    } finally { terminal.remove(); }
  });


  it('runs a bound Stop row only while the focused chat is streaming, reading its current state', () => {
    shortcutPrefs.overrides = { 'chat.stop': 'Mod+G' };
    storeState.focusedPane = 'L';
    storeState.nodes.L = { nodeId: 'L', title: 'Focused chat', status: 'streaming' };
    renderShell();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    expect(fireEvent.keyDown(window, { key: 'g', metaKey: true })).toBe(false);
    expect(cancelStreamSpy).toHaveBeenCalledWith('L');
    storeState.nodes.L = { ...storeState.nodes.L, status: 'idle' };
    expect(fireEvent.keyDown(window, { key: 'g', metaKey: true })).toBe(true);
    expect(cancelStreamSpy).toHaveBeenCalledOnce();
  });

  it('runs a bound palette-only navigation row', async () => {
    shortcutPrefs.overrides = { 'nav.branches': 'Mod+G' };
    renderShell();
    fireEvent.keyDown(window, { key: 'g', metaKey: true });
    expect(await screen.findByTestId('map-page')).toBeTruthy();
  });
  it('does not dispatch the retired palette or Artifacts aliases', () => {
    renderShell();
    expect(fireEvent.keyDown(window, { key: 'F', metaKey: true, shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: ';', metaKey: true })).toBe(true);
  });
});
